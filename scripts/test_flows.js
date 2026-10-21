/**
 * Offline check of the Flow dashboard pipeline. Simulates what WhatsApp does:
 * RSA-wraps an AES key, AES-GCM-encrypts the payload, signs the body with the
 * app secret, calls our endpoint, then decrypts the reply with the flipped IV.
 * Run:  node scripts/test_flows.js      (no network, no real keys)
 */
const nodeCrypto = require('crypto');

// --- throwaway keys + secrets (never real ones) ---
const { privateKey, publicKey } = nodeCrypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
});
process.env.FLOWS_PRIVATE_KEY = privateKey;
process.env.FLOWS_TOKEN_SECRET = 'test-token-secret';
process.env.META_APP_SECRET = 'test-app-secret';
for (const k of Object.keys(process.env)) if (/^SUPABASE/.test(k)) delete process.env[k]; // force local mock DB

const db = require('../src/config/db');
const dashboardService = require('../src/services/dashboardService');
const flows = require('../src/services/flowsEndpoint');

let passed = 0, failed = 0;
const ok = (cond, name, extra = '') => { cond ? passed++ : failed++; console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : '  ' + extra}`); };

/** What WhatsApp does to a request. */
function metaRequest(payload, { secret = process.env.META_APP_SECRET, tamper = false } = {}) {
  const aesKey = nodeCrypto.randomBytes(16);
  const iv = nodeCrypto.randomBytes(12);
  const cipher = nodeCrypto.createCipheriv('aes-128-gcm', aesKey, iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  const wrapped = nodeCrypto.publicEncrypt(
    { key: publicKey, padding: nodeCrypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aesKey);
  const rawBody = JSON.stringify({
    encrypted_flow_data: enc.toString('base64'),
    encrypted_aes_key: wrapped.toString('base64'),
    initial_vector: iv.toString('base64')
  });
  const sig = 'sha256=' + nodeCrypto.createHmac('sha256', secret).update(tamper ? rawBody + ' ' : rawBody).digest('hex');
  return { rawBody, signatureHeader: sig, aesKey, iv };
}
/** What WhatsApp does to the reply. */
function metaDecrypt(base64Body, aesKey, iv) {
  const buf = Buffer.from(base64Body, 'base64');
  const flipped = Buffer.from(iv.map(b => b ^ 0xff));
  const d = nodeCrypto.createDecipheriv('aes-128-gcm', aesKey, flipped);
  d.setAuthTag(buf.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(0, -16)), d.final()]).toString('utf8'));
}
async function call(payload, opts) {
  const req = metaRequest(payload, opts);
  const res = await flows.handleFlowRequest({ rawBody: req.rawBody, signatureHeader: req.signatureHeader });
  return { res, json: res.status === 200 ? metaDecrypt(res.body, req.aesKey, req.iv) : null };
}

(async () => {
  const clientId = 'cli-002';
  const client = await db.getClientById(clientId);
  const ownerPhone = client.operations_contact_phone;

  // Deterministic "today" orders (stub the DB read).
  const now = new Date();
  db.getOrdersSince = async () => [
    { id: 'aaaaaaaa-1', status: 'approved', total_amount: 3500, order_type: 'pickup', created_at: now.toISOString() },
    { id: 'bbbbbbbb-2', status: 'approved', total_amount: 7000, order_type: 'delivery', created_at: now.toISOString() },
    { id: 'cccccccc-3', status: 'in_progress', total_amount: 45000, order_type: 'pickup', created_at: now.toISOString() },
    { id: 'dddddddd-4', status: 'ready_for_customer', total_amount: 1000, order_type: 'pickup', created_at: now.toISOString() },
    { id: 'eeeeeeee-5', status: 'cancelled', total_amount: 500, order_type: 'pickup', created_at: now.toISOString() }
  ];

  // 1. health check
  let r = await call({ version: '3.0', action: 'ping' });
  ok(r.res.status === 200 && r.json.data.status === 'active', 'ping -> {data:{status:"active"}}', JSON.stringify(r));

  // 2. INIT with a valid owner token
  const token = await flows.signFlowToken({ clientId, phone: ownerPhone });
  r = await call({ version: '3.0', action: 'INIT', flow_token: token });
  ok(r.json && r.json.screen === 'HOME', 'INIT -> HOME screen');
  ok(r.json && r.json.data.business_name === client.business_name, 'HOME shows the restaurant name');
  ok(r.json && r.json.data.total_text === '5 orders today', 'HOME total is correct', r.json && r.json.data.total_text);
  ok(r.json && r.json.data.status_text === 'New 2 · Preparing 1 · Ready 1', 'HOME status counts are correct', r.json && r.json.data.status_text);
  ok(r.json && !r.json.data.error_message, 'no error banner for a valid token');
  const keys = ['business_name', 'total_text', 'status_text', 'open_text', 'updated_text'];
  const declared = Object.keys(require('../flows/dashboard_stage1.json').screens[0].data);
  ok(keys.every(k => k in r.json.data) && declared.every(k => k in r.json.data), 'endpoint returns every data key the Flow JSON declares');

  // 3. BACK and a data_exchange on HOME also answer with HOME
  r = await call({ version: '3.0', action: 'BACK', screen: 'HOME', flow_token: token });
  ok(r.json && r.json.screen === 'HOME', 'BACK -> HOME');

  // 4. bad / expired / foreign tokens never expose data
  r = await call({ version: '3.0', action: 'INIT', flow_token: 'garbage' });
  ok(r.json && r.json.data.error_message && r.json.data.total_text === '—', 'garbage token -> expired message, no data');
  const parts = token.split('.');
  r = await call({ version: '3.0', action: 'INIT', flow_token: parts[0] + '.' + parts[1].replace(/.$/, c => (c === '0' ? '1' : '0')) });
  ok(r.json && r.json.data.error_message, 'tampered token signature rejected');
  const expired = await flows.signFlowToken({ clientId, phone: ownerPhone }, -1000);
  r = await call({ version: '3.0', action: 'INIT', flow_token: expired });
  ok(r.json && r.json.data.error_message, 'expired token rejected');
  const wrongPhone = await flows.signFlowToken({ clientId, phone: '2340000000000' });
  r = await call({ version: '3.0', action: 'INIT', flow_token: wrongPhone });
  ok(r.json && r.json.data.error_message, 'token for a number that is not the ops contact is rejected');

  // 5. Meta's async error notification is acknowledged
  r = await call({ version: '3.0', action: 'data_exchange', screen: 'HOME', flow_token: token, data: { error: 'invalid-screen-transition', error_message: 'x' } });
  ok(r.json && r.json.data.acknowledged === true, 'error notification acknowledged');

  // 6. transport failures
  r = await call({ version: '3.0', action: 'ping' }, { tamper: true });
  ok(r.res.status === 432, 'bad signature -> 432', String(r.res.status));
  r = await flows.handleFlowRequest({ rawBody: '{"encrypted_flow_data":"AAAA","encrypted_aes_key":"AAAA","initial_vector":"AAAA"}',
    signatureHeader: 'sha256=' + nodeCrypto.createHmac('sha256', process.env.META_APP_SECRET).update('{"encrypted_flow_data":"AAAA","encrypted_aes_key":"AAAA","initial_vector":"AAAA"}').digest('hex') });
  ok(r.status === 421, 'undecryptable body -> 421 (WhatsApp re-fetches the public key)', String(r.status));
  r = await flows.handleFlowRequest({ rawBody: 'not json', signatureHeader: 'sha256=' + nodeCrypto.createHmac('sha256', process.env.META_APP_SECRET).update('not json').digest('hex') });
  ok(r.status === 400, 'non-JSON body -> 400', String(r.status));

  // 7. "today" is Nigerian-time midnight
  ok(dashboardService.startOfTodayWatIso(new Date('2026-10-18T23:30:00Z')) === '2026-10-18T23:00:00.000Z', "00:30 WAT on the 19th starts 'today' at 23:00Z on the 18th");
  ok(dashboardService.startOfTodayWatIso(new Date('2026-10-18T10:00:00Z')) === '2026-10-17T23:00:00.000Z', '11:00 WAT: today began at 23:00Z the day before');

  // 8. ORDERS text
  const text = await dashboardService.buildOrdersText(clientId, now);
  ok(/Today — 5 orders/.test(text) && /#AAAAAAAA/.test(text) && !/#EEEEEEEE/.test(text), 'ORDERS text lists open orders only', text);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('TEST CRASHED', e); process.exit(1); });
