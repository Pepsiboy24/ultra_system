/**
 * Offline checks for the Phase 1 "fewer billable messages" changes.
 * No network: global fetch is replaced and every outgoing WhatsApp payload is recorded.
 *   node scripts/test_phase1.js
 * (Backs up and restores db/mock_db.json, since the mock DB is a file.)
 */
const fs = require('fs');
const path = require('path');
const MOCK = path.join(__dirname, '..', 'db', 'mock_db.json');
const backup = fs.readFileSync(MOCK);
for (const k of Object.keys(process.env)) if (/^SUPABASE/.test(k)) delete process.env[k];
process.env.WHATSAPP_PHONE_NUMBER_ID = '111';
process.env.WHATSAPP_ACCESS_TOKEN = 'test-token';
delete process.env.KITCHEN_TICKET_TEMPLATE;
delete process.env.KITCHEN_TICKET_TEMPLATE_V2;

let sent = [];
let n = 0;
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  sent.push(body);
  n++;
  return { ok: true, json: async () => ({ messages: [{ id: `wamid.TEST${n}` }] }) };
};

const db = require('../src/config/db');
const rs = require('../src/services/restaurantService');

const BASE = db.isMock ? null : null;
const CUST = '2348700000009';
const REPEAT = '2348700000001'; // has an order in the mock DB
let passed = 0, failed = 0;
const ok = (cond, label) => { if (cond) { passed++; console.log('  ✅', label); } else { failed++; console.log('  ❌', label); } };

let client;
async function say(from, { text, id, title, profileName = 'Amaka Obi', messageId = 'wamid.IN' + Math.random().toString(36).slice(2, 8), cl = client } = {}) {
  sent = [];
  const conv = await db.getConversationState(from);
  const res = await rs.handleRestaurantMessage({
    from, client: cl, conversation: conv,
    messageType: id ? 'interactive' : 'text', text, buttonReply: id ? { id, title } : null,
    profileName, messageId
  });
  return res;
}
const types = () => sent.map(p => p.type === 'interactive' ? `interactive:${(p.interactive.action.buttons || []).map(b => b.reply.id).join('|')}` : p.type);
const toPhone = (p) => sent.filter(x => x.to === p);

(async () => {
  const data = db.isMock ? JSON.parse(fs.readFileSync(MOCK, 'utf8')) : null;
  client = data.clients.find(c => c.business_category === 'restaurant');
  const OPS = client.operations_contact_phone;
  console.log(`Restaurant: ${client.business_name}, ops phone ${OPS}\n`);

  console.log('1. One message does confirm + pickup/delivery');
  await say(CUST, { text: '2 jollof rice' });
  ok(types().length === 1 && types()[0] === 'interactive:confirm_pickup|confirm_delivery|cancel', `order summary has the 3 buttons (${types().join(', ')})`);

  console.log('2. Confirm Pickup: no fulfillment prompt, no name prompt, just the ETA message');
  await say(CUST, { id: 'confirm_pickup', title: 'Confirm Pickup' });
  const custMsgs = toPhone(CUST);
  const opsMsgs = toPhone(OPS);
  ok(custMsgs.length === 1 && custMsgs[0].type === 'text', `customer gets 1 message after tapping (${custMsgs.map(m => m.type).join(',')})`);
  ok(!JSON.stringify(sent).includes('name_yes'), 'no "put this order under…?" prompt');
  ok(opsMsgs.length === 1, 'kitchen gets exactly one ticket');
  const d2 = JSON.parse(fs.readFileSync(MOCK, 'utf8'));
  const o2 = d2.orders.filter(o => o.customer_phone === CUST).pop();
  ok(o2 && o2.order_type === 'pickup' && o2.customer_name === 'Amaka Obi', `order is pickup, name taken from profile (${o2 && o2.customer_name})`);
  ok(!(d2.customers || []).some(c => c.customer_phone === CUST), 'profile name is not saved as a typed name');

  console.log('3. Confirm Delivery: goes to the address question, then completes');
  await say(CUST, { text: '1 jollof rice' });
  await say(CUST, { id: 'confirm_delivery', title: 'Confirm Delivery' });
  ok(sent.length === 1 && sent[0].type === 'text' && /delivery location/i.test(sent[0].text.body), 'asks for the delivery location');
  await say(CUST, { text: '12 Aminu Road, Wuse' });
  const o3 = JSON.parse(fs.readFileSync(MOCK, 'utf8')).orders.filter(o => o.customer_phone === CUST).pop();
  ok(o3 && o3.order_type === 'delivery' && /Aminu/.test(o3.delivery_location || ''), 'delivery order created with address');

  console.log('4. Typed "pickup" at the confirm step counts as confirm + pickup');
  await say(CUST, { text: '1 jollof rice' });
  await say(CUST, { text: 'pickup' });
  const o4 = JSON.parse(fs.readFileSync(MOCK, 'utf8')).orders.filter(o => o.customer_phone === CUST).pop();
  ok(o4 && o4.id !== o3.id && o4.order_type === 'pickup', 'typed pickup placed a pickup order');

  console.log('5. Restaurant that offers only pickup keeps plain Confirm/Cancel');
  const pickupOnly = { ...client, offers_delivery: false };
  await say(CUST, { text: '1 jollof rice', cl: pickupOnly });
  ok(types()[0] === 'interactive:confirm|cancel', `buttons: ${types()[0]}`);
  await say(CUST, { id: 'cancel', title: 'Cancel', cl: pickupOnly });

  console.log('6. Thanks gets a free reaction, not a message');
  await say(CUST, { text: 'thank you!' });
  ok(sent.length === 1 && sent[0].type === 'reaction' && sent[0].reaction.emoji === '🙏', 'one reaction, no text reply');
  await say(CUST, { text: 'Thanks 🙏' });
  ok(sent.length === 1 && sent[0].type === 'reaction', 'thanks with an emoji also reacts');
  await say(CUST, { text: 'thanks but I want 2 jollof rice' });
  ok(!(sent.length === 1 && sent[0].type === 'reaction'), 'a real order that starts with thanks is NOT swallowed');
  await say(CUST, { id: 'cancel', title: 'Cancel' });

  console.log('7. Kitchen ticket: template-style fallback when the window is closed, free-form when open');
  // window closed (no row): ticket path is the old chain (plain text here because no template env)
  await say('2348700000011', { text: '1 jollof rice' });
  await say('2348700000011', { id: 'confirm_pickup', title: 'Confirm Pickup' });
  ok(toPhone(OPS).length === 1 && toPhone(OPS)[0].type === 'text', 'window closed -> not the interactive ticket');
  // the ops phone writes to the bot -> window opens
  await say(OPS, { text: 'hi', profileName: 'Kitchen' });
  const win = await db.obFind('contact_windows', 'phone', OPS);
  ok(!!win, 'ops message recorded in contact_windows');
  await say('2348700000012', { text: '1 jollof rice' });
  await say('2348700000012', { id: 'confirm_pickup', title: 'Confirm Pickup' });
  const t = toPhone(OPS)[0];
  ok(t && t.type === 'interactive' && t.interactive.action.buttons[0].reply.id.startsWith('READY:') && t.interactive.action.buttons[0].reply.title === 'Mark ready', 'window open -> interactive ticket with Mark ready');
  const rows = JSON.parse(fs.readFileSync(MOCK, 'utf8')).ticket_sends || [];
  ok(rows.length === 1 && /^wamid\.TEST/.test(rows[0].message_id), 'free-form ticket logged for retry');

  console.log('8. Meta says 131047 -> the same ticket is re-sent as a template, once');
  process.env.KITCHEN_TICKET_TEMPLATE_V2 = 'kitchen_ticket_v2';
  sent = [];
  const r1 = await rs.retryTicketAsTemplate({ messageId: rows[0].message_id });
  ok(r1.retried && r1.ok && sent.length === 1 && sent[0].type === 'template' && sent[0].template.name === 'kitchen_ticket_v2', 're-sent as template');
  ok(sent[0] && sent[0].template.components.some(c => c.type === 'button'), 'template keeps the Mark ready button');
  sent = [];
  const r2 = await rs.retryTicketAsTemplate({ messageId: rows[0].message_id });
  ok(!r2.retried && sent.length === 0, 'second 131047 for the same ticket does nothing');
  const r3 = await rs.retryTicketAsTemplate({ messageId: 'wamid.UNKNOWN' });
  ok(!r3.retried, 'unrelated failed message is not retried');
  delete process.env.KITCHEN_TICKET_TEMPLATE_V2;

  console.log('9. Reorder last order');
  await say(REPEAT, { text: 'hi' });
  ok(sent.length === 1 && sent[0].type === 'interactive' && sent[0].interactive.action.buttons[0].reply.id === 'reorder', 'repeat customer: greeting carries a Reorder button (still 1 message)');
  await say(REPEAT, { id: 'reorder', title: 'Reorder last order' });
  ok(sent.length === 1 && /Same as last time/.test(sent[0].interactive.body.text) && /Jollof/.test(sent[0].interactive.body.text), 'reorder goes straight to the confirm summary');
  ok(types()[0] === 'interactive:confirm_pickup|confirm_delivery|cancel', 'with the 3 buttons');
  await say(REPEAT, { id: 'cancel', title: 'Cancel' });
  await say('2348700000099', { text: 'hi' });
  ok(sent.length === 1 && sent[0].type === 'text', 'new customer: plain greeting, no Reorder button');
  await say('2348700000099', { text: 'reorder' });
  ok(sent.length === 1 && /earlier order/i.test(sent[0].text.body), 'typed reorder with no history is handled politely');

  console.log(`\n${passed} passed, ${failed} failed`);
  fs.writeFileSync(MOCK, backup);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); fs.writeFileSync(MOCK, backup); process.exit(1); });
