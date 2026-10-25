/**
 * Free-tier test for the Gadzama Tech account (coexistence number, no payment method).
 *
 *   node scripts/test_gadzama_send.js                  -> checks access, lists the phone number
 *   node scripts/test_gadzama_send.js send 2348012345678 -> sends ONE free-form text reply
 *   node scripts/test_gadzama_send.js templates          -> lists approved templates on the account
 *   node scripts/test_gadzama_send.js create             -> creates a tiny UTILITY template "relay_order_test" (needs Meta approval)
 *   node scripts/test_gadzama_send.js template 2348012345678 [name] [lang] [param] -> sends ONE template (e.g. relay_order_test en_US 1001)
 *
 * Before "send": from ANOTHER phone, message the Gadzama number first (opens the 24h window).
 * The token is read from .env (WHATSAPP_ACCESS_TOKEN). It is never printed.
 */
try { require('dotenv').config(); } catch (e) {}

const WABA_ID = process.env.GADZAMA_WABA_ID || '28577860865177424';
const TOKEN = process.env.WHATSAPP_ACCESS_TOKEN;
const V = process.env.WHATSAPP_API_VERSION || 'v23.0';
const G = `https://graph.facebook.com/${V}`;

const HINTS = {
  131042: 'PAYMENT problem. Meta wants a payment method even for this message. Free tier did NOT apply without a card.',
  131047: 'Outside the 24h window. Message the Gadzama number from the other phone first, then retry within 24h.',
  131030: 'Recipient is not on the allowed list for this account.',
  190: 'Token invalid or expired.',
  100: 'Token has no access to this account/number (or wrong ID).',
  200: 'Token lacks permission. Give your system user access to the Gadzama Tech account in Business Settings.',
  10: 'Permission denied for this token on this account.',
  132001: 'That template name/language does not exist on this account. Run the templates command to see what is available.',
  132000: 'Template parameter count does not match. hello_world takes none.',
  131026: 'Message undeliverable (recipient not on WhatsApp, or blocked).',
};

async function call(path, opts = {}) {
  const res = await fetch(`${G}${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

function explain(body) {
  const e = body && body.error;
  if (!e) return;
  const sub = e.error_data && e.error_data.details ? ` | ${e.error_data.details}` : '';
  console.log(`\nError code ${e.code}${e.error_subcode ? '/' + e.error_subcode : ''}: ${e.message}${sub}`);
  if (HINTS[e.code]) console.log('=> ' + HINTS[e.code]);
}

(async () => {
  if (!TOKEN) return console.log('WHATSAPP_ACCESS_TOKEN is missing from .env');

  const list = await call(`/${WABA_ID}/phone_numbers?fields=id,display_phone_number,verified_name,status,quality_rating`);
  if (!list.ok) { console.log('Could not read the Gadzama Tech account.'); explain(list.body); return; }
  const nums = list.body.data || [];
  console.log('Numbers on this account:');
  nums.forEach(n => console.log(` - ${n.display_phone_number} | id ${n.id} | ${n.verified_name} | ${n.status}`));
  if (!nums.length) return console.log('No numbers returned.');

  const mode = process.argv[2];
  if (mode === 'templates') {
    const t = await call(`/${WABA_ID}/message_templates?fields=name,language,status,category&limit=50`);
    if (!t.ok) { explain(t.body); return; }
    console.log('\nTemplates on this account:');
    (t.body.data || []).forEach(x => console.log(` - ${x.name} | ${x.language} | ${x.status} | ${x.category}`));
    return;
  }
  if (mode === 'create') {
    const c = await call(`/${WABA_ID}/message_templates`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'relay_order_test', language: 'en_US', category: 'UTILITY',
        components: [{ type: 'BODY', text: 'Hi, your order {{1}} is ready for pickup. This is a Relay test message.', example: { body_text: [['1001']] } }],
      }),
    });
    if (c.ok) console.log('\nTemplate submitted. id:', c.body.id, '| status:', c.body.status, '| category:', c.body.category, '\nWait a few minutes, then run: templates   (it must show APPROVED)');
    else { console.log('\nCould not create the template.'); explain(c.body); }
    return;
  }
  if (mode === 'template') {
    const to2 = String(process.argv[3] || '').replace(/\D/g, '');
    if (!to2) return console.log('Give the customer number, e.g. template 2348012345678');
    const name = process.argv[4] || 'hello_world', lang = process.argv[5] || 'en_US';
    const tr = await call(`/${nums[0].id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', to: to2, type: 'template', template: Object.assign({ name, language: { code: lang } }, process.argv[6] ? { components: [{ type: 'body', parameters: [{ type: 'text', text: String(process.argv[6]) }] }] } : {}) }),
    });
    if (tr.ok) { console.log('\nTemplate ACCEPTED by Meta. id:', tr.body.messages && tr.body.messages[0] && tr.body.messages[0].id); console.log('Check the phone, and check whether it actually arrives. A payment failure can also show up later as a failed status.'); }
    else { console.log('\nTemplate REJECTED (HTTP ' + tr.status + ').'); explain(tr.body); }
    return;
  }
  if (mode !== 'send') return console.log('\nAccess works. Commands: send <number> | templates | create | template <number> [name] [lang] [param]');

  const to = String(process.argv[3] || '').replace(/\D/g, '');
  if (!to) return console.log('Give the customer number, e.g. send 2348012345678');

  const r = await call(`/${nums[0].id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: 'Relay free-tier test: no payment method on this account.' } }),
  });
  if (r.ok) {
    console.log('\nAccepted by Meta. message id:', r.body.messages && r.body.messages[0] && r.body.messages[0].id);
    console.log('Now check the other phone: did the text arrive? Then check Billing & payments -> balance.');
  } else {
    console.log('\nSend REJECTED (HTTP ' + r.status + ').');
    explain(r.body);
  }
})().catch(e => console.log('Script error:', e.message));
