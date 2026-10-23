/**
 * Owner web dashboard — Stage 1: live orders board with Mark ready / Cancel.
 *
 * The owner taps the link button the bot sends (/d/<signed token>, 30 min). The
 * token is exchanged for an 8-hour HttpOnly session cookie, then every API call
 * re-checks that the session's phone is still the restaurant's operations phone.
 * Every action is scoped to the session's restaurant (cross-tenant safe).
 */
const db = require('../config/db');
const dashboardService = require('./dashboardService');
const flows = require('./flowsEndpoint');
const restaurantService = require('./restaurantService');
const { formatNaira } = require('../utils/money');

const SESSION_MS = 8 * 60 * 60 * 1000;
const cleanPhone = (n) => String(n || '').replace(/\D/g, '');
const SEC_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...SEC_HEADERS, 'Content-Type': 'application/json' } });
const html = (body, status = 200) => new Response(body, { status, headers: { ...SEC_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'" } });

function cookie(request, name) {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : null;
}

async function session(request) {
  const s = await flows.verifyFlowToken(cookie(request, 'relay_sess'));
  if (!s) return null;
  const client = await db.getClientById(s.clientId);
  if (!client || cleanPhone(client.operations_contact_phone) !== s.phone) return null;
  return { client, phone: s.phone };
}

const EXPIRED = `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><body style="font-family:system-ui;padding:32px;text-align:center"><h2>Link expired</h2><p>Open WhatsApp and tap <b>Open dashboard</b> again.</p></body>`;

async function ordersPayload(client) {
  const { counts, total, orders } = await dashboardService.getTodaySummary(client.id);
  const rows = [];
  for (const o of dashboardService.activeOrders(orders)) {
    const items = dashboardService.aggregateItems(await db.getOrderItems(o.id, client.id));
    rows.push({
      ref: dashboardService.shortId(o), status: o.group, type: o.order_type === 'delivery' ? 'Delivery' : 'Pickup',
      customer: o.customer_name || '', address: o.order_type === 'delivery' ? (o.delivery_location || '') : '',
      items: items.map(i => ({ q: i.quantity, name: i.product_name })), total: formatNaira(o.total_amount),
      time: dashboardService.formatWatTime(new Date(o.created_at))
    });
  }
  return { business: client.business_name || 'Your restaurant', open: client.accepting_orders !== false, counts, total, orders: rows, updated: dashboardService.formatWatTime() };
}

async function handle(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (request.method === 'GET' && path.startsWith('/d/')) {
    const link = await flows.verifyFlowToken(path.slice(3));
    if (!link) return html(EXPIRED, 401);
    const sess = await flows.signFlowToken({ clientId: link.clientId, phone: link.phone }, SESSION_MS);
    return new Response(null, { status: 302, headers: { ...SEC_HEADERS, Location: '/d', 'Set-Cookie': `relay_sess=${sess}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}` } });
  }
  if (request.method === 'GET' && path === '/d') {
    return (await session(request)) ? html(PAGE) : html(EXPIRED, 401);
  }
  if (!path.startsWith('/api/dash/')) return null;

  const sess = await session(request);
  if (!sess) return json({ error: 'expired' }, 401);
  if (request.method === 'GET' && path === '/api/dash/orders') return json(await ordersPayload(sess.client));

  if (request.method === 'POST') {
    // CSRF: cookie is SameSite=Strict; also require our header, JSON, and a same-origin Origin.
    const origin = request.headers.get('origin');
    if (request.headers.get('x-relay') !== '1' || !/json/.test(request.headers.get('content-type') || '') || (origin && origin !== url.origin)) return json({ error: 'forbidden' }, 403);
    let body = {};
    try { const t = await request.text(); if (t.length > 2000) return json({ error: 'too_large' }, 413); body = JSON.parse(t || '{}'); } catch (e) { return json({ error: 'bad_json' }, 400); }
    const ref = String(body.ref || '');
    if (!/^[A-Za-z0-9-]{4,40}$/.test(ref)) return json({ error: 'bad_ref' }, 400);
    if (path === '/api/dash/ready') {
      const r = await restaurantService.markOrderReady({ from: sess.phone, client: sess.client, ref, quiet: true });
      return json({ ok: r.action === 'ready', message: r.reply });
    }
    if (path === '/api/dash/cancel') {
      const r = await restaurantService.cancelOrderByRestaurant({ client: sess.client, ref });
      return json({ ok: r.ok, message: r.ok ? `Order #${ref.toUpperCase()} cancelled — customer told.` : 'Order not found or already finished.' });
    }
  }
  return json({ error: 'not_found' }, 404);
}

const PAGE = String.raw`<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Dashboard</title><style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#14181f;--mut:#6b7280;--line:#e5e7eb;--new:#2563eb;--prep:#d97706;--ok:#059669;--bad:#dc2626}
@media(prefers-color-scheme:dark){:root{--bg:#0e1116;--card:#171b22;--ink:#eef0f3;--mut:#9aa3af;--line:#262c36}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.4 system-ui,sans-serif}
header{padding:18px 16px 8px;max-width:640px;margin:auto}h1{margin:0;font-size:20px}.pill{display:inline-block;margin-top:6px;padding:3px 10px;border-radius:99px;font-size:12px;background:var(--line)}
.sum{display:flex;gap:8px;max-width:640px;margin:8px auto;padding:0 16px}.sum div{flex:1;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px;text-align:center}.sum b{display:block;font-size:20px}.sum span{font-size:12px;color:var(--mut)}
main{max-width:640px;margin:auto;padding:8px 16px 40px}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px;margin:10px 0;border-left:4px solid var(--new)}
.card.preparing{border-left-color:var(--prep)}.card.ready{border-left-color:var(--ok)}.row{display:flex;justify-content:space-between;gap:8px}.mut{color:var(--mut);font-size:13px}
.items{margin:8px 0;padding-left:18px}.btns{display:flex;gap:8px;margin-top:10px}button{flex:1;padding:11px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);font:inherit;cursor:pointer}
button.go{background:var(--ok);border-color:var(--ok);color:#fff;font-weight:600}button.no{color:var(--bad)}button:disabled{opacity:.5}.empty{text-align:center;color:var(--mut);padding:40px 0}#msg{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:10px 16px;border-radius:10px;display:none}
</style></head><body><header><h1 id=biz>Dashboard</h1><span class=pill id=open></span> <span class=mut id=upd></span></header>
<div class=sum><div><b id=cn>0</b><span>New</span></div><div><b id=cp>0</b><span>Preparing</span></div><div><b id=cr>0</b><span>Ready</span></div></div>
<main id=list><div class=empty>Loading…</div></main><div id=msg></div><script>
var busy=false,seen={};function $(i){return document.getElementById(i)}
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
function toast(t){var m=$('msg');m.textContent=t;m.style.display='block';setTimeout(function(){m.style.display='none'},3000)}
function act(path,ref,b){if(path==='cancel'&&!confirm('Cancel order #'+ref+'? The customer will be told.'))return;b.disabled=true;
fetch('/api/dash/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Relay':'1'},body:JSON.stringify({ref:ref})}).then(function(r){return r.json()}).then(function(j){toast(j.message||j.error||'Done');load()}).catch(function(){toast('Network problem');b.disabled=false})}
function card(o){var c=el('div','card '+o.status);var r=el('div','row');r.appendChild(el('b','','#'+o.ref+' · '+o.type));r.appendChild(el('span','mut',o.time));c.appendChild(r);
if(o.customer)c.appendChild(el('div','mut',o.customer));if(o.address)c.appendChild(el('div','mut','📍 '+o.address));
var u=el('ul','items');o.items.forEach(function(i){u.appendChild(el('li','',i.q+'x '+i.name))});c.appendChild(u);c.appendChild(el('b','',o.total));
var bs=el('div','btns');if(o.status!=='ready'){var g=el('button','go','✅ Mark ready');g.onclick=function(){act('ready',o.ref,g)};bs.appendChild(g)}
var n=el('button','no','Cancel');n.onclick=function(){act('cancel',o.ref,n)};bs.appendChild(n);c.appendChild(bs);return c}
function load(){if(busy)return;busy=true;fetch('/api/dash/orders',{cache:'no-store'}).then(function(r){if(r.status===401){location.href='/d';throw 0}return r.json()}).then(function(d){
$('biz').textContent=d.business;$('open').textContent=d.open?'🟢 Open':'🔴 Closed';$('upd').textContent='Updated '+d.updated;$('cn').textContent=d.counts.new;$('cp').textContent=d.counts.preparing;$('cr').textContent=d.counts.ready;
var l=$('list');l.textContent='';if(!d.orders.length)l.appendChild(el('div','empty','No open orders 🎉'));d.orders.forEach(function(o){l.appendChild(card(o))});
var fresh=d.orders.filter(function(o){return !seen[o.ref]}).length;d.orders.forEach(function(o){seen[o.ref]=1});document.title=(d.counts.new?'('+d.counts.new+') ':'')+'Dashboard';if(fresh&&navigator.vibrate)navigator.vibrate(200)}).catch(function(){}).then(function(){busy=false})}
load();setInterval(function(){if(!document.hidden)load()},8000);document.addEventListener('visibilitychange',function(){if(!document.hidden)load()});
</script></body></html>`;

module.exports = { handle };
