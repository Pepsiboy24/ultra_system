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
  return { business: client.business_name || 'Your restaurant', open: client.accepting_orders !== false, phone: client.operations_contact_phone || '', address: client.address || '', opens_at: client.opens_at || '', closes_at: client.closes_at || '', info: client.info_text || '', delivery: client.offers_delivery !== false, pickup: client.offers_pickup !== false, counts, total, orders: rows, updated: dashboardService.formatWatTime() };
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
  if (request.method === 'GET' && path === '/api/dash/menu') {
    const menu = await db.getClientMenu(sess.client.id);
    return json({ items: menu.map(p => ({ id: String(p.id), name: p.name, price: Number(p.price), available: p.is_available !== false })).sort((x, y) => x.name.localeCompare(y.name)) });
  }

  if (request.method === 'POST') {
    // CSRF: cookie is SameSite=Strict; also require our header, JSON, and a same-origin Origin.
    const origin = request.headers.get('origin');
    if (request.headers.get('x-relay') !== '1' || !/json/.test(request.headers.get('content-type') || '') || (origin && origin !== url.origin)) return json({ error: 'forbidden' }, 403);
    let body = {};
    try { const t = await request.text(); if (t.length > 2000) return json({ error: 'too_large' }, 413); body = JSON.parse(t || '{}'); } catch (e) { return json({ error: 'bad_json' }, 400); }

    if (path === '/api/dash/open') {
      await db.setClientAcceptingOrders(sess.client.id, body.open === true);
      return json({ ok: true, message: body.open === true ? 'Taking orders' : 'Orders paused' });
    }
    if (path === '/api/dash/profile') {
      const f = {};
      const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
      if (body.business_name !== undefined) { f.business_name = str(body.business_name, 80); if (!f.business_name) return json({ ok: false, message: 'Business name cannot be empty.' }, 400); }
      if (body.address !== undefined) f.address = str(body.address, 200);
      for (const k of ['opens_at', 'closes_at']) {
        if (body[k] !== undefined) { const v = str(body[k], 5); if (v && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) return json({ ok: false, message: 'Use times like 08:00.' }, 400); f[k] = v; }
      }
      const del = typeof body.delivery === 'boolean' ? body.delivery : sess.client.offers_delivery !== false;
      const pick = typeof body.pickup === 'boolean' ? body.pickup : sess.client.offers_pickup !== false;
      if (!del && !pick) return json({ ok: false, message: 'Keep at least one of delivery or pickup on.' }, 400);
      if (typeof body.delivery === 'boolean') f.offers_delivery = body.delivery;
      if (typeof body.pickup === 'boolean') f.offers_pickup = body.pickup;
      if (body.info !== undefined) f.info_text = str(body.info, 600) || null;
      try { await db.updateClientProfile(sess.client.id, f); }
      catch (e) { console.error('profile save failed: ' + e.message); return json({ ok: false, message: 'Could not save. If you added address or hours, run migration 0006 first.' }, 500); }
      return json({ ok: true, message: 'Saved' });
    }
    if (path === '/api/dash/menu') {
      const menu = await db.getClientMenu(sess.client.id);
      const item = menu.find(p => String(p.id) === String(body.id));   // must belong to THIS restaurant
      if (!item) return json({ ok: false, message: 'Item not found.' }, 404);
      if (typeof body.available === 'boolean') await db.setProductAvailability(item.id, body.available, sess.client.id);
      if (body.price !== undefined) {
        const price = Number(body.price);
        if (!Number.isFinite(price) || price <= 0 || price > 10000000) return json({ ok: false, message: 'Enter a valid price.' }, 400);
        await db.setProductPrice(item.id, price, sess.client.id);
      }
      return json({ ok: true, message: 'Saved' });
    }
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

const PAGE = String.raw`<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name=theme-color content="#f2f2f7"><title>Dashboard</title><style>
:root{--bg:#f2f2f7;--card:#fff;--ink:#000;--mut:#8e8e93;--line:rgba(60,60,67,.14);--blue:#1daa61;--green:#1daa61;--red:#ff3b30;--seg:rgba(118,118,128,.12)}
@media(prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--ink:#fff;--line:rgba(84,84,88,.5);--seg:rgba(118,118,128,.24)}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.35 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;padding-bottom:calc(84px + env(safe-area-inset-bottom))}
.wrap{max-width:560px;margin:auto;padding:0 16px}header{padding:max(18px,env(safe-area-inset-top)) 0 4px;display:flex;align-items:flex-end;justify-content:space-between;gap:12px}
h1{margin:0;font-size:32px;font-weight:700;letter-spacing:-.5px}.sub{color:var(--mut);font-size:13px}
.sw{position:relative;width:51px;height:31px;border-radius:99px;background:var(--seg);border:0;padding:0;flex:none;transition:.2s}.sw:after{content:"";position:absolute;top:2px;left:2px;width:27px;height:27px;border-radius:50%;background:#fff;box-shadow:0 2px 4px rgba(0,0,0,.25);transition:.2s}.sw.on{background:var(--green)}.sw.on:after{left:22px}
.seg{display:flex;background:var(--seg);border-radius:9px;padding:2px;margin:14px 0}.seg button{flex:1;border:0;background:none;color:var(--ink);padding:7px 4px;border-radius:7px;font:600 13px inherit;font-family:inherit}.seg button.on{background:var(--card);box-shadow:0 1px 3px rgba(0,0,0,.15)}
.list{background:var(--card);border-radius:14px;overflow:hidden;margin:0 0 16px}.row{display:flex;align-items:center;gap:12px;padding:13px 16px;border:0;background:none;width:100%;text-align:left;color:inherit;font:inherit;border-bottom:.5px solid var(--line)}.row:last-child{border:0}
.av{width:40px;height:40px;border-radius:50%;background:var(--seg);display:grid;place-items:center;font-weight:600;color:var(--mut);flex:none}.g{flex:1;min-width:0}.g b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.mut{color:var(--mut);font-size:14px}
.chip{font-size:12px;font-weight:600;padding:2px 8px;border-radius:99px;background:var(--seg);color:var(--mut)}.chip.d{background:rgba(0,122,255,.12);color:var(--blue)}
.empty{text-align:center;color:var(--mut);padding:56px 0}.cap{color:var(--mut);font-size:13px;text-transform:uppercase;margin:18px 16px 6px}
input.pr{width:92px;text-align:right;border:0;background:var(--seg);border-radius:8px;padding:7px 8px;color:var(--ink);font:inherit}
nav{position:fixed;left:0;right:0;bottom:0;display:flex;justify-content:center;gap:0;background:color-mix(in srgb,var(--card) 82%,transparent);-webkit-backdrop-filter:saturate(180%) blur(20px);backdrop-filter:saturate(180%) blur(20px);border-top:.5px solid var(--line);padding:8px 0 calc(8px + env(safe-area-inset-bottom))}
nav button{flex:1;max-width:180px;border:0;background:none;color:var(--mut);font:600 11px inherit;font-family:inherit;display:grid;gap:2px;justify-items:center}nav button.on{color:var(--blue)}nav svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.sheet{position:fixed;inset:0;background:rgba(0,0,0,.4);display:none;align-items:flex-end;justify-content:center;z-index:5}.sheet.show{display:flex}.sheet>div{background:var(--bg);width:100%;max-width:560px;border-radius:20px 20px 0 0;padding:16px 16px calc(20px + env(safe-area-inset-bottom));max-height:86vh;overflow:auto}
.fld{display:block;width:100%;border:0;background:none;color:var(--ink);font:inherit;text-align:right;padding:0;outline:none}textarea.fld{text-align:left;min-height:84px;resize:vertical}.btn{display:block;width:100%;padding:14px;border-radius:12px;border:0;font:600 16px inherit;font-family:inherit;margin-top:10px;background:var(--card);color:var(--blue)}.btn.go{background:var(--green);color:#fff}.btn.no{color:var(--red)}.btn:disabled{opacity:.5}
#msg{position:fixed;left:50%;top:max(14px,env(safe-area-inset-top));transform:translateX(-50%);background:rgba(60,60,67,.92);color:#fff;padding:10px 16px;border-radius:99px;font-size:14px;display:none;z-index:9}
</style></head><body><div class=wrap><header><div><h1 id=t>Orders</h1><div class=sub id=s></div></div><button class=sw id=sw aria-label="Taking orders"></button></header><div id=v></div></div>
<nav><button id=n_orders><svg viewBox="0 0 24 24"><path d="M6 3h12v18H6zM9 8h6M9 12h6M9 16h4"/></svg>Orders</button><button id=n_menu><svg viewBox="0 0 24 24"><rect x=4 y=4 width=7 height=7 rx=1.5 /><rect x=13 y=4 width=7 height=7 rx=1.5 /><rect x=4 y=13 width=7 height=7 rx=1.5 /><rect x=13 y=13 width=7 height=7 rx=1.5 /></svg>Menu</button><button id=n_profile><svg viewBox="0 0 24 24"><circle cx=12 cy=8 r=4 /><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></svg>Profile</button></nav>
<div class=sheet id=sh><div id=shc></div></div><div id=msg></div><script>
var S={tab:'orders',f:'new',d:null,m:null,busy:false};function $(i){return document.getElementById(i)}
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
function toast(t){var m=$('msg');m.textContent=t;m.style.display='block';setTimeout(function(){m.style.display='none'},2600)}
function api(p,b){var o=b?{method:'POST',headers:{'Content-Type':'application/json','X-Relay':'1'},body:JSON.stringify(b)}:{cache:'no-store'};return fetch('/api/dash/'+p,o).then(function(r){if(r.status===401){location.href='/d';throw 0}return r.json()})}
function post(p,b,done){api(p,b).then(function(j){toast(j.message||j.error||'Done');if(done)done(j)}).catch(function(){toast('Network problem')})}
function ini(n){return (n||'?').trim().split(/\s+/).map(function(w){return w[0]}).slice(0,2).join('').toUpperCase()}
function close(){$('sh').classList.remove('show')}$('sh').onclick=function(e){if(e.target===this)close()}
function sheet(o){var c=$('shc');c.textContent='';c.appendChild(el('h1','','#'+o.ref));c.appendChild(el('div','sub',o.type+' · '+o.time+(o.customer?' · '+o.customer:'')));
var l=el('div','list');l.style.marginTop='14px';o.items.forEach(function(i){var r=el('div','row');r.appendChild(el('span','g',i.q+'× '+i.name));l.appendChild(r)});var t=el('div','row');t.appendChild(el('b','g','Total'));t.appendChild(el('b','',o.total));l.appendChild(t);c.appendChild(l);
if(o.address){var a=el('div','list');var r=el('div','row');r.appendChild(el('span','g','Deliver to: '+o.address));a.appendChild(r);c.appendChild(a)}
if(o.status!=='ready'){var g=el('button','btn go','Mark ready');g.onclick=function(){g.disabled=true;post('ready',{ref:o.ref},function(){close();load()})};c.appendChild(g)}
var n=el('button','btn no','Cancel order');n.onclick=function(){if(!confirm('Cancel order #'+o.ref+'? The customer will be told.'))return;post('cancel',{ref:o.ref},function(){close();load()})};c.appendChild(n);
var x=el('button','btn','Close');x.onclick=close;c.appendChild(x);$('sh').classList.add('show')}
function orders(){var d=S.d,v=$('v');v.textContent='';var seg=el('div','seg');[['new','New'],['preparing','Preparing'],['ready','Ready']].forEach(function(k){var b=el('button',S.f===k[0]?'on':'',k[1]+(d.counts[k[0]]?' '+d.counts[k[0]]:''));b.onclick=function(){S.f=k[0];render()};seg.appendChild(b)});v.appendChild(seg);
var rows=d.orders.filter(function(o){return o.status===S.f});if(!rows.length){v.appendChild(el('div','empty','Nothing here'));return}
var l=el('div','list');rows.forEach(function(o){var r=el('button','row');r.appendChild(el('div','av',ini(o.customer||o.ref)));var g=el('div','g');g.appendChild(el('b','',(o.customer||'Customer')+' · #'+o.ref));g.appendChild(el('div','mut',o.items.map(function(i){return i.q+'× '+i.name}).join(', ')));r.appendChild(g);var e=el('div','');e.style.textAlign='right';e.appendChild(el('b','',o.total));var c=el('div','');c.appendChild(el('span','chip'+(o.type==='Delivery'?' d':''),o.type));e.appendChild(c);r.appendChild(e);r.onclick=function(){sheet(o)};l.appendChild(r)});v.appendChild(l)}
function menu(){var v=$('v');v.textContent='';if(!S.m){v.appendChild(el('div','empty','Loading…'));return}v.appendChild(el('div','cap','Tap to mark sold out'));var l=el('div','list');
S.m.forEach(function(p){var r=el('div','row');var g=el('div','g');g.appendChild(el('b','',p.name));g.appendChild(el('div','mut',p.available?'Available':'Sold out'));r.appendChild(g);
var i=el('input','pr');i.type='number';i.inputMode='decimal';i.value=p.price;i.onchange=function(){post('menu',{id:p.id,price:i.value},function(j){if(!j.ok)i.value=p.price;else p.price=Number(i.value)})};r.appendChild(i);
var s=el('button','sw'+(p.available?' on':''));s.setAttribute('aria-label','Available');s.onclick=function(){p.available=!p.available;post('menu',{id:p.id,available:p.available},function(){render()})};r.appendChild(s);l.appendChild(r)});v.appendChild(l)}
function field(l,label,val,type,key){var r=el('label','row');r.appendChild(el('span','g',label));var i=el('input','fld');i.type=type||'text';i.value=val||'';i.id='f_'+key;r.appendChild(i);l.appendChild(r)}
function toggle(l,label,on,key){var r=el('div','row');r.appendChild(el('span','g',label));var s=el('button','sw'+(on?' on':''));s.id='t_'+key;s.onclick=function(){s.classList.toggle('on')};r.appendChild(s);l.appendChild(r)}
function profile(){var d=S.d,v=$('v');if(v.dataset.p&&S.edit)return;v.textContent='';v.dataset.p='1';S.edit=1;var l=el('div','list');field(l,'Business name',d.business,'text','name');field(l,'Address',d.address,'text','address');field(l,'Opens',d.opens_at,'time','opens');field(l,'Closes',d.closes_at,'time','closes');v.appendChild(l);
v.appendChild(el('div','cap','Customers can choose'));var o=el('div','list');toggle(o,'Delivery',d.delivery,'delivery');toggle(o,'Pickup',d.pickup,'pickup');v.appendChild(o);
v.appendChild(el('div','cap','What the bot tells customers'));var n=el('div','list');var ta=el('textarea','fld');ta.id='f_info';ta.value=d.info||'';ta.placeholder='Opening times, delivery areas, payment on pickup...';var rw=el('div','row');rw.appendChild(ta);n.appendChild(rw);v.appendChild(n);
v.appendChild(el('div','cap','Account'));var a=el('div','list');var p=el('div','row');p.appendChild(el('span','g','Owner phone'));p.appendChild(el('span','mut',d.phone));a.appendChild(p);v.appendChild(a);
var sv=el('button','btn go','Save changes');sv.onclick=function(){sv.disabled=true;post('profile',{business_name:$('f_name').value,address:$('f_address').value,opens_at:$('f_opens').value,closes_at:$('f_closes').value,delivery:$('t_delivery').classList.contains('on'),pickup:$('t_pickup').classList.contains('on'),info:$('f_info').value},function(j){sv.disabled=false;if(j.ok){S.edit=0;load()}})};v.appendChild(sv)}
function render(){['orders','menu','profile'].forEach(function(k){$('n_'+k).className=S.tab===k?'on':''});$('t').textContent=S.tab[0].toUpperCase()+S.tab.slice(1);if(!S.d)return;$('sw').className='sw'+(S.d.open?' on':'');$('s').textContent=(S.d.business||'')+' · '+(S.d.open?'Taking orders':'Orders paused')+' · '+S.d.updated;
document.title=(S.d.counts.new?'('+S.d.counts.new+') ':'')+'Dashboard';if(S.tab==='orders')orders();else if(S.tab==='menu')menu();else profile()}
function load(){if(S.busy)return;S.busy=true;api('orders').then(function(d){S.d=d;render()}).catch(function(){}).then(function(){S.busy=false})}
function loadMenu(){api('menu').then(function(j){S.m=j.items;render()}).catch(function(){})}
['orders','menu','profile'].forEach(function(k){$('n_'+k).onclick=function(){S.tab=k;S.edit=0;$('v').dataset.p='';if(k==='menu')loadMenu();render()}});
$('sw').onclick=function(){if(!S.d)return;S.d.open=!S.d.open;render();post('open',{open:S.d.open})};
load();setInterval(function(){if(!document.hidden&&S.tab!=='menu')load()},8000);document.addEventListener('visibilitychange',function(){if(!document.hidden)load()});
</script></body></html>`;

module.exports = { handle };
