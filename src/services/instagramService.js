/**
 * Instagram messaging channel.
 *
 * Customers who order through Instagram are identified internally by a
 * synthetic id:  ig:<instagramAccountId>:<customerIGSID>
 * It is stored in the same place a WhatsApp phone number normally goes
 * (conversations.customer_phone, orders.customer_phone), so the existing order
 * flow works unchanged. whatsappService's send functions detect the "ig:"
 * prefix and hand the message to this file instead of WhatsApp.
 *
 * Instagram differences handled here:
 *  - messages are limited to ~1000 chars  -> long texts are split
 *  - no *bold* markdown                   -> asterisks are stripped
 *  - no WhatsApp reply buttons            -> sent as quick replies (title <= 20 chars)
 *  - no CTA-URL button                    -> link is put in the text
 *  - no templates / reactions             -> not supported (no-op / failure result)
 */

const db = require('../config/db');

const GRAPH_HOST = process.env.INSTAGRAM_GRAPH_HOST || 'https://graph.instagram.com';
const GRAPH_VERSION = process.env.INSTAGRAM_GRAPH_VERSION || 'v21.0';
const PREFIX = 'ig:';
const MAX_TEXT = 950;        // Instagram's hard limit is 1000; keep a margin
const MAX_QUICK_REPLIES = 13;
const MAX_QR_TITLE = 20;

function isInstagramId(to) {
  return typeof to === 'string' && to.startsWith(PREFIX);
}

function makeId(accountId, igsid) {
  return `${PREFIX}${accountId}:${igsid}`;
}

function parseId(to) {
  const [, accountId, igsid] = String(to).split(':');
  return { accountId, igsid };
}

/** WhatsApp-style formatting -> plain text. */
function cleanText(body) {
  return String(body == null ? '' : body)
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/\*/g, '')
    .trim();
}

/** Split into <= MAX_TEXT chunks, preferring line breaks. */
function chunkText(text) {
  const chunks = [];
  let rest = text;
  while (rest.length > MAX_TEXT) {
    let cut = rest.lastIndexOf('\n', MAX_TEXT);
    if (cut < MAX_TEXT / 2) cut = rest.lastIndexOf(' ', MAX_TEXT);
    if (cut < MAX_TEXT / 2) cut = MAX_TEXT;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.length ? chunks : [''];
}

async function tokenFor(accountId) {
  try {
    const client = await db.getClientByInstagramId(accountId);
    if (client && client.instagram_access_token) return client.instagram_access_token;
  } catch (err) {
    console.error(`❌ Instagram token lookup failed: ${err.message}`);
  }
  return process.env.INSTAGRAM_ACCESS_TOKEN || null;
}

async function post(accountId, igsid, message) {
  const token = await tokenFor(accountId);
  if (!token) {
    console.error('❌ Instagram Send Error: no access token (clients.instagram_access_token or INSTAGRAM_ACCESS_TOKEN)');
    return { success: false, error: 'missing_credentials' };
  }
  const url = `${GRAPH_HOST}/${GRAPH_VERSION}/${accountId}/messages`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: { id: igsid }, message })
    });
    const data = await response.json();
    if (!response.ok) {
      console.error('❌ Instagram Send Failed:', JSON.stringify(data));
      return { success: false, error: data };
    }
    return { success: true, data };
  } catch (err) {
    console.error('❌ Instagram Send Exception:', err.message);
    return { success: false, error: err.message };
  }
}

async function sendText(to, body) {
  const { accountId, igsid } = parseId(to);
  if (!accountId || !igsid) return { success: false, error: 'bad_instagram_id' };
  let last = { success: true };
  for (const chunk of chunkText(cleanText(body))) {
    last = await post(accountId, igsid, { text: chunk });
    if (!last.success) return last;
  }
  console.log(`📤 Instagram Reply Sent to ${igsid}: "${cleanText(body).slice(0, 80)}"`);
  return last;
}

/** Buttons become quick replies attached to the LAST chunk of the text. */
async function sendButtons(to, body, buttons, footer) {
  const { accountId, igsid } = parseId(to);
  if (!accountId || !igsid) return { success: false, error: 'bad_instagram_id' };
  const full = footer ? `${cleanText(body)}\n\n${cleanText(footer)}` : cleanText(body);
  const chunks = chunkText(full);
  for (let i = 0; i < chunks.length - 1; i++) {
    const r = await post(accountId, igsid, { text: chunks[i] });
    if (!r.success) return r;
  }
  const quick_replies = (buttons || []).slice(0, MAX_QUICK_REPLIES).map(b => ({
    content_type: 'text',
    title: String(b.title).slice(0, MAX_QR_TITLE),
    payload: String(b.id)
  }));
  return post(accountId, igsid, { text: chunks[chunks.length - 1], quick_replies });
}

async function sendList(to, body, _label, rows) {
  return sendButtons(to, body, (rows || []).map(r => ({ id: r.id, title: r.title })));
}

async function sendLink(to, body, label, url) {
  return sendText(to, `${body}\n\n${label}: ${url}`);
}

module.exports = {
  PREFIX, isInstagramId, makeId, parseId, cleanText, chunkText,
  sendText, sendButtons, sendList, sendLink
};
