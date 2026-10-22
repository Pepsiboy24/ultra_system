/**
 * Owner-dashboard data: today's orders grouped by status. Shared by the
 * WhatsApp Flow dashboard and the text ORDERS command so both always agree.
 * "Today" = since midnight Nigerian time (WAT, UTC+1, no daylight saving).
 */
const db = require('../config/db');
const { formatNaira } = require('../utils/money');

const WAT_OFFSET_MS = 60 * 60 * 1000;

const STATUS_GROUP = {
  approved: 'new',
  in_progress: 'preparing',
  ready_for_customer: 'ready',
  cancelled: 'cancelled',
  rejected: 'cancelled'
};
const STATUS_LABEL = { new: 'New', preparing: 'Preparing', ready: 'Ready', cancelled: 'Cancelled' };

function startOfTodayWatIso(now = new Date()) {
  const wat = new Date(now.getTime() + WAT_OFFSET_MS);
  wat.setUTCHours(0, 0, 0, 0);
  return new Date(wat.getTime() - WAT_OFFSET_MS).toISOString();
}

function formatWatTime(now = new Date()) {
  const wat = new Date(now.getTime() + WAT_OFFSET_MS);
  return `${String(wat.getUTCHours()).padStart(2, '0')}:${String(wat.getUTCMinutes()).padStart(2, '0')}`;
}

/** @returns {Promise<{counts:Object, total:number, orders:Object[]}>} */
async function getTodaySummary(clientId, now = new Date()) {
  const rows = await db.getOrdersSince(clientId, startOfTodayWatIso(now));
  const counts = { new: 0, preparing: 0, ready: 0, cancelled: 0 };
  const orders = rows.map(o => ({ ...o, group: STATUS_GROUP[o.status] || 'other' }));
  for (const o of orders) if (counts[o.group] !== undefined) counts[o.group] += 1;
  return { counts, total: orders.length, orders };
}

function summaryLine(counts) {
  return `New ${counts.new} · Preparing ${counts.preparing} · Ready ${counts.ready}`;
}

/** Orders the kitchen still has to act on: new, preparing, ready (oldest first). */
function activeOrders(orders) {
  return orders.filter(o => ['new', 'preparing', 'ready'].includes(o.group))
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
}

function shortId(order) {
  return String(order.id).slice(0, 8).toUpperCase();
}

const GROUP_EMOJI = { new: '🆕', preparing: '🍳', ready: '✅', cancelled: '❌' };

/** One-line description of an order (used where items aren't available). */
function describeOrder(o) {
  const type = o.order_type === 'delivery' ? 'Delivery' : 'Pickup';
  const who = o.customer_name ? ` · ${o.customer_name}` : '';
  return `#${shortId(o)} · ${type}${who} · ${formatNaira(o.total_amount)} · ${STATUS_LABEL[o.group] || o.status}`;
}

/** Merge rows of the same product (an add-on can repeat a dish): [{product_name, quantity}, ...]. */
function aggregateItems(items) {
  const byName = new Map();
  for (const i of items || []) {
    const key = i.product_name || 'Item';
    byName.set(key, (byName.get(key) || 0) + Number(i.quantity || 0));
  }
  return [...byName.entries()].map(([product_name, quantity]) => ({ product_name, quantity }));
}

/** "2x Jollof Rice, 1x Chapman" for one order (best effort). */
async function itemsLine(order, clientId) {
  try {
    const items = aggregateItems(await db.getOrderItems(order.id, clientId));
    return items.map(i => `${i.quantity}x ${i.product_name}`).join(', ');
  } catch (e) { return ''; }
}

/** Text for the ORDERS command — grouped, with items, easy to scan in WhatsApp. */
async function buildOrdersText(clientId, now = new Date()) {
  const { counts, total, orders } = await getTodaySummary(clientId, now);
  if (total === 0) return `📋 *No orders yet today.*`;
  const head = `📋 *Today — ${total} order${total === 1 ? '' : 's'}*\n` +
    `🆕 New ${counts.new} · 🍳 Preparing ${counts.preparing} · ✅ Ready ${counts.ready}`;
  const active = activeOrders(orders);
  if (active.length === 0) return `${head}\n\nNothing waiting right now. ✅`;

  const blocks = [];
  for (const o of active.slice(0, 12)) {
    const type = o.order_type === 'delivery' ? 'Delivery' : 'Pickup';
    const who = o.customer_name ? `${o.customer_name} — ` : '';
    const items = await itemsLine(o, clientId);
    blocks.push(
      `${GROUP_EMOJI[o.group] || '•'} *#${shortId(o)}* · ${type}\n` +
      `${who}${items || 'items not available'}\n` +
      `${formatNaira(o.total_amount)} · ${formatWatTime(new Date(o.created_at))}`
    );
  }
  const more = active.length > 12 ? `\n\n…and ${active.length - 12} more` : '';
  return `${head}\n\n${blocks.join('\n\n')}${more}\n\nTo mark one ready, type *hi* and tap *Mark order ready*.`;
}

module.exports = {
  startOfTodayWatIso, formatWatTime, getTodaySummary, summaryLine, activeOrders,
  describeOrder, buildOrdersText, shortId, aggregateItems, STATUS_LABEL
};
