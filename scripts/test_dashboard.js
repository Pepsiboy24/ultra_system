/** Offline check of the web dashboard: auth, CSRF, tenant isolation, actions. node scripts/test_dashboard.js */
const fs = require('fs'), path = require('path');
const MOCK = path.join(__dirname, '..', 'db', 'mock_db.json');
const backup = fs.existsSync(MOCK) ? fs.readFileSync(MOCK) : null;
for (const k of Object.keys(process.env)) if (/^SUPABASE/.test(k)) delete process.env[k];
process.env.FLOWS_TOKEN_SECRET = 'test-secret';
const wa = require('../src/services/whatsappService');
const sent = [];
wa.sendTextMessage = async (to, b) => { sent.push({ to, b }); return { success: true }; };
const db = require('../src/config/db');
const flows = require('../src/services/flowsEndpoint');
const dash = require('../src/services/webDashboard');
let pass = 0, fail = 0;
const ok = (c, n, x = '') => { c ? pass++ : fail++; console.log(`${c ? '✅' : '❌'} ${n}${c ? '' : '  ' + x}`); };
const B = 'https://t.example';
const req = (m, p, { cookie, post, hdr } = {}) => new Request(B + p, { method: m, headers: { ...(cookie ? { cookie } : {}), ...(post ? { 'content-type': 'application/json', 'x-relay': '1' } : {}), ...(hdr || {}) }, body: post ? JSON.stringify(post) : undefined, redirect: 'manual' });
(async () => {
  const c2 = await db.getClientById('cli-002');
  const mk = (extra) => db.createOrder({ client_id: 'cli-002', supplier_id: null, status: 'approved', total_amount: 3500, customer_phone: '2347000000555', order_type: 'pickup', customer_name: '<b>Amaka</b>', ...extra });
  const o1 = await mk({}), o2 = await mk({ total_amount: 7000 });
  const ref = (o) => String(o.id).slice(0, 8).toUpperCase();

  let r = await dash.handle(req('GET', '/d/garbage'));
  ok(r.status === 401, 'bad link -> 401 "expired" page');
  const link = await flows.signFlowToken({ clientId: 'cli-002', phone: c2.operations_contact_phone }, 60000);
  r = await dash.handle(req('GET', '/d/' + link));
  const set = r.headers.get('set-cookie') || '';
  ok(r.status === 302 && /HttpOnly/.test(set) && /SameSite=Strict/.test(set) && r.headers.get('location') === '/d', 'good link -> session cookie (HttpOnly, Strict) + redirect');
  const ck = set.split(';')[0];
  ok((await dash.handle(req('GET', '/d', { cookie: ck }))).status === 200, 'page loads with session');
  ok((await dash.handle(req('GET', '/d'))).status === 401, 'page without session -> 401');
  ok((await dash.handle(req('GET', '/api/dash/orders'))).status === 401, 'API without session -> 401');
  const expired = await flows.signFlowToken({ clientId: 'cli-002', phone: c2.operations_contact_phone }, -1000);
  ok((await dash.handle(req('GET', '/d/' + expired))).status === 401, 'expired link rejected');

  r = await dash.handle(req('GET', '/api/dash/orders', { cookie: ck })); const data = await r.json();
  ok(data.orders.some(o => o.ref === ref(o1)) && data.orders.length >= 2, 'orders list shows open orders');
  ok(data.orders.find(o => o.ref === ref(o1)).customer === '<b>Amaka</b>', 'customer text is returned raw (page renders with textContent, so no HTML injection)');
  ok(/script-src 'unsafe-inline'/.test((await dash.handle(req('GET', '/d', { cookie: ck }))).headers.get('content-security-policy')), 'page sends a restrictive CSP');

  r = await dash.handle(new Request(B + '/api/dash/ready', { method: 'POST', headers: { cookie: ck, 'content-type': 'application/json' }, body: JSON.stringify({ ref: ref(o1) }) }));
  ok(r.status === 403, 'POST without X-Relay header -> 403 (CSRF)');
  r = await dash.handle(req('POST', '/api/dash/ready', { cookie: ck, post: { ref: ref(o1) }, hdr: { origin: 'https://evil.example' } }));
  ok(r.status === 403, 'POST from another origin -> 403');
  r = await dash.handle(req('POST', '/api/dash/ready', { cookie: ck, post: { ref: 'a;b' } }));
  ok(r.status === 400, 'malformed ref -> 400');

  sent.length = 0;
  r = await dash.handle(req('POST', '/api/dash/ready', { cookie: ck, post: { ref: ref(o1) } })); const j1 = await r.json();
  ok(j1.ok && sent.some(m => m.to === '2347000000555' && /ready/i.test(m.b)) && !sent.some(m => m.to === c2.operations_contact_phone), 'Mark ready: customer told, owner NOT spammed');
  ok((await db.getOrderByShortReference(ref(o1), 'cli-002', ['ready_for_customer'])) !== null, 'order is now ready_for_customer');
  r = await dash.handle(req('POST', '/api/dash/ready', { cookie: ck, post: { ref: ref(o1) } }));
  ok((await r.json()).ok === false, 'second tap is harmless (already ready)');

  sent.length = 0;
  r = await dash.handle(req('POST', '/api/dash/cancel', { cookie: ck, post: { ref: ref(o2) } }));
  ok((await r.json()).ok && sent.some(m => /can't prepare/.test(m.b)), 'Cancel: order cancelled, customer told');

  const other = await db.getClientById('cli-001');
  const foreign = await flows.signFlowToken({ clientId: 'cli-001', phone: other.operations_contact_phone });
  const fck = (await dash.handle(req('GET', '/d/' + foreign))).headers.get('set-cookie').split(';')[0];
  const o3 = await mk({});
  r = await dash.handle(req('POST', '/api/dash/cancel', { cookie: fck, post: { ref: ref(o3) } }));
  ok((await r.json()).ok === false, "another restaurant's session cannot touch this order");
  const stranger = await flows.signFlowToken({ clientId: 'cli-002', phone: '2340000000000' });
  ok((await dash.handle(req('GET', '/d/' + stranger))).status === 302 && (await dash.handle(req('GET', '/api/dash/orders', { cookie: (await dash.handle(req('GET', '/d/' + stranger))).headers.get('set-cookie').split(';')[0] }))).status === 401, 'session for a phone that is not the ops phone is refused');
  // menu + open/paused
  r = await dash.handle(req('GET', '/api/dash/menu', { cookie: ck })); const mj = await r.json();
  ok(mj.items.length > 0 && mj.items.every(i => typeof i.available === 'boolean'), 'menu lists items with availability');
  const it = mj.items[0];
  r = await dash.handle(req('POST', '/api/dash/menu', { cookie: ck, post: { id: it.id, available: false } }));
  ok((await r.json()).ok && (await (await dash.handle(req('GET', '/api/dash/menu', { cookie: ck }))).json()).items.find(i => i.id === it.id).available === false, 'sold-out toggle saves');
  r = await dash.handle(req('POST', '/api/dash/menu', { cookie: ck, post: { id: it.id, price: 4200 } }));
  ok((await r.json()).ok, 'price edit saves');
  r = await dash.handle(req('POST', '/api/dash/menu', { cookie: ck, post: { id: it.id, price: -5 } }));
  ok(r.status === 400, 'negative price refused');
  r = await dash.handle(req('POST', '/api/dash/menu', { cookie: fck, post: { id: it.id, available: true } }));
  ok(r.status === 404, "another restaurant cannot edit this restaurant's menu");
  r = await dash.handle(req('POST', '/api/dash/open', { cookie: ck, post: { open: false } }));
  ok((await db.getClientById('cli-002')).accepting_orders === false, 'Orders paused switch works');
  await dash.handle(req('POST', '/api/dash/open', { cookie: ck, post: { open: true } }));
  // profile editing
  r = await dash.handle(req('POST', '/api/dash/profile', { cookie: ck, post: { business_name: 'Suhas Kitchen Abuja', address: '5 Ahmadu Bello Way', opens_at: '08:00', closes_at: '21:30', info: 'We close at 9:30pm.', delivery: true, pickup: true } }));
  const c3 = await db.getClientById('cli-002');
  ok((await r.json()).ok && c3.business_name === 'Suhas Kitchen Abuja' && c3.address === '5 Ahmadu Bello Way' && c3.closes_at === '21:30' && c3.info_text === 'We close at 9:30pm.', 'profile saves name, address, hours and bot info');
  r = await dash.handle(req('POST', '/api/dash/profile', { cookie: ck, post: { opens_at: '25:99' } }));
  ok(r.status === 400, 'invalid opening time refused');
  r = await dash.handle(req('POST', '/api/dash/profile', { cookie: ck, post: { delivery: false, pickup: false } }));
  ok(r.status === 400, 'cannot turn off both delivery and pickup');
  r = await dash.handle(req('POST', '/api/dash/profile', { cookie: ck, post: { business_name: '   ' } }));
  ok(r.status === 400, 'empty business name refused');
  r = await dash.handle(req('POST', '/api/dash/profile', { cookie: ck, post: { operations_contact_phone: '2340000000001', offers_delivery: false } }));
  ok((await db.getClientById('cli-002')).operations_contact_phone === c2.operations_contact_phone, 'owner phone cannot be changed from the dashboard');
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
})().catch(e => { console.error('TEST CRASHED', e); process.exitCode = 1; }).finally(() => { if (backup) fs.writeFileSync(MOCK, backup); });
