/**
 * WhatsApp Flows data endpoint for the owner dashboard.
 *
 * Meta calls this (encrypted) when the owner opens the Flow, taps a button that
 * submits a screen, or presses back on a screen with refresh_on_back. We answer
 * with the next screen + its data. The owner is identified by a signed,
 * expiring flow_token that the bot minted when it sent the Flow to the
 * restaurant's operations_contact_phone — no passwords.
 *
 * Env: FLOWS_PRIVATE_KEY (PKCS#8 PEM), FLOWS_TOKEN_SECRET, META_APP_SECRET.
 */
const db = require('../config/db');
const { decryptRequest, encryptResponse } = require('./flowsCrypto');
const dashboardService = require('./dashboardService');

const FLOW_TOKEN_TTL_MS = 2 * 60 * 60 * 1000;
const subtle = () => globalThis.crypto.subtle;
const cleanPhone = (n) => String(n || '').replace(/\D/g, '');

async function hmacHex(secret, text) {
  const key = await subtle().importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await subtle().sign('HMAC', key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Mint a session token for the owner dashboard: "<payload>.<hmac>". */
async function signFlowToken({ clientId, phone }, ttlMs = FLOW_TOKEN_TTL_MS) {
  const secret = process.env.FLOWS_TOKEN_SECRET;
  if (!secret) throw new Error('FLOWS_TOKEN_SECRET is not set');
  const nonce = globalThis.crypto.randomUUID();
  const payload = Buffer.from(JSON.stringify({ c: clientId, p: cleanPhone(phone), e: Date.now() + ttlMs, n: nonce })).toString('base64url');
  return `${payload}.${await hmacHex(secret, payload)}`;
}

/** @returns {Promise<{clientId:string, phone:string}|null>} null when invalid/expired */
async function verifyFlowToken(token) {
  const secret = process.env.FLOWS_TOKEN_SECRET;
  if (!secret || typeof token !== 'string') return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  if (!safeEqual(await hmacHex(secret, payload), sig)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.c || !data.p || !(data.e > Date.now())) return null;
    return { clientId: data.c, phone: data.p };
  } catch (e) { return null; }
}

/** Meta signs the raw request body (X-Hub-Signature-256) with the app secret. */
async function verifyMetaSignature(rawBody, header) {
  const secret = process.env.META_APP_SECRET;
  if (!secret) {
    console.warn('⚠️ META_APP_SECRET is not set — Flow endpoint signatures are NOT being verified.');
    return true;
  }
  if (!String(header || '').startsWith('sha256=')) return false;
  return safeEqual(await hmacHex(secret, rawBody), String(header).slice(7).toLowerCase());
}

// ---------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------

/** Every key the HOME screen declares in its Flow JSON "data" must be present. */
function homeScreen(client, summary, extra = {}) {
  const now = new Date();
  return {
    screen: 'HOME',
    data: {
      business_name: client ? (client.business_name || 'Your restaurant') : 'Your restaurant',
      total_text: summary ? `${summary.total} order${summary.total === 1 ? '' : 's'} today` : '—',
      status_text: summary ? dashboardService.summaryLine(summary.counts) : 'Type DASHBOARD in the chat to reopen.',
      open_text: client ? (client.accepting_orders === false ? '🔴 Closed — not taking orders' : '🟢 Open — taking orders') : '',
      updated_text: `Updated ${dashboardService.formatWatTime(now)}`,
      ...extra
    }
  };
}

async function routePayload(payload) {
  if (payload.action === 'ping') return { data: { status: 'active' } };

  // Meta's asynchronous error notification: acknowledge, and log so we can see it.
  if (payload.data && payload.data.error) {
    console.error(`🧩 Flow error notification: ${payload.data.error} — ${payload.data.error_message || ''} (screen ${payload.screen || '?'})`);
    return { data: { acknowledged: true } };
  }

  const session = await verifyFlowToken(payload.flow_token);
  const client = session ? await db.getClientById(session.clientId) : null;
  const stillOwner = client && cleanPhone(client.operations_contact_phone) === session.phone;
  if (!stillOwner) {
    return homeScreen(null, null, { error_message: 'This dashboard link has expired. Type DASHBOARD in the chat to open a fresh one.' });
  }

  const screen = payload.screen || 'HOME';
  const action = payload.action;

  if (action === 'INIT' || action === 'BACK' || screen === 'HOME') {
    const summary = await dashboardService.getTodaySummary(client.id);
    return homeScreen(client, summary);
  }

  console.warn(`🧩 Flow: unknown screen "${screen}" (action ${action}) — returning HOME.`);
  const summary = await dashboardService.getTodaySummary(client.id);
  return homeScreen(client, summary);
}

/**
 * @param {{ rawBody: string, signatureHeader: string }} req
 * @returns {Promise<{ status: number, contentType: string, body: string }>}
 */
async function handleFlowRequest({ rawBody, signatureHeader }) {
  const text = (status, body = '') => ({ status, contentType: 'text/plain', body });

  if (!(await verifyMetaSignature(rawBody, signatureHeader))) {
    console.error('🚫 Flow endpoint: invalid X-Hub-Signature-256.');
    return text(432);
  }
  let body;
  try { body = JSON.parse(rawBody); } catch (e) { return text(400); }

  const privatePem = process.env.FLOWS_PRIVATE_KEY;
  if (!privatePem) {
    console.error('❌ Flow endpoint: FLOWS_PRIVATE_KEY is not set.');
    return text(500);
  }

  let decrypted;
  try {
    decrypted = await decryptRequest(body, privatePem);
  } catch (e) {
    console.error(`🔐 Flow endpoint: ${e.message}`); // 421 makes WhatsApp re-fetch our public key
    return text(421);
  }

  let response;
  try {
    response = await routePayload(decrypted.payload);
  } catch (e) {
    console.error(`❌ Flow endpoint handler failed: ${e.stack || e.message}`);
    response = homeScreen(null, null, { error_message: 'Something went wrong. Please try again.' });
  }
  return text(200, await encryptResponse(response, decrypted.aesKey, decrypted.iv));
}

module.exports = { handleFlowRequest, signFlowToken, verifyFlowToken, routePayload };
