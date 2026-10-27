/**
 * Self-serve restaurant onboarding on the shared Relay (Ultra Tea) number.
 *   1. Form -> submit() stores a PENDING application and returns a JOIN code.
 *   2. Owner sends "JOIN <code>" from the owner phone -> activate() creates the
 *      restaurant + menu and sends the owner menu/dashboard link.
 *   3. Customers arrive via wa.me/<hub>?text=ORDER <code> -> routeHubMessage()
 *      remembers which restaurant they are talking to.
 */
const db = require('../config/db');
const whatsappService = require('./whatsappService');
const flowsEndpoint = require('./flowsEndpoint');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const digits = (v) => String(v || '').replace(/\D/g, '');
const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const hubNumber = () => digits(process.env.RELAY_HUB_NUMBER) || '2347042335664';

function newCode() {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(6));
  return [...b].map(x => ALPHABET[x % ALPHABET.length]).join('');
}
async function hash(v) {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode('relay:' + v));
  return [...new Uint8Array(buf)].slice(0, 12).map(x => x.toString(16).padStart(2, '0')).join('');
}
/** 08012345678 / 8012345678 / +234 801... -> 2348012345678 (null if not plausible). */
function normPhone(v) {
  let d = digits(v);
  if (d.startsWith('0') && d.length === 11) d = '234' + d.slice(1);
  else if (d.length === 10) d = '234' + d;
  return /^234\d{10}$/.test(d) ? d : null;
}

/** "Jollof rice - 2500" lines; a line with no price becomes a category heading. */
function parseMenu(text) {
  const items = []; const seen = new Set(); let cat = null;
  for (let line of String(text || '').split(/\r?\n/)) {
    line = line.trim(); if (!line) continue;
    const m = line.match(/^(.+?)\s*[-–—:,|=]\s*(?:₦|NGN|N)?\s*([\d,]+(?:\.\d{1,2})?)\s*$/i) || line.match(/^(.+?)\s+(?:₦|NGN|N)?\s*([\d,]{3,}(?:\.\d{1,2})?)\s*$/i);
    if (m) {
      const price = Number(m[2].replace(/,/g, '')); const name = m[1].trim().slice(0, 80);
      if (name && price > 0 && price <= 10000000 && !seen.has(name.toLowerCase()) && items.length < 150) { seen.add(name.toLowerCase()); items.push({ name, price, category: cat }); }
    } else if (/^[^\d₦]{2,40}:?$/.test(line)) cat = line.replace(/:$/, '').trim().slice(0, 40);
  }
  return items;
}

/** @returns {{ok:true, code, joinUrl, items:number} | {ok:false, status, error}} */
async function submit(body, ip) {
  const b = body || {};
  if (b.website) return { ok: true, code: 'XXXXXX', joinUrl: '#', items: 0 };      // honeypot: pretend success
  const name = str(b.business_name, 80), owner = str(b.owner_name, 80), email = str(b.email, 120).toLowerCase();
  const phone = normPhone(b.owner_phone);
  const kitchen = b.kitchen_phone ? normPhone(b.kitchen_phone) : null;
  if (!name) return { ok: false, status: 400, error: 'Please enter your business name.' };
  if (!owner) return { ok: false, status: 400, error: 'Please enter the owner name.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, status: 400, error: 'Please enter a valid email.' };
  if (!phone) return { ok: false, status: 400, error: 'Enter the owner WhatsApp number, e.g. 0803 123 4567.' };
  if (b.kitchen_phone && !kitchen) return { ok: false, status: 400, error: 'The kitchen number looks wrong.' };
  if (!str(b.address, 200)) return { ok: false, status: 400, error: 'Please enter your address.' };
  const delivery = b.delivery === true, pickup = b.pickup === true;
  if (!delivery && !pickup) return { ok: false, status: 400, error: 'Choose pickup, delivery, or both.' };
  if (b.consent !== true) return { ok: false, status: 400, error: 'Please tick the consent box.' };
  for (const k of ['opens_at', 'closes_at']) if (b[k] && !/^([01]\d|2[0-3]):[0-5]\d$/.test(b[k])) return { ok: false, status: 400, error: 'Use times like 08:00.' };
  const menu = parseMenu(b.menu_text);
  if (menu.length < 1) return { ok: false, status: 400, error: 'Add at least one menu item, e.g. "Jollof rice - 2500".' };

  const ipHash = await hash(ip || 'unknown');
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  if ((await db.obCountSince('onboarding_applications', 'ip_hash', ipHash, since)) >= 5) return { ok: false, status: 429, error: 'Too many attempts. Try again in an hour.' };

  const data = {
    owner_name: owner, email, address: str(b.address, 200), area: str(b.area, 80), description: str(b.description, 300),
    opens_at: b.opens_at || '', closes_at: b.closes_at || '', link: str(b.link, 200), delivery, pickup,
    delivery_areas: str(b.delivery_areas, 200), delivery_fee: str(b.delivery_fee, 40), min_order: str(b.min_order, 40),
    prep_minutes: str(b.prep_minutes, 10), payment: str(b.payment, 120) || 'Pay on pickup or delivery', policies: str(b.policies, 200),
    kitchen_phone: kitchen, existing_number: str(b.existing_number, 40), existing_number_type: str(b.existing_number_type, 20),
    sales_rep: str(b.sales_rep, 80), menu, consented_at: new Date().toISOString()
  };
  let code = newCode();
  for (let i = 0; i < 5 && await db.obFind('onboarding_applications', 'code', code); i++) code = newCode();
  await db.obInsert('onboarding_applications', { code, status: 'pending', business_name: name, owner_phone: phone, data, ip_hash: ipHash });

  const alertPhone = digits(process.env.ALERT_PHONE);
  if (alertPhone) whatsappService.sendTextMessage(alertPhone, `New signup: ${name} (${phone}), code ${code}, ${menu.length} items.`).catch(() => {});
  console.log(`New onboarding application: ${name} (${phone}) code ${code}`);
  return { ok: true, code, joinUrl: `https://wa.me/${hubNumber()}?text=${encodeURIComponent('JOIN ' + code)}`, items: menu.length };
}

function infoText(d) {
  const parts = [];
  if (d.description) parts.push(d.description);
  if (d.opens_at && d.closes_at) parts.push(`Open ${d.opens_at}-${d.closes_at}.`);
  if (d.delivery && d.delivery_areas) parts.push(`Delivers to ${d.delivery_areas}${d.delivery_fee ? ` (fee ${d.delivery_fee})` : ''}.`);
  if (d.min_order) parts.push(`Minimum order ${d.min_order}.`);
  parts.push(`Payment: ${d.payment}.`);
  if (d.policies) parts.push(d.policies);
  return parts.join(' ').slice(0, 600);
}

/** JOIN <code> from the owner phone. Sends its own replies; returns a status string. */
async function activate(from, rawCode) {
  const code = String(rawCode || '').toUpperCase();
  const app = await db.obFind('onboarding_applications', 'code', code);
  if (!app) { await whatsappService.sendTextMessage(from, `I couldn't find the code *${code}*. Check it on the signup page, or sign up again.`); return 'join_unknown'; }
  if (digits(from) !== app.owner_phone) { await whatsappService.sendTextMessage(from, `That code was registered for a different phone. Send it from the owner number you entered in the form.`); return 'join_wrong_phone'; }
  if (app.status === 'active') { await whatsappService.sendTextMessage(from, `*${app.business_name}* is already active. Type *hi* to open your menu.`); return 'join_already_active'; }

  const d = app.data || {};
  const [client] = await db.obInsert('clients', {
    business_name: app.business_name, whatsapp_number: `hub-${code}`, business_category: 'restaurant', code,
    operations_contact_phone: app.owner_phone, kitchen_contact_phone: d.kitchen_phone || null,
    offers_delivery: !!d.delivery, offers_pickup: !!d.pickup, accepting_orders: true,
    address: d.address, opens_at: d.opens_at || null, closes_at: d.closes_at || null, info_text: infoText(d)
  });
  const seen = new Set();
  const products = (d.menu || []).map((m, i) => ({ client_id: client.id, name: m.name, sku: `${code}-${i + 1}`, category: m.category || null, price: m.price, stock_quantity: 0, is_available: true }))
    .filter(p => !seen.has(p.name.toLowerCase()) && seen.add(p.name.toLowerCase()));
  await db.obInsert('products', products);
  await db.obUpdate('onboarding_applications', 'code', code, { status: 'active', client_id: client.id, activated_at: new Date().toISOString() });

  const link = `https://wa.me/${hubNumber()}?text=${encodeURIComponent('ORDER ' + code)}`;
  await whatsappService.sendTextMessage(from, `You're live, *${app.business_name}*!\n\nYour customer link (share it or put it on a QR code):\n${link}\n\n${products.length} menu items added. Type *hi* any time for your orders menu and dashboard.`);
  try {
    const base = process.env.APP_BASE_URL;
    if (base && process.env.FLOWS_TOKEN_SECRET) {
      const token = await flowsEndpoint.signFlowToken({ clientId: client.id, phone: from }, 30 * 60 * 1000);
      await whatsappService.sendCtaUrl(from, `Your dashboard. Tap to open (valid 30 minutes).`, 'Open dashboard', `${base}/d/${token}`);
    }
  } catch (e) { console.error('welcome dashboard link failed: ' + e.message); }
  return 'join_activated';
}

/**
 * Messages that arrive on the shared Relay number. Returns
 * { handled:true, status } when fully answered here, otherwise { client, text? }.
 */
async function routeHubMessage({ from, text }) {
  const f = digits(from); const t = String(text || '').trim();
  const join = t.match(/^join\s+([a-z0-9]{4,10})$/i);
  if (join) return { handled: true, status: await activate(from, join[1]) };

  const order = t.match(/\b(?:order|menu)\s+([a-z2-9]{6})\b/i);
  if (order) {
    const c = await db.obFind('clients', 'code', order[1].toUpperCase());
    if (c) { await db.obUpsert('customer_routes', { customer_phone: f, client_id: c.id, updated_at: new Date().toISOString() }, 'customer_phone'); return { client: c, text: 'hi' }; }
  }
  const staff = (await db.obFind('clients', 'operations_contact_phone', f)) || (await db.obFind('clients', 'kitchen_contact_phone', f));
  if (staff) return { client: staff };
  const route = await db.obFind('customer_routes', 'customer_phone', f);
  const routed = route ? await db.getClientById(route.client_id) : null;
  if (routed) return { client: routed };

  await whatsappService.sendTextMessage(from, `Hi! To order, please use your restaurant's Relay link or QR code. If you're a restaurant owner, sign up at ${process.env.APP_BASE_URL || ''}/signup`);
  return { handled: true, status: 'hub_no_route' };
}

module.exports = { submit, activate, routeHubMessage, parseMenu, normPhone };
