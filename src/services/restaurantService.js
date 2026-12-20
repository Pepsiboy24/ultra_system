/**
 * Restaurant Service
 *
 * The parallel order flow for clients with business_category = 'restaurant'.
 * This lives NEXT TO (never inside) the b2b/dropshipper pipeline in
 * orderService.js: every branch below is gated on the client's category by
 * whatsappController, so supplier/credit logic is untouched for non-restaurant
 * clients.
 *
 * Flow (customer side):
 *   idle                  -> menu-based AI match -> 'r_awaiting_confirm'
 *   r_awaiting_confirm    -> Confirm/Cancel buttons (or yes/no text)
 *   r_awaiting_fulfillment-> Delivery/Pickup buttons (or text), filtered by
 *                           the client's offers_delivery/offers_pickup
 *   r_awaiting_location   -> text address OR location pin (if pin only, the
 *                           customer is asked once for a landmark)
 *   r_awaiting_landmark   -> landmark/house number follow-up
 *   r_awaiting_name       -> "Should I put this under <profile name>?" Yes/Change
 *                           (skipped for returning customers: name is saved
 *                           per restaurant + phone)
 *   -> order created + kitchen/ops notified + ETA sent to customer.
 *
 * Restaurant categories deliberately have NO payment step: the payment model
 * for walk-in restaurant customers is undecided.
 *
 * Merchant side (sender == operations_contact_phone) commands:
 *   OUT <item>  -> is_available = false
 *   IN <item>   -> is_available = true
 *   CLOSED      -> accepting_orders = false (new orders politely rejected)
 *   OPEN        -> accepting_orders = true
 *   READY <short> -> order -> 'ready_for_customer'; customer told pickup vs
 *                    out for delivery based on orders.order_type.
 *
 * State keys live in conversations.state (r_ prefix keeps them distinct from
 * the b2b 'awaiting_confirmation' flow so the two can never collide). Pending
 * order data is snapshotted in conversations.pending_order_data.
 */

const { formatNaira } = require('../utils/money');
const { buildWelcome } = require('../utils/greeting');
const { parseOrderEdit } = require('../utils/orderEdits');
const dashboardService = require('./dashboardService');
const flowsEndpoint = require('./flowsEndpoint');
const db = require('../config/db');
const aiService = require('./aiService');
const whatsappService = require('./whatsappService');

// Prep-time constants (named, so the estimate is easy to tune later).
// Base preparation time for a single order.
const BASE_PREP_MINUTES = 20;
// Extra minutes added per order already ahead of this one in the prep queue.
const PER_ORDER_MINUTES = 10;

// Conversation states used by the restaurant flow.
const STATE_AWAITING_CONFIRM = 'r_awaiting_confirm';
const STATE_AWAITING_FULFILLMENT = 'r_awaiting_fulfillment';
const STATE_AWAITING_LOCATION = 'r_awaiting_location';
const STATE_AWAITING_LANDMARK = 'r_awaiting_landmark';
const STATE_RESOLVING_ITEMS = 'r_resolving_items';
const STATE_AWAITING_NAME = 'r_awaiting_name';

const MID_FLOW_STATES = [
  STATE_AWAITING_CONFIRM,
  STATE_AWAITING_FULFILLMENT,
  STATE_AWAITING_LOCATION,
  STATE_AWAITING_LANDMARK,
  STATE_RESOLVING_ITEMS,
  STATE_AWAITING_NAME
];

const FULFILLMENT_YES = ['yes', 'y', 'confirm', 'confirmed'];
const FULFILLMENT_NO = ['no', 'n', 'cancel'];

// Words a customer might use to drop an item they were asked to resolve, rather
// than choosing one of the suggested options.
const RESOLVE_SKIP_WORDS = [
  'none of', 'none', 'skip', 'not any', 'forget it', 'forget',
  'never mind', 'drop it', 'drop that', 'anything else', 'no thanks', 'not this'
];

/**
 * Build a canonical restaurant item row from a menu product + quantity, so the
 * same item shape is used everywhere (held, resolved, finalize) and can be
 * consolidated by product_id.
 */
function canonicalItemFromProduct(product, quantity, modifiers) {
  const itemTotal = parseFloat((Number(product.price) * quantity).toFixed(2));
  return {
    product_id: product.id,
    product_name: product.name,
    quantity,
    unit_price: Number(product.price),
    item_total: itemTotal,
    ...(Array.isArray(modifiers) && modifiers.length ? { modifiers: modifiers.slice(0, 6) } : {})
  };
}

/**
 * Merge ONE addition into an item list by product_id (same dish → add to its
 * quantity). This is the explicit MERGE behavior: resolved alternatives and
 * confirm-stage modifications join the existing pending items — a resolved
 * item is NEVER treated as a fresh order that replaces what was held.
 */
function consolidateItem(items, addition) {
  const out = items.map(i => ({ ...i }));
  const existing = out.find(i => i.product_id === addition.product_id);
  if (existing) {
    existing.quantity = existing.quantity + addition.quantity;
    existing.item_total = parseFloat((existing.unit_price * existing.quantity).toFixed(2));
    if (Array.isArray(addition.modifiers) && addition.modifiers.length) {
      existing.modifiers = [...new Set([...(existing.modifiers || []), ...addition.modifiers])];
    }
    return out;
  }
  out.push({ ...addition });
  return out;
}

function mergeTermsIntoItems(items, additions) {
  let merged = (items || []).map(i => ({ ...i }));
  for (const addition of additions || []) merged = consolidateItem(merged, addition);
  return merged;
}

function recomputeTotal(items) {
  return parseFloat((items || []).reduce((sum, i) => sum + Number(i.item_total || 0), 0).toFixed(2));
}

/**
 * Return the net-added rows between `before` and `after` (for progress copy):
 * newly added items, or increased quantities for consolidated rows.
 */
function itemsDelta(before, after) {
  const out = [];
  for (const a of after || []) {
    const b = (before || []).find(x => x.product_id === a.product_id);
    if (!b) { out.push(a); continue; }
    if (b.quantity !== a.quantity && a.quantity > b.quantity) {
      out.push({ ...a, quantity: a.quantity - b.quantity });
    }
  }
  return out;
}

/**
 * Plan a set of normalized menu terms against this client's menu: matched terms
 * consolidate into held items; ambiguous / no_match terms become unresolved
 * entries queued for clarification (never silently guessed, never silently
 * dropped — see menu-parse three-outcome contract).
 *
 * @param {Array<Object>} heldItems - Already-held canonical items
 * @param {Array<Object>} terms - Normalized terms (aiService.parseRestaurantMenuOrder)
 * @param {Array<Object>} menu - Client menu rows
 * @returns {{ items: Array<Object>, unresolved: Array<Object> }}
 */
function planOrderItems(heldItems, terms, menu) {
  let items = (heldItems || []).map(i => ({ ...i }));
  const unresolved = [];
  for (const term of terms || []) {
    if (term.outcome === 'matched') {
      const product = term.product_id ? menu.find(m => m.id === term.product_id) : null;
      if (product) {
        items = consolidateItem(items, canonicalItemFromProduct(product, term.quantity, term.modifiers));
      } else {
        // Hallucinated/invalid id counts as no_match — surface it, don't drop.
        unresolved.push({ kind: 'no_match', term: term.term, quantity: term.quantity, suggested_category: term.suggested_category || null });
      }
    } else if (term.outcome === 'ambiguous') {
      unresolved.push({ kind: 'ambiguous', term: term.term, quantity: term.quantity, candidates: term.candidates || [], suggested_category: null });
    } else {
      unresolved.push({ kind: 'no_match', term: term.term, quantity: term.quantity, candidates: [], suggested_category: term.suggested_category || null });
    }
  }
  return { items, unresolved };
}

/**
 * The options a customer is shown for one unresolved item (the SPECIFIC
 * options they must answer against — matches are restricted to these):
 *   - ambiguous  -> the candidate menu items the term could mean (<= 3).
 *   - no_match   -> up to 3 available menu items, same category first (the
 *                   same-category alternatives fix for no-match items).
 * Returns [] when nothing sensible can be offered.
 */
async function unresolvedOptions(client, menu, unresolved) {
  if (unresolved.kind === 'ambiguous') {
    return (unresolved.candidates || [])
      .map(id => menu.find(m => m.id === id))
      .filter(Boolean)
      .slice(0, 3)
      .map(p => ({ id: p.id, name: p.name, price: p.price }));
  }
  let pool = menu.filter(p => p.is_available !== false);
  const category = unresolved.suggested_category;
  if (category) {
    const same = pool.filter(p => p.category && String(p.category).toLowerCase() === String(category).toLowerCase());
    if (same.length) pool = same;
  }
  return pool.slice(0, 3).map(p => ({ id: p.id, name: p.name, price: p.price }));
}

/**
 * Normalize free text for matching against resolution options (lowercase,
 * punctuation removed, conversational fluff dropped).
 */
function normalizeMatchText(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9+\s]/g, ' ')
    .replace(/\b(the|a|an|i'll have|i will have|i want|i want to|give me|can i have|can i|one of|one|that one|this one|the one|please|some|now|only|also|and|with|let's|lets|um)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolve a customer's reply strictly against the SPECIFIC options that were
 * shown for the current unresolved item (Bug 3: never guess among candidates).
 * Returns the matched option, the sentinel string 'ambiguous' when the reply
 * matches more than one shown option (re-ask, do not guess), or null.
 */
function matchResolutionReply(text, options) {
  const opts = options || [];
  const needle = normalizeMatchText(text);
  if (!needle) return null;
  let hit = null;
  for (const opt of opts) {
    const hay = normalizeMatchText(opt.name);
    const matches =
      (opt.id && needle === String(opt.id).toLowerCase()) ||
      hay === needle ||
      (needle.length >= 4 && hay.includes(needle)) ||
      (needle.split(' ').length >= 2 && needle.split(' ').every(w => hay.includes(w)));
    if (matches) {
      if (hit) return 'ambiguous';
      hit = opt;
    }
  }
  return hit;
}

/**
 * Classify a free-text reply at the confirm stage as yes / no / neither.
 * Handles typed prefixes ("yes please", "no thanks", "yes i confirm") without
 * treating product mentions ("yes i want chicken") as a plain confirmation —
 * those still fall through to modification handling.
 */
function classifyConfirmReply(text) {
  const t = String(text || '').toLowerCase().trim().replace(/[.!?]+$/, '');
  if (FULFILLMENT_YES.includes(t) || FULFILLMENT_NO.includes(t)) {
    return FULFILLMENT_YES.includes(t) ? 'yes' : 'no';
  }
  if (/^(yes|y|confirm|confirmed)\b([\s,]+(please|sure|ok|okay|let'?s go))*$/.test(t)) return 'yes';
  if (/^(no|n|cancel)\b([\s,]+(please|thanks|thank you|that'?s all))*$/.test(t) || /^cancel it$/.test(t)) return 'no';
  return null;
}

/**
 * Stale-state guard for rigid fallback messages. A handler re-sends a rigid
 * prompt ("reply with delivery or pickup", "send your address", ...) when the
 * message it received doesn't match what that step expects. But if the
 * conversation has ALREADY moved past that step (e.g. another webhook for the
 * same customer advanced the state while this one was in flight — or an earlier
 * pickup selection was acknowledged and the flow moved on), re-sending the
 * fallback is misleading: the customer already answered.
 *
 * Re-reads the conversation state right now. If it's still `expectedState` the
 * fallback is legitimate and this returns null. If it has moved on, this
 * re-dispatches the message through the state machine with the FRESH state and
 * returns that result — so the customer is never told to replug an answer the
 * flow already has.
 *
 * @param {Object} context - { from, client, messageType, text, buttonReply, location }
 * @param {string} expectedState - The state the stale handler assumed
 * @returns {Promise<Object|null>}
 */
async function reDispatchIfStateMoved(context, expectedState) {
  const fresh = await db.getConversationState(context.from);
  if (fresh && fresh.state && fresh.state !== expectedState) {
    console.log(`♻️ rest: state ${expectedState} → ${fresh.state} for ${context.from}; re-dispatching (stale fallback suppressed).`);
    return handleRestaurantMessage({ ...context, conversation: fresh });
  }
  return null;
}

/**
 * Normalize a phone number (digits only) for sender comparison.
 */
function cleanPhone(num) {
  return String(num || '').replace(/\D/g, '');
}

/**
 * True when `phone` is the client's operations_contact_phone — the ONLY sender
 * allowed to issue merchant commands (OUT/IN/CLOSED/OPEN/READY).
 */
function isRestaurantOpsSender(phone, client) {
  if (!client || !phone) return false;
  return cleanPhone(client.operations_contact_phone) === cleanPhone(phone);
}

/**
 * Which fulfillment options a client currently offers, derived from
 * offers_delivery / offers_pickup.
 * @returns {Array<'delivery'|'pickup'>}
 */
function chooseFulfillment(client) {
  const offers = [];
  if (client.offers_delivery !== false) offers.push('delivery');
  if (client.offers_pickup !== false) offers.push('pickup');
  return offers;
}

/**
 * Send the order summary with its buttons. When the restaurant offers BOTH
 * pickup and delivery, one message does confirm + choice (Confirm Pickup /
 * Confirm Delivery / Cancel). Add-ons inherit pickup/delivery from the order
 * they join, so they keep the plain Confirm/Cancel pair.
 */
async function sendOrderPrompt(client, pending, from, body) {
  const offers = chooseFulfillment(client);
  const merged = !(pending && pending.addon_to) && offers.includes('delivery') && offers.includes('pickup');
  return whatsappService.sendConfirmCancelPrompt(from, body, merged ? { offers_delivery: true, offers_pickup: true } : null);
}

/** Confirm tapped together with a pickup/delivery choice (3-button prompt or typed). */
async function confirmWithChoice({ from, client, pending, choice }) {
  if (pending.addon_to || !chooseFulfillment(client).includes(choice)) {
    return advanceAfterConfirm(from, client, pending);
  }
  console.log(`✅🛵 ${from} confirmed and chose ${choice.toUpperCase()} in one step.`);
  pending.fulfillment = choice;
  return proceedAfterFulfillmentChoice({ from, client, pending });
}

/**
 * React to the customer's own message instead of sending a text reply.
 * Reactions are free and do not count toward Meta's 1,000 free messages.
 * Returns true when the reaction was sent.
 */
async function reactTo(from, messageId, emoji) {
  if (!messageId) return false;
  try {
    const r = await whatsappService.sendReaction(from, messageId, emoji);
    return !!(r && r.success === true);
  } catch (e) {
    return false;
  }
}

const THANKS_RE = /^\s*(ok(ay)?[\s,]+)?(thanks?|thank\s*you|thank\s*u|thanks?\s*a\s*lot|thank\s*you\s*(so|very)\s*much|many\s*thanks|thx|tnx|tank\s*you|noted|great[\s,]+thanks?|god\s*bless)(\s+(a\s*lot|so\s*much|very\s*much))?\s*[.!]*\s*(🙏|👍|❤️?|😊|🙌)*\s*$|^\s*(🙏|👍|❤️?|🙌)+\s*$/i;
const REORDER_RE = /^\s*(re-?order|order\s+again|same\s+again|same\s+as\s+(last\s+time|before)|(the\s+)?usual|repeat\s+(my\s+)?(last\s+)?order)\s*[.!]*\s*$/i;

// ---- Free-form kitchen tickets (window-aware) ------------------------------
// A staff phone that messaged us in the last ~22h has an open 24h window, so a
// normal interactive ticket (with a Mark ready button) is sent instead of a
// paid template. Needs migration 0008; without it everything falls back to the
// template exactly as before.
const TICKET_WINDOW_MS = (Number(process.env.TICKET_WINDOW_HOURS) || 22) * 60 * 60 * 1000;
const FREEFORM_TICKETS = String(process.env.TICKET_FREEFORM || 'true').toLowerCase() !== 'false';

async function recordStaffInbound(phone) {
  try {
    await db.obUpsert('contact_windows', { phone: cleanPhone(phone), last_inbound_at: new Date().toISOString() }, 'phone');
  } catch (e) {
    console.warn(`⚠️ contact_windows write failed (migration 0008 not run?): ${e.message}`);
  }
}

async function isTicketWindowOpen(phone) {
  if (!FREEFORM_TICKETS) return false;
  try {
    const row = await db.obFind('contact_windows', 'phone', cleanPhone(phone));
    if (!row || !row.last_inbound_at) return false;
    return Date.now() - new Date(row.last_inbound_at).getTime() < TICKET_WINDOW_MS;
  } catch (e) {
    return false;
  }
}

/**
 * Compute the queue-aware prep estimate for a restaurant order:
 * base prep time + 10 minutes per order already ahead in the queue. Rounded
 * to the nearest 5 minutes and presented as a range.
 *
 * @param {number} queueAhead - Number of other orders currently in a non-final
 *   state (awaiting preparation) before this one.
 * @returns {{ min: number, max: number, string: string }}
 */
function computeEtaRange(queueAhead) {
  // Cap so one stuck/forgotten order can never produce an absurd promise.
  const MAX_ETA_MINUTES = Number(process.env.MAX_ETA_MINUTES) || 90;
  const eta = Math.min(MAX_ETA_MINUTES, BASE_PREP_MINUTES + (Number(queueAhead) || 0) * PER_ORDER_MINUTES);
  const min = Math.max(5, Math.round(eta / 5) * 5);
  const max = min + 5;
  return { min, max, string: `${min}-${max}` };
}

/**
 * Send a polite "we're closed for orders" message (accepting_orders = false).
 */
async function sendNotAccepting(from) {
  return whatsappService.sendTextMessage(from, whatsappService.buildNotAcceptingOrdersMessage());
}

// ---------------------------------------------------------------------------
// Merchant commands (operations_contact_phone only)
// ---------------------------------------------------------------------------

const OWNER_HELP_TEXT =
  `🛠 *Text commands*\n\n` +
  `• *READY* <order-id> — mark an order ready\n` +
  `• *OUT* <item> — take an item off the menu\n` +
  `• *IN* <item> — put it back\n` +
  `• *PRICE* <item> <amount> — change a price\n` +
  `• *INFO* <text> — set what the bot tells customers\n` +
  `• *ORDERS* — today's orders\n` +
  `• *CLOSED* / *OPEN* — pause or resume orders\n` +
  `• *DASHBOARD* — open your dashboard\n\n` +
  `Tip: type *hi* any time for the tap menu.`;

/** Button / list-row ids from the owner menus -> the equivalent typed command. */
const OWNER_MENU_COMMANDS = {
  owner_dashboard: 'DASHBOARD',
  owner_orders: 'ORDERS',
  owner_open: 'OPEN',
  owner_closed: 'CLOSED',
  owner_help: 'HELP',
  owner_more: 'MORE',
  owner_ready_pick: 'READYLIST'
};

function ownerReplyToCommand(buttonReply) {
  if (!buttonReply || !buttonReply.id) return null;
  const id = String(buttonReply.id);
  if (OWNER_MENU_COMMANDS[id]) return OWNER_MENU_COMMANDS[id];
  // "ready:<short>" (owner list row) and "READY:<short>" (kitchen ticket button)
  const m = id.match(/^ready:([A-Za-z0-9-]{4,40})$/i);
  return m ? `READY ${m[1]}` : null;
}

function dashboardConfigured() {
  return !!(process.env.FLOWS_DASHBOARD_FLOW_ID && process.env.FLOWS_TOKEN_SECRET && process.env.FLOWS_PRIVATE_KEY);
}

/** The "hi" menu for the owner: a status line and up to three tap buttons. */
async function sendOwnerMenu(from, client) {
  let status = '';
  try {
    const { total, counts } = await dashboardService.getTodaySummary(client.id);
    status = `\n${total} order${total === 1 ? '' : 's'} today` +
      (total ? `\n🆕 New ${counts.new} · 🍳 Preparing ${counts.preparing} · ✅ Ready ${counts.ready}` : '');
  } catch (e) { /* menu still works without the numbers */ }
  const closed = client.accepting_orders === false;
  const body = `🍽 *${client.business_name || 'Your restaurant'}*\n${closed ? '🔴 Closed — not taking orders' : '🟢 Open — taking orders'}${status}`;
  const result = await whatsappService.sendInteractiveButtons(from, body, [
    { id: 'owner_orders', title: "Today's orders" },
    { id: 'owner_ready_pick', title: 'Mark order ready' },
    closed ? { id: 'owner_open', title: 'Open restaurant' } : { id: 'owner_closed', title: 'Close restaurant' }
  ]);
  if (!result || result.success === false) {
    await whatsappService.sendTextMessage(from, OWNER_HELP_TEXT);
    return;
  }
  // WhatsApp allows only 3 reply buttons per message, so the rest follow in a second message.
  await whatsappService.sendInteractiveButtons(from, `⚙️ *More*`, [
    { id: 'owner_dashboard', title: 'Open dashboard' },
    { id: 'owner_help', title: 'Text commands' }
  ]);
}

/** "More options" list. */
async function sendOwnerMoreMenu(from, client) {
  const rows = [];
  if (dashboardConfigured()) rows.push({ id: 'owner_dashboard', title: 'Open dashboard', description: 'Orders, menu and settings' });
  rows.push(
    { id: 'owner_ready_pick', title: 'Mark an order ready', description: 'Pick from your open orders' },
    { id: 'owner_help', title: 'Text commands', description: 'READY, OUT, IN, PRICE, INFO' }
  );
  const result = await whatsappService.sendInteractiveList(from, 'What would you like to do?', 'Choose', rows, 'More options');
  if (!result || result.success === false) await whatsappService.sendTextMessage(from, OWNER_HELP_TEXT);
}

const READY_BUTTON_ORDERS_MAX = 5;   // up to this many open orders get their own one-tap button
const READY_LIST_ROWS_MAX = 10;      // WhatsApp lists hold at most 10 rows

/**
 * Open orders the owner can mark ready, oldest first.
 *   1-5 open orders: one message per order (items shown) with a one-tap "Mark ready" button.
 *   more than 5:     one list (WhatsApp's limit is 10 rows) — the oldest 10; tap again for the rest.
 * WhatsApp has no check boxes outside Flows, so this is the closest one-tap option.
 */
async function sendReadyPicker(from, client) {
  const { orders } = await dashboardService.getTodaySummary(client.id);
  const open = dashboardService.activeOrders(orders).filter(o => o.group !== 'ready');
  if (open.length === 0) {
    await whatsappService.sendTextMessage(from, `✅ Nothing waiting — no open orders to mark ready.`);
    return;
  }

  if (open.length <= READY_BUTTON_ORDERS_MAX) {
    await whatsappService.sendTextMessage(from, `👇 Tap *Mark ready* on an order when it's done:`);
    for (const o of open) {
      const items = dashboardService.aggregateItems(await db.getOrderItems(o.id, client.id)).map(i => `${i.quantity}x ${i.product_name}`).join(', ');
      const id = dashboardService.shortId(o);
      const body = `${o.group === 'preparing' ? '🍳' : '🆕'} *#${id}* · ${o.order_type === 'delivery' ? 'Delivery' : 'Pickup'}\n` +
        `${o.customer_name ? o.customer_name + ' — ' : ''}${items || 'items not available'}\n` +
        `${formatNaira(o.total_amount)}`;
      await whatsappService.sendInteractiveButtons(from, body, [{ id: `ready:${id}`, title: '✅ Mark ready' }]);
    }
    return;
  }

  const rows = [];
  for (const o of open.slice(0, READY_LIST_ROWS_MAX)) {
    const items = await db.getOrderItems(o.id, client.id);
    const count = items.reduce((n, i) => n + Number(i.quantity || 0), 0);
    rows.push({
      id: `ready:${dashboardService.shortId(o)}`,
      title: `#${dashboardService.shortId(o)}`,
      description: `${o.customer_name ? o.customer_name + ' · ' : ''}${o.order_type === 'delivery' ? 'Delivery' : 'Pickup'} · ${count} item${count === 1 ? '' : 's'} · ${formatNaira(o.total_amount)}`
    });
  }
  const more = open.length > READY_LIST_ROWS_MAX ? ` Showing the oldest ${READY_LIST_ROWS_MAX} of ${open.length} — tap again for the rest.` : '';
  const result = await whatsappService.sendInteractiveList(
    from, `Tap an order to mark it *ready* and notify the customer.${more}`, 'Open orders', rows, 'Open orders'
  );
  if (!result || result.success === false) await whatsappService.sendTextMessage(from, await dashboardService.buildOrdersText(client.id));
}

/** Send the owner a link button to the web dashboard (signed link, valid 30 min). */
async function openOwnerDashboard(from, client) {
  const base = String(process.env.APP_BASE_URL || '').replace(/\/$/, '');
  if (!base || !process.env.FLOWS_TOKEN_SECRET) {
    const reply = `📊 The dashboard isn't set up yet. For now use *Today's orders* and *Mark order ready* from the menu (type *hi*).`;
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, action: 'dashboard_unavailable', order: null, reply };
  }
  const token = await flowsEndpoint.signFlowToken({ clientId: client.id, phone: from }, 30 * 60 * 1000);
  const url = `${base}/d/${token}`;
  const sent = await whatsappService.sendCtaUrl(from, `📊 *${client.business_name || 'Your restaurant'}* dashboard\nTap to open (this link works for 30 minutes).`, 'Open dashboard', url);
  if (!sent || sent.success === false) await whatsappService.sendTextMessage(from, `📊 Your dashboard (works for 30 minutes):\n${url}`);
  return { handled: true, action: 'dashboard', order: null, reply: null };
}

/**
 * Mark an order ready and tell the customer. Used by the READY text command AND
 * the "Mark ready" buttons (kitchen ticket + owner list). Safe to tap twice.
 */
async function markOrderReady({ from, client, ref: rawRef, quiet = false }) {
  const clientId = client.id;
  const ref = String(rawRef).toUpperCase().replace(/\s+/g, '');
  const order = await db.getOrderByShortReference(ref, clientId, ['approved', 'in_progress']);
  if (!order) {
    // Say why: already ready / cancelled / unknown — not a bare "not found".
    const any = await db.getOrderByShortReference(ref, clientId, ['ready_for_customer', 'cancelled', 'rejected', 'completed']);
    let reply;
    if (any && any.status === 'ready_for_customer') reply = `✅ Order #${ref} is already marked ready.`;
    else if (any && (any.status === 'cancelled' || any.status === 'rejected')) reply = `❌ Order #${ref} was cancelled — nothing to prepare.`;
    else reply = `❌ No order #${ref} found that is ready to release.`;
    if (!quiet) await whatsappService.sendTextMessage(from, reply);
    return { handled: true, action: 'ready_not_found', order: null, reply };
  }
  await db.updateOrderStatus(order.id, 'ready_for_customer', clientId);
  const shortId = String(order.id).slice(0, 8).toUpperCase();
  if (order.customer_phone) {
    await whatsappService.sendTextMessage(
      order.customer_phone,
      whatsappService.buildRestaurantReadyMessage({ orderId: order.id, orderType: order.order_type })
    );
  }
  const reply = `✅ Order #${shortId} marked ready — customer notified.`;
  if (!quiet) await whatsappService.sendTextMessage(from, reply);
  return { handled: true, action: 'ready', order, reply };
}

/** Restaurant-side cancel of an open order (web dashboard). Tells the customer. */
async function cancelOrderByRestaurant({ client, ref: rawRef }) {
  const ref = String(rawRef).toUpperCase().replace(/\s+/g, '');
  const order = await db.getOrderByShortReference(ref, client.id, ['approved', 'in_progress']);
  if (!order) return { ok: false, reason: 'not_found' };
  await db.updateOrderStatus(order.id, 'cancelled', client.id);
  if (order.customer_phone) {
    await whatsappService.sendTextMessage(order.customer_phone,
      `Sorry — ${client.business_name || 'the restaurant'} can't prepare your order #${ref}. Please contact them or place a new order. 🙏`);
  }
  return { ok: true, order };
}

/** The restaurant's ops contact OR kitchen contact — both receive tickets and may tap "Mark ready". */
function isRestaurantStaffSender(phone, client) {
  if (!client || !phone) return false;
  const p = cleanPhone(phone);
  return p === cleanPhone(client.operations_contact_phone)
    || (!!client.kitchen_contact_phone && p === cleanPhone(client.kitchen_contact_phone));
}

/**
 * Handle OUT/IN/CLOSED/OPEN/READY merchant commands. Only fires when the
 * sender is the client's operations_contact_phone. Any other text from an ops
 * contact: unless it is a recognized command it is NOT treated as a customer
 * order — the ops contact gets a short command reminder instead.
 *
 * @param {{ from: string, client: Object, text: string }} params
 * @returns {Promise<{ handled: boolean, action?: string, order?: Object|null, reply?: string }>}
 */
async function processMerchantCommand({ from, client, text }) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return { handled: false };

  const clientId = client.id;

  // READY <short> — same shape as the seller READY command, but sender is the
  // restaurant's operations contact (not the business line).
  const readyMatch = trimmed.match(/^READY\s+([A-Za-z0-9-]{4,40})$/i);
  if (readyMatch) return markOrderReady({ from, client, ref: readyMatch[1] });

  // OUT <item> / IN <item> — toggle menu availability by fuzzy name match.
  const availabilityMatch = trimmed.match(/^(OUT|IN)\s+(.+)$/i);
  if (availabilityMatch) {
    const action = availabilityMatch[1].toLowerCase(); // 'out' | 'in'
    const itemName = availabilityMatch[2].trim();
    const product = itemName ? await db.getProductByName(itemName, clientId) : null;
    if (!product) {
      const reply = `❌ Couldn't find "${itemName}" in your menu.`;
      await whatsappService.sendTextMessage(from, reply);
      return { handled: true, action: `${action}_not_found`, order: null, reply };
    }
    const isAvailable = action === 'in';
    await db.setProductAvailability(product.id, isAvailable, clientId);
    const reply = isAvailable
      ? `✅ "${product.name}" is back ON the menu.`
      : `✅ "${product.name}" is now OFF the menu (unavailable).`;
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, action: action, order: null, reply };
  }

  // PRICE <item> <amount> — change a menu price without touching the database.
  const priceMatch = trimmed.match(/^PRICE\s+(.+?)\s+₦?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*$/i);
  if (priceMatch) {
    const itemName = priceMatch[1].trim();
    const newPrice = Number(priceMatch[2].replace(/,/g, ''));
    const product = await db.getProductByName(itemName, clientId);
    let reply;
    if (!product) {
      reply = `❌ Couldn't find "${itemName}" in your menu.`;
    } else if (!(newPrice > 0) || newPrice > 10000000) {
      reply = `❌ "${priceMatch[2]}" isn't a valid price.`;
    } else {
      const updated = await db.setProductPrice(product.id, newPrice, clientId);
      reply = updated
        ? `✅ "${product.name}" is now ${formatNaira(newPrice)}.`
        : `❌ Couldn't update "${product.name}". Please try again.`;
    }
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, action: 'price', order: null, reply };
  }

  // INFO <text> — owner-written facts (hours, delivery areas/fees, payment)
  // the bot may quote. "INFO" alone shows what is saved.
  const infoMatch = trimmed.match(/^INFO(?:\s+([\s\S]+))?$/i);
  if (infoMatch) {
    const body = infoMatch[1] ? infoMatch[1].trim() : '';
    let reply;
    if (!body) {
      reply = client.info_text
        ? `ℹ️ Saved info:\n${client.info_text}\n\nTo change it: INFO <new text>  ·  To clear it: INFO CLEAR`
        : `ℹ️ No info saved yet. Send: INFO <opening hours, delivery areas & fees, how customers pay, address>`;
    } else if (/^clear$/i.test(body)) {
      await db.setClientInfoText(clientId, null);
      reply = `✅ Info cleared.`;
    } else if (body.length > 600) {
      reply = `❌ That's ${body.length} characters — please keep it under 600.`;
    } else {
      const saved = await db.setClientInfoText(clientId, body);
      reply = saved
        ? `✅ Saved. The bot will use this when customers ask about hours, delivery or payment.`
        : `❌ Couldn't save that. Please try again.`;
    }
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, action: 'info', order: null, reply };
  }

  // CLOSED / OPEN — toggle accepting_orders. Note this must run BEFORE the
  // accepting_orders gate so an ops contact can reopen a closed restaurant.
  const openClose = trimmed.match(/^(CLOSED|OPEN)$/i);
  if (openClose) {
    const accepting = openClose[1].toUpperCase() === 'OPEN';
    await db.setClientAcceptingOrders(clientId, accepting);
    const reply = accepting
      ? `✅ Restaurant is now OPEN — accepting new orders.`
      : `✅ Restaurant is now CLOSED — new orders will be politely declined.`;
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, action: accepting ? 'open' : 'closed', order: null, reply };
  }

  // DASHBOARD — open the Flow dashboard.
  if (/^DASHBOARD$/i.test(trimmed)) return openOwnerDashboard(from, client);

  // ORDERS — today's orders, as text.
  if (/^ORDERS$/i.test(trimmed)) {
    const reply = await dashboardService.buildOrdersText(clientId);
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, action: 'orders', order: null, reply };
  }

  // HELP — the command list. MENU / HI / HELLO / HEY — the tap menu.
  if (/^MORE$/i.test(trimmed)) {
    await sendOwnerMoreMenu(from, client);
    return { handled: true, action: 'more', order: null, reply: null };
  }
  if (/^READYLIST$/i.test(trimmed)) {
    await sendReadyPicker(from, client);
    return { handled: true, action: 'ready_picker', order: null, reply: null };
  }
  if (/^HELP$/i.test(trimmed)) {
    await whatsappService.sendTextMessage(from, OWNER_HELP_TEXT);
    return { handled: true, action: 'help', order: null, reply: OWNER_HELP_TEXT };
  }
  if (/^(MENU|HI|HELLO|HEY|\?)$/i.test(trimmed)) {
    await sendOwnerMenu(from, client);
    return { handled: true, action: 'menu', order: null, reply: null };
  }

  return { handled: false };
}

// ---------------------------------------------------------------------------
// Order creation + notifications
// ---------------------------------------------------------------------------

/**
 * Get the kitchen ticket to a human by every route we have, in order:
 *   1. free-form text to operations_contact_phone (works inside the 24h window)
 *   2. approved template (env KITCHEN_TICKET_TEMPLATE) — works outside 24h
 *   3. the same two tries against kitchen_contact_phone, if different
 * Template body must have 4 variables: {{1}} short id, {{2}} items,
 * {{3}} total, {{4}} "PICKUP"/"DELIVERY" + ETA.
 * Returns { ok, via } and never throws.
 */
async function notifyKitchen(client, pending, order, etaRange) {
  const targets = [];
  const ops = client.operations_contact_phone || pending.ops_contact_phone || null;
  if (ops) targets.push(ops);
  if (client.kitchen_contact_phone && client.kitchen_contact_phone !== ops) targets.push(client.kitchen_contact_phone);
  if (targets.length === 0) return { ok: false, via: 'no_kitchen_number' };

  const ticketText = whatsappService.buildRestaurantTicketMessage({
    order, items: pending.items, total_amount: order.total_amount, etaRange: etaRange.string,
    customerName: pending.customer_name || null,
    addonTo: pending.addon_to || null
  });
  const shortId = String(order.id).slice(0, 8).toUpperCase();
  const itemsLine = (pending.items || [])
    .map(i => `${i.quantity}x ${i.product_name || i.item_name}`).join(', ');
  const typeLine = (pending.addon_to ? `ADD-ON to #${pending.addon_to} · ` : '')
    + (pending.customer_name ? `Customer ${pending.customer_name} · ` : '')
    + `${order.order_type === 'pickup' ? 'PICKUP' : 'DELIVERY'} · ETA ${etaRange.string} min`
    + (order.order_type === 'delivery' && order.delivery_location ? ` · ${order.delivery_location}` : '');

  const templateName = process.env.KITCHEN_TICKET_TEMPLATE;
  const templateLang = process.env.KITCHEN_TICKET_TEMPLATE_LANG || 'en';

  // v2 ticket (7 variables + a "Mark ready" quick-reply button). Used first when
  // KITCHEN_TICKET_TEMPLATE_V2 is set; any failure falls through to the old template.
  const v2Name = process.env.KITCHEN_TICKET_TEMPLATE_V2;
  const v2Params = [
    shortId,
    pending.customer_name || 'Not given',
    order.order_type === 'pickup'
      ? 'Pickup'
      : `Delivery${order.delivery_location ? ` — ${order.delivery_location}` : ''}`,
    itemsLine,
    formatNaira(order.total_amount),
    `${etaRange.string} min`,
    pending.addon_to ? `Add-on to #${pending.addon_to}` : 'None'
  ];
  if (pending.addon_merge) {
    // An add-on merged into an order the kitchen already has: show only what is new.
    v2Params[0] = `${shortId} (ADD-ON)`;
    v2Params[4] = `+${formatNaira(pending.addon_merge.addonAmount)} (order now ${formatNaira(pending.addon_merge.newTotal)})`;
    v2Params[5] = 'With the original order';
    v2Params[6] = 'Added to this order';
  }

  for (const phone of targets) {
    try {
      // Staff phone messaged us in the last ~22h -> its 24h window is open, so send the
      // ticket as a normal interactive message with a Mark ready button (free, no template
      // charge). If Meta later reports 131047 for it, retryTicketAsTemplate re-sends it.
      if (await isTicketWindowOpen(phone)) {
        const ff = await whatsappService.sendInteractiveButtons(
          phone, ticketText.slice(0, 1000), [{ id: `READY:${shortId}`, title: 'Mark ready' }]
        );
        if (ff && ff.success === true) {
          const wamid = ff.data && ff.data.messages && ff.data.messages[0] && ff.data.messages[0].id;
          if (wamid) {
            try {
              await db.obInsert('ticket_sends', {
                message_id: wamid, phone: cleanPhone(phone), short_id: shortId, client_id: client.id,
                v2_params: v2Params,
                old_params: [shortId, itemsLine, `${formatNaira(order.total_amount)}`, typeLine]
              });
            } catch (e) { console.warn(`⚠️ ticket_sends write failed (migration 0008 not run?): ${e.message}`); }
          }
          return { ok: true, via: `freeform:${phone}` };
        }
        console.warn(`⚠️ free-form ticket to ${phone} failed — falling back to the template.`);
      }

      // Template FIRST when configured. A free-form text to someone outside
      // the 24h window is ACCEPTED by the API and only fails later (status
      // webhook, error 131047) — we can't see that here, so text can't be
      // trusted as the primary route. Templates always deliver.
      if (v2Name) {
        const v2 = await whatsappService.sendTemplateMessage(
          phone, v2Name, process.env.KITCHEN_TICKET_TEMPLATE_V2_LANG || 'en', v2Params, [`READY:${shortId}`]
        );
        if (v2 && v2.success === true) return { ok: true, via: `template_v2:${phone}` };
        console.warn(`⚠️ v2 ticket template failed for ${phone} — falling back to the old template.`);
      }
      if (templateName) {
        const tResult = await whatsappService.sendTemplateMessage(
          phone, templateName, templateLang,
          [shortId, itemsLine, `${formatNaira(order.total_amount)}`, typeLine]
        );
        if (tResult && tResult.success === true) return { ok: true, via: `template:${phone}` };
      }
      const textResult = await whatsappService.sendTextMessage(phone, ticketText);
      if (textResult && textResult.success === true) {
        return { ok: true, via: templateName ? `text:${phone}` : `text-unverified:${phone}` };
      }
    } catch (error) {
      console.error(`❌ notifyKitchen exception for ${phone}: ${error.message}`);
    }
  }
  return { ok: false, via: 'all_routes_failed' };
}

/**
 * A free-form ticket was accepted but Meta later reported 131047 (24h window had
 * closed). Re-send the same ticket as a template, once. Returns { retried, ok }.
 */
async function retryTicketAsTemplate({ messageId }) {
  let row = null;
  try { row = await db.obFind('ticket_sends', 'message_id', messageId); } catch (e) { return { retried: false }; }
  if (!row || row.retried_at) return { retried: false };
  try { await db.obUpdate('ticket_sends', 'message_id', messageId, { retried_at: new Date().toISOString() }); } catch (e) { /* keep going */ }
  const v2Name = process.env.KITCHEN_TICKET_TEMPLATE_V2;
  const oldName = process.env.KITCHEN_TICKET_TEMPLATE;
  let r = null;
  if (v2Name && row.v2_params) {
    r = await whatsappService.sendTemplateMessage(row.phone, v2Name, process.env.KITCHEN_TICKET_TEMPLATE_V2_LANG || 'en', row.v2_params, [`READY:${row.short_id}`]);
  }
  if ((!r || r.success !== true) && oldName && row.old_params) {
    r = await whatsappService.sendTemplateMessage(row.phone, oldName, process.env.KITCHEN_TICKET_TEMPLATE_LANG || 'en', row.old_params);
  }
  const ok = !!(r && r.success === true);
  console.log(`🔁 Ticket ${row.short_id} re-sent as a template to ${row.phone} after 131047: ${ok ? 'ok' : 'FAILED'}`);
  return { retried: true, ok };
}

/**
 * Tell the platform operator (ALERT_PHONE) that a kitchen could not be
 * reached, so a human can phone the restaurant. Best-effort; always logged.
 */
/**
 * A message WhatsApp accepted but later FAILED to deliver (status webhook). When
 * the recipient is the restaurant's own phone (a new-order ticket, a ready
 * confirmation), the operator (ALERT_PHONE) is told — otherwise a failed ticket
 * is only visible in the logs. Failures to customers are logged, not alerted.
 */
async function alertDeliveryFailure({ client, recipient, errors }) {
  const err = (Array.isArray(errors) && errors[0]) || {};
  const detail = `${err.code || '?'} ${err.title || err.message || ''}`.trim();
  if (!isRestaurantStaffSender(recipient, client)) {
    console.warn(`⚠️ Delivery failed to a customer (${recipient}): ${detail}`);
    return { alerted: false, reason: 'customer' };
  }
  const msg = `🚨 DELIVERY FAILED — ${client.business_name || client.id}\n` +
    `A message to the restaurant phone ${recipient} did not arrive (${detail}).\n` +
    `A new-order ticket may not have reached the kitchen — please check with the restaurant now.`;
  console.error(`🚨 ${msg.replace(/\n/g, ' | ')}`);
  const alertPhone = process.env.ALERT_PHONE;
  if (!alertPhone || cleanPhone(alertPhone) === cleanPhone(recipient)) return { alerted: false, reason: 'no_alert_phone' };
  try {
    const templateName = process.env.KITCHEN_TICKET_TEMPLATE;
    let sent = false;
    const direct = await whatsappService.sendTextMessage(alertPhone, msg);
    sent = !!(direct && direct.success === true);
    if (!sent && templateName) {
      const t = await whatsappService.sendTemplateMessage(alertPhone, templateName,
        process.env.KITCHEN_TICKET_TEMPLATE_LANG || 'en',
        ['DELIVERY-FAILED', `${client.business_name || ''}: message to ${recipient} failed`, '-', detail]);
      sent = !!(t && t.success === true);
    }
    return { alerted: sent, reason: sent ? 'sent' : 'send_failed' };
  } catch (error) {
    console.error(`❌ alertDeliveryFailure failed: ${error.message}`);
    return { alerted: false, reason: 'exception' };
  }
}

async function alertOperator(client, order, customerPhone, pending, reason) {
  const shortId = String(order.id).slice(0, 8).toUpperCase();
  const msg = `🚨 KITCHEN NOT REACHED — ${client.business_name || client.id}\n` +
    `Order #${shortId} · ${(pending.items || []).map(i => `${i.quantity}x ${i.product_name || i.item_name}`).join(', ')}\n` +
    `Total ${formatNaira(order.total_amount)} · ${order.order_type}\n` +
    `Customer: ${customerPhone}\nReason: ${reason}\nPlease contact the restaurant now.`;
  console.error(`🚨 ${msg.replace(/\n/g, ' | ')}`);
  const alertPhone = process.env.ALERT_PHONE;
  if (!alertPhone) return;
  try {
    const templateName = process.env.KITCHEN_TICKET_TEMPLATE;
    let sent = false;
    if (templateName) {
      const t = await whatsappService.sendTemplateMessage(alertPhone, templateName,
        process.env.KITCHEN_TICKET_TEMPLATE_LANG || 'en',
        [shortId, `KITCHEN NOT REACHED: ${client.business_name || ''} / customer ${customerPhone}`, `${formatNaira(order.total_amount)}`, reason]);
      sent = !!(t && t.success === true);
    }
    if (!sent) await whatsappService.sendTextMessage(alertPhone, msg);
  } catch (error) {
    console.error(`❌ alertOperator failed: ${error.message}`);
  }
}

/**
 * Finalize a confirmed restaurant order: create the order row + items, notify
 * the kitchen (operations_contact_phone), and tell the customer the ETA.
 *
 * NO PAYMENT STEP HERE — the restaurant payment model (pay-upfront via
 * Monnify like B2B vs pay-on-delivery handled by the restaurant vs hybrid) has
 * not been decided yet. Do not add one without revisiting the spec below.
 *
 * @param {string} customerPhone
 * @param {Object} client - Restaurant client row
 * @param {Object} pending - Conversation pending_order_data
 * @returns {Promise<{ status: string, order: Object, etaRange: { min: number, max: number, string: string } }>}
 */
/**
 * An add-on to an order the kitchen is still working on is MERGED into that
 * order: the items are added to it and its total goes up, so there is one order
 * and one "ready". The kitchen gets a ticket showing only what was added.
 * Returns null (caller creates a normal new order) if the original is gone/ready.
 */
async function mergeAddonIntoOrder(customerPhone, client, clientId, pending) {
  const original = await db.getOrderByShortReference(pending.addon_to, clientId, ['approved', 'in_progress']);
  if (!original || String(original.customer_phone) !== String(customerPhone)) return null;

  await db.createOrderItems(pending.items.map(item => ({
    order_id: original.id,
    product_id: item.product_id,
    quantity: item.quantity,
    unit_price: item.unit_price
  })));
  const addonAmount = Number(pending.total_amount) || 0;
  const newTotal = parseFloat((Number(original.total_amount) + addonAmount).toFixed(2));
  await db.updateOrderTotal(original.id, newTotal, clientId);
  const merged = { ...original, total_amount: newTotal };
  const shortId = String(original.id).slice(0, 8).toUpperCase();
  console.log(`➕ Add-on merged into order ${original.id}: +${addonAmount} → ${newTotal}`);

  const ticketPending = {
    ...pending,
    customer_name: pending.customer_name || original.customer_name || null,
    addon_merge: { addonAmount, newTotal }
  };
  const kitchen = await notifyKitchen(client, ticketPending, merged, computeEtaRange(0));
  console.log(`👨🍳 Kitchen notification for add-on to ${original.id}: ${kitchen.ok ? `sent via ${kitchen.via}` : `FAILED (${kitchen.via})`}`);
  if (!kitchen.ok) await alertOperator(client, merged, customerPhone, ticketPending, kitchen.via);

  const added = pending.items.map(i => `${i.quantity}x ${i.product_name}`).join(', ');
  const body = kitchen.ok
    ? `✅ Added to your order #${shortId}: ${added}\n💰 New total: ${formatNaira(newTotal)}\n🏃 It'll be ready together with the rest of your order.`
    : `✅ Added to your order #${shortId}: ${added}\n💰 New total: ${formatNaira(newTotal)}\nWe're confirming the change with the kitchen right now and will message you shortly. 🙏`;
  await whatsappService.sendTextMessage(customerPhone, body);
  await db.clearConversationState(customerPhone);
  return { status: 'addon_merged', order: merged };
}

async function finalizeRestaurantOrder(customerPhone, client, pending) {
  const clientId = pending.client_id || client.id;
  const fulfillment = pending.fulfillment || 'pickup';
  console.log(`🍳 finalize started (${clientId}, ${customerPhone}): ${fulfillment} · ${(pending.items || []).length} item(s)`);

  // TODO: payment model for restaurant orders not yet decided — see restaurant-flow-walkthrough.md
  // When a payment step is added it belongs here, between creating the order
  // and notifying the kitchen: the customer would pay (upfront) and the
  // kitchen/ETA messages below would only fire on a successful payment. For
  // now, fulfillment + location complete -> straight to kitchen + ETA.

  try {
    // Add-on to an order the kitchen already has: merge it (see mergeAddonIntoOrder).
    if (pending.addon_to) {
      const merged = await mergeAddonIntoOrder(customerPhone, client, clientId, pending);
      if (merged) return merged;
      pending.addon_to = null; // original already ready/cancelled: this is a normal new order
    }

    // Guarantee the per-client audit placeholder supplier exists (idempotent).
    // Without this, a live client that never went through B2B onboarding has no
    // placeholder supplier row, and createOrder fails with a supplier_id FK
    // violation — which would previously have stranded the conversation at the
    // delivery/pickup step BEFORE this hardening.
    const placeholder = await db.createPlaceholderSupplier(clientId);

    const order = await db.createOrder({
      client_id: clientId,
      supplier_id: placeholder ? placeholder.id : null,
      status: 'approved',
      status_reason: 'Restaurant order confirmed via WhatsApp flow.',
      total_amount: pending.total_amount,
      business_name: pending.business_name || client.business_name || null,
      delivery_location: pending.delivery_location || null,
      customer_phone: customerPhone,
      order_type: fulfillment,
      customer_name: pending.customer_name || null
    });

    // Remember the name for next time (best-effort; never blocks the order).
    if (pending.customer_name && !pending.name_from_profile) {
      try { await db.saveCustomerName(clientId, customerPhone, pending.customer_name); }
      catch (nameErr) { console.error(`⚠️ saveCustomerName failed: ${nameErr.message}`); }
    }

    await db.createOrderItems(pending.items.map(item => ({
      order_id: order.id,
      product_id: item.product_id,
      quantity: item.quantity,
      unit_price: item.unit_price
    })));

    const queueAhead = await db.countQueueAhead(clientId, order.id);
    const etaRange = computeEtaRange(queueAhead);
    console.log(`🍽️ Order ${order.id} created (${order.order_type}) · queueAhead=${queueAhead} · ETA ${etaRange.string} min`);

    // Kitchen notification — never silent. If no route reaches a human, the
    // customer is NOT told "confirmed with an ETA"; the operator is alerted.
    const kitchen = await notifyKitchen(client, pending, order, etaRange);
    console.log(`👨🍳 Kitchen notification for order ${order.id}: ${kitchen.ok ? `sent via ${kitchen.via}` : `FAILED (${kitchen.via})`}`);
    if (!kitchen.ok) {
      await alertOperator(client, order, customerPhone, pending, kitchen.via);
    }

    // Customer message: ETA only when the kitchen actually has the order.
    const customerBody = kitchen.ok
      ? whatsappService.buildRestaurantEtaMessage({
          order,
          items: pending.items,
          total_amount: order.total_amount,
          etaRange: etaRange.string,
          customerName: pending.customer_name || null,
          addonTo: pending.addon_to || null
        })
      : `✅ We've received your order #${String(order.id).slice(0, 8).toUpperCase()}! ` +
        `We're confirming it with the kitchen right now and will message you shortly. Thank you for your patience 🙏`;
    const customerResult = await whatsappService.sendTextMessage(customerPhone, customerBody);
    console.log(`📬 Customer message to ${customerPhone}: ${customerResult && customerResult.success === true ? 'sent' : `NOT sent (${JSON.stringify(customerResult)})`}`);

    // State clears ONLY after the order + notifications are complete (or the
    // failure path below releases it explicitly).
    await db.clearConversationState(customerPhone);

    console.log(`🍽️ Restaurant order ${order.id} confirmed (${order.order_type}) — ETA ${etaRange.string} min.`);
    return { status: 'confirmed', order, etaRange };
  } catch (error) {
    // The conversation is released regardless so the customer is NEVER stranded
    // at the delivery/pickup step asking whether they already answered.
    console.error(`❌ Restaurant order finalize FAILED for ${customerPhone}: ${error.message}`);
    console.error(error.stack || error);
    try {
      await db.clearConversationState(customerPhone);
      await whatsappService.sendTextMessage(
        customerPhone,
        `Sorry — something went wrong on our side placing your order. Please send it again and we'll re-run it right away.`
      );
    } catch (cleanupError) {
      console.error(`❌ finalize cleanup ALSO failed for ${customerPhone}: ${cleanupError.message}`);
    }
    return { status: 'finalize_error', error: error.message };
  }
}

// A customer who walks away mid-order must not be trapped in that step forever.
const STATE_TTL_MS = (Number(process.env.RESTAURANT_STATE_TTL_MINUTES) || 45) * 60 * 1000;
const CANCEL_RE = /^\s*(cancel|cancel (it|order|my order)|start over|restart|new order|never ?mind|forget it|stop)\s*[.!]*\s*$/i;
const QUESTION_START_RE = /^\s*(how|what|when|where|why|do|does|can|could|is|are|will|would|which)\b/i;

/**
 * Read a delivery/pickup choice out of free text ("pickup please",
 * "I'll collect it", "deliver it"). Questions ("how long will delivery
 * take?") and messages mentioning both options are NOT choices.
 */
function detectFulfillmentChoice(text) {
  const lower = String(text || '').toLowerCase().trim();
  if (!lower) return null;
  if (['delivery', 'deliver', 'deliver to'].includes(lower)) return 'delivery';
  if (['pickup', 'pick up', 'pick it up', 'collect'].includes(lower)) return 'pickup';
  if (lower.includes('?') || QUESTION_START_RE.test(lower)) return null;
  const hasDelivery = /\bdeliver(y|ed)?\b/.test(lower);
  const hasPickup = /\b(pick\s?-?up|pick\s+(it|them|that|this)\s+up|collect|take\s?-?away)\b/.test(lower);
  if (hasDelivery && !hasPickup) return 'delivery';
  if (hasPickup && !hasDelivery) return 'pickup';
  return null;
}

const MENU_REQUEST_RE = /\b(menu|what\s+(do\s+you|can\s+i)\s+(have|sell|offer|get|order)|what('?s|\s+is)\s+(available|on\s+offer)|what\s+food|what\s+dishes)\b/i;
const ORDERISH_RE = /\b(order|add|buy|want|give me|get me|i'?ll have|i'?d like|id like)\b/i;
const VIEWISH_RE = /\b(see|show|send|view|check|look|share|list)\b/i;

/** True when the message is asking to SEE the menu (not placing an order). */
function isMenuRequest(text) {
  const t = String(text || '');
  if (!MENU_REQUEST_RE.test(t)) return false;
  return !(ORDERISH_RE.test(t) && !VIEWISH_RE.test(t));
}

/** Format the available menu, grouped by category, for a WhatsApp text. */
function buildFullMenuMessage(menu) {
  const items = (menu || []).filter(m => m.is_available !== false);
  if (items.length === 0) return null;
  const groups = new Map();
  for (const m of items.slice(0, 40)) {
    const cat = m.category || 'Menu';
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(`• ${m.name} — ${formatNaira(m.price)}`);
  }
  const body = [...groups.entries()].map(([cat, lines]) => `*${cat}*\n${lines.join('\n')}`).join('\n\n');
  return `🍽️ Here's our menu:\n\n${body}\n\nJust tell me what you'd like to order!`;
}

/**
 * Secondary check used ONLY when the order parser found zero items: try to
 * answer a genuine question from facts we hold (menu, flags, the customer's
 * recent order with a freshly recomputed ETA). Returns true when an answer
 * was sent; false means the caller should use its existing fallback.
 * Never throws.
 */
const QA_HISTORY_MAX_TURNS = 3;
const QA_HISTORY_MAX_AGE_MS = 10 * 60 * 1000;

async function tryAnswerQuestion(from, client, trimmedText, menu) {
  try {
    if (!trimmedText) return false;

    // Deterministic shortcut: "show me the menu" never needs the AI.
    if (isMenuRequest(trimmedText)) {
      const menuText = buildFullMenuMessage(menu);
      if (menuText) {
        await whatsappService.sendTextMessage(from, menuText);
        return true;
      }
    }

    let recent_order = null;
    const row = await db.getMostRecentOrderForCustomer(from, client.id);
    const ACTIVE = ['approved', 'in_progress', 'ready_for_customer'];
    if (row && ACTIVE.includes(row.status)) {
      const ageMs = Date.now() - new Date(row.created_at).getTime();
      if (ageMs < 4 * 60 * 60 * 1000) {
        const isReady = row.status === 'ready_for_customer';
        let eta_range = null;
        if (!isReady) {
          const queueAhead = await db.countQueueAhead(client.id, row.id);
          eta_range = computeEtaRange(queueAhead).string;
        }
        const lines = await db.getOrderItems(row.id, client.id);
        recent_order = {
          short_id: String(row.id).slice(0, 8).toUpperCase(),
          items: lines.map(i => `${i.quantity}x ${i.product_name}`).join(', ') || 'your items',
          status: row.status,
          is_ready: isReady,
          eta_range
        };
      }
    }

    const context = {
      business_name: client.business_name || 'the restaurant',
      accepting_orders: client.accepting_orders !== false,
      offers_delivery: client.offers_delivery !== false,
      offers_pickup: client.offers_pickup !== false,
      menu: (menu || [])
        .filter(m => m.is_available !== false)
        .map(m => ({ name: m.name, category: m.category, price: m.price })),
      info: client.info_text || null,
      recent_order,
      history: []
    };

    // Short-term memory: the last few Q&A turns (≤10 min old) so a follow-up
    // like "and the chicken?" can be understood. Wording context only — never a fact source.
    let convo = null;
    try {
      convo = await db.getConversationState(from);
      const turns = Array.isArray(convo?.pending_order_data?.qa_history) ? convo.pending_order_data.qa_history : [];
      context.history = turns
        .filter(t => t && t.q && t.a && Date.now() - Number(t.t || 0) < QA_HISTORY_MAX_AGE_MS)
        .slice(-QA_HISTORY_MAX_TURNS)
        .map(t => ({ q: t.q, a: t.a }));
    } catch (e) { /* no memory this time */ }

    const result = await aiService.answerRestaurantQuestion(trimmedText, context);
    if (result && result.is_question === true && result.answer) {
      await whatsappService.sendTextMessage(from, result.answer);
      try {
        const base = (convo && convo.pending_order_data) || {};
        const kept = (Array.isArray(base.qa_history) ? base.qa_history : [])
          .filter(t => t && Date.now() - Number(t.t || 0) < QA_HISTORY_MAX_AGE_MS);
        kept.push({ q: String(trimmedText).slice(0, 200), a: String(result.answer).slice(0, 300), t: Date.now() });
        await db.setConversationState(from, (convo && convo.state) || 'idle', { ...base, qa_history: kept.slice(-QA_HISTORY_MAX_TURNS) });
      } catch (e) { console.error(`❌ saving Q&A history failed (ignored): ${e.message}`); }
      return true;
    }
    return false;
  } catch (error) {
    console.error(`❌ tryAnswerQuestion failed (falling back): ${error.message}`);
    return false;
  }
}

const GREETING_RE = /^\s*(hi|hello|hey|hiya|howdy|yo|greetings|good\s+(morning|afternoon|evening))(\s+(there|ma|sir|boss|team))?\s*[!.,]*\s*$/i;
const POST_CANCEL_RE = /^\s*(please\s+)?(i\s*(want|need|would like|'?d like)\s+to\s+)?cancel(\s+(my|the|that|this))?(\s+order)?(\s+please)?\s*[.!]*\s*$/i;

/** Questions/menu requests must never be swallowed as an address or landmark. */
function looksLikeQuestion(text) {
  const t = String(text || '');
  return t.includes('?') || QUESTION_START_RE.test(t) || isMenuRequest(t);
}

/**
 * At free-text steps (delivery address / landmark) a question is answered
 * (or honestly declined) and the step is re-asked, instead of the question
 * being recorded as the address. Returns true when it handled the message.
 */
async function answerIfQuestionAtFreeTextStep(from, client, trimmedText, promptText) {
  if (!trimmedText || !looksLikeQuestion(trimmedText)) return false;
  const menu = await db.getClientMenu(client.id);
  const answered = await tryAnswerQuestion(from, client, trimmedText, menu);
  await whatsappService.sendTextMessage(from, answered ? promptText : `I'm not sure about that one. ${promptText}`);
  return true;
}

const ADDRESS_WORDS_RE = /\b(road|rd|street|avenue|ave|crescent|close|lane|drive|estate|junction|opposite|behind|beside|plaza|church|mosque|school|hotel|filling station|bus stop|area|phase|layout|quarters|gra|extension)\b/gi;

/**
 * Conservative "this is a delivery address" check, used when someone types
 * their address at the delivery/pickup question instead of tapping a button.
 * Needs a house number plus an address word, or two address words.
 */
function looksLikeAddress(text) {
  const t = String(text || '').trim();
  if (t.length < 10 || looksLikeQuestion(t)) return false;
  const words = (t.match(ADDRESS_WORDS_RE) || []).length;
  return (/\d/.test(t) && words >= 1) || words >= 2;
}

function kitchenTargets(client) {
  const ops = client.operations_contact_phone || null;
  const targets = [];
  if (ops) targets.push(ops);
  if (client.kitchen_contact_phone && client.kitchen_contact_phone !== ops) targets.push(client.kitchen_contact_phone);
  return targets;
}

/**
 * Tell the kitchen a confirmed order was cancelled. Uses the optional
 * KITCHEN_CANCEL_TEMPLATE (2 variables: {{1}} order id, {{2}} items) first
 * when set, because plain text only reaches phones that messaged the bot in
 * the last 24h. The NEW-ORDER template must never be reused for this.
 */
async function notifyKitchenCancel(client, order, itemsLine) {
  const targets = kitchenTargets(client);
  if (targets.length === 0) return { ok: false, via: 'no_kitchen_number' };
  const shortId = String(order.id).slice(0, 8).toUpperCase();
  const text = `❌ ORDER CANCELLED by the customer — #${shortId}\n${itemsLine}\nPlease do NOT prepare this order.`;
  const templateName = process.env.KITCHEN_CANCEL_TEMPLATE;
  for (const phone of targets) {
    try {
      if (templateName) {
        const t = await whatsappService.sendTemplateMessage(
          phone, templateName, process.env.KITCHEN_CANCEL_TEMPLATE_LANG || 'en', [shortId, itemsLine]
        );
        if (t && t.success === true) return { ok: true, via: `template:${phone}` };
      }
      const r = await whatsappService.sendTextMessage(phone, text);
      if (r && r.success === true) return { ok: true, via: templateName ? `text:${phone}` : `text-unverified:${phone}` };
    } catch (error) {
      console.error(`❌ notifyKitchenCancel exception for ${phone}: ${error.message}`);
    }
  }
  return { ok: false, via: 'all_routes_failed' };
}

/**
 * Customer says "cancel my order" AFTER confirming (conversation is idle).
 * Only an order the kitchen has not started ('approved') can be cancelled.
 */
async function handleCancelConfirmedOrder({ from, client }) {
  const order = await db.getMostRecentOrderForCustomer(from, client.id);
  const ACTIVE = ['approved', 'in_progress', 'ready_for_customer'];
  const fresh = order && (Date.now() - new Date(order.created_at).getTime()) < 4 * 60 * 60 * 1000;
  if (!order || !fresh || !ACTIVE.includes(order.status)) {
    const reply = `I don't see an active order to cancel. Send me what you'd like to order anytime 😊`;
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, status: 'cancel_no_active_order', reply };
  }
  const shortId = String(order.id).slice(0, 8).toUpperCase();
  if (order.status !== 'approved') {
    const reply = order.status === 'ready_for_customer'
      ? `Order #${shortId} is already ready, so it can't be cancelled here. Please contact the restaurant directly.`
      : `Order #${shortId} is already being prepared, so it can't be cancelled here. Please contact the restaurant directly.`;
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, status: 'cancel_too_late', reply };
  }

  await db.updateOrderStatus(order.id, 'cancelled', client.id);
  const lines = await db.getOrderItems(order.id, client.id);
  const itemsLine = (lines || []).map(i => `${i.quantity}x ${i.product_name}`).join(', ') || 'items';
  const kitchen = await notifyKitchenCancel(client, order, itemsLine);
  console.log(`❌ Order ${order.id} cancelled by customer ${from}; kitchen notice: ${kitchen.ok ? `sent via ${kitchen.via}` : `FAILED (${kitchen.via})`}`);
  if (!kitchen.ok) {
    const msg = `🚨 CANCELLATION NOT DELIVERED — ${client.business_name || client.id}\nOrder #${shortId} (${itemsLine}) was cancelled by ${from}, but the kitchen could not be told. Please contact the restaurant.`;
    console.error(msg.replace(/\n/g, ' | '));
    if (process.env.ALERT_PHONE) {
      try { await whatsappService.sendTextMessage(process.env.ALERT_PHONE, msg); } catch (e) { /* logged above */ }
    }
  }
  const reply = `✅ Your order #${shortId} has been cancelled.` + (kitchen.ok ? ` The kitchen has been told.` : ` We're informing the kitchen now.`);
  await whatsappService.sendTextMessage(from, reply);
  return { handled: true, status: 'cancelled_after_confirm', reply };
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Handle an incoming message for a RESTAURANT client. The controller routes
 * here ONLY when businessCategory === 'restaurant', so b2b/dropshipper flows
 * are never reached in this module.
 *
 * @param {Object} params
 * @param {string} params.from - Sender phone
 * @param {Object} params.client - Resolved restaurant client row
 * @param {Object} params.conversation - Current conversations row (or idle default)
 * @param {string} [params.messageType] - 'text' | 'interactive' | 'location'
 * @param {string} [params.text] - Raw text body (text messages)
 * @param {Object|null} [params.buttonReply] - { id, title } for button_reply
 * @param {Object|null} [params.location] - { latitude, longitude, name?, address? }
 * @returns {Promise<{ handled: true, status: string, reply?: string, detail?: string }>}
 */
async function handleRestaurantMessage({ from, client, conversation, messageType, text, buttonReply, location, profileName, messageId }) {
  const clientId = client.id;
  conversation = conversation || { state: 'idle', pending_order_data: null };
  let state = conversation.state || 'idle';
  let pending = conversation.pending_order_data || {};
  const trimmedText = String(text || '').trim();

  // A 👍 reaction to one of our messages is not a message — never answer it.
  if (messageType === 'reaction') return { handled: true, status: 'ignored_reaction' };

  // A message from the restaurant's own phone opens its 24h window: remember when,
  // so the kitchen ticket can go out as a normal (free) message instead of a template.
  if (isRestaurantStaffSender(from, client)) await recordStaffInbound(from);

  // "Mark ready" tapped on a kitchen ticket (template quick-reply, payload READY:<short>).
  // Handled before any customer logic, and only for the restaurant's own phones.
  if (buttonReply && /^READY:/i.test(String(buttonReply.id || '')) && isRestaurantStaffSender(from, client)) {
    const ref = String(buttonReply.id).slice(6);
    const r = await markOrderReady({ from, client, ref });
    return { handled: true, status: `merchant_${r.action}`, reply: r.reply, detail: 'ticket_button' };
  }

  // --- Stale-state guard: an abandoned half-finished order expires, so a
  //     customer returning later starts clean instead of being stuck.
  if (state !== 'idle' && conversation.updated_at) {
    const ageMs = Date.now() - new Date(conversation.updated_at).getTime();
    if (Number.isFinite(ageMs) && ageMs > STATE_TTL_MS) {
      console.log(`⏳ rest: state ${state} for ${from} is ${Math.round(ageMs / 60000)} min old — expired, starting fresh.`);
      await db.clearConversationState(from);
      state = 'idle';
      pending = {};
    }
  }

  // WhatsApp's profile name travels with every message; keep it on the held
  // order so the name step (which can run several messages later) can suggest it.
  if (profileName && pending && typeof pending === 'object') pending.profile_name = String(profileName).slice(0, 80);

  // --- Merchant commands (ops contact only) — always allowed, even when the
  //     restaurant is closed (OPEN must work to reopen it).
  if (isRestaurantOpsSender(from, client)) {
    const opsText = ownerReplyToCommand(buttonReply) || trimmedText;
    const cmdResult = await processMerchantCommand({ from, client, text: opsText });
    if (cmdResult.handled) {
      return { handled: true, status: `merchant_${cmdResult.action}`, reply: cmdResult.reply, detail: 'merchant_command' };
    }
    // Kitchen phones often run WhatsApp Business greeting/away auto-replies,
    // which reply to OUR messages with long text. Answering those with help
    // text risks two bots talking to each other forever, so long non-command
    // text from the ops contact is ignored; short mistyped commands still get help.
    if (trimmedText.length > 50) {
      console.log(`🤫 rest: ignoring long non-command text from ops contact ${from} (likely an auto-reply).`);
      return { handled: true, status: 'merchant_ignored_autoreply', detail: 'merchant_command' };
    }
    // Ops contact text that isn't a command is not a customer order: show the tap menu.
    await sendOwnerMenu(from, client);
    return { handled: true, status: 'merchant_menu', detail: 'merchant_command' };
  }

  // --- Thanks / "noted" / 🙏 after an order: a free reaction, not a reply.
  if (state === 'idle' && messageId && THANKS_RE.test(trimmedText)) {
    await reactTo(from, messageId, '🙏');
    return { handled: true, status: 'thanks_reacted' };
  }

  // --- "Cancel my order" after confirmation (conversation is idle by then).
  //     Allowed even when the restaurant is closed.
  if (state === 'idle' && POST_CANCEL_RE.test(trimmedText)) {
    return handleCancelConfirmedOrder({ from, client });
  }

  // --- "Change name": update the saved name used on future orders.
  if (state === 'idle' && CHANGE_NAME_RE.test(trimmedText)) {
    await db.setConversationState(from, STATE_AWAITING_NAME, { name_only: true, name_candidate: null });
    await whatsappService.sendTextMessage(from, `Sure! What name should I use for your orders? (for example: Amaka)`);
    return { handled: true, status: 'awaiting_new_name' };
  }

  // --- Not accepting orders gate: new orders get a polite decline. Orders
  //     past confirmation are allowed to complete so a live customer isn't
  //     stranded mid-flow by a restaurant closing.
  if (client.accepting_orders === false && !MID_FLOW_STATES.includes(state)) {
    await sendNotAccepting(from);
    return { handled: true, status: 'not_accepting', detail: 'accepting_orders_false' };
  }

  // --- Escape hatch: "cancel" / "start over" always works mid-flow (the
  //     confirm step has its own cancel handling).
  if (state !== 'idle' && state !== STATE_AWAITING_CONFIRM && CANCEL_RE.test(trimmedText)) {
    await db.clearConversationState(from);
    await whatsappService.sendTextMessage(from, `No problem — I've cleared that order. Send me what you'd like whenever you're ready 😊`);
    return { handled: true, status: 'cancelled_midflow' };
  }

  // --- State machine -------------------------------------------------------
  switch (state) {
    case STATE_AWAITING_CONFIRM:
      return handleAwaitingConfirm({ from, client, messageType, trimmedText, buttonReply, pending });

    case STATE_AWAITING_FULFILLMENT:
      return handleAwaitingFulfillment({ from, client, messageType, trimmedText, buttonReply, location, pending });

    case STATE_AWAITING_LOCATION:
      return handleAwaitingLocation({ from, client, messageType, trimmedText, location, pending });

    case STATE_AWAITING_LANDMARK:
      return handleAwaitingLandmark({ from, client, messageType, trimmedText, location, pending });

    case STATE_RESOLVING_ITEMS:
      return handleResolvingItems({ from, client, messageType, trimmedText, buttonReply, pending, messageId });

    case STATE_AWAITING_NAME:
      return handleAwaitingName({ from, client, messageType, trimmedText, buttonReply, pending, messageId });

    // idle (or unknown state): fresh order.
    default:
      return handleFreshOrder({ from, client, messageType, trimmedText, buttonReply, messageId });
  }
}

/**
 * An order the customer has already placed that the kitchen is still working
 * on (not ready yet, < 2h old) — the one an "add something" request refers to.
 */
async function getActiveOrderForAddOn(from, client) {
  try {
    const row = await db.getMostRecentOrderForCustomer(from, client.id);
    if (!row || !['approved', 'in_progress'].includes(row.status)) return null;
    if (Date.now() - new Date(row.created_at).getTime() > 2 * 60 * 60 * 1000) return null;
    return { id: row.id, shortId: String(row.id).slice(0, 8).toUpperCase() };
  } catch (e) { return null; }
}

// "can I add something to my order?" — no items named, so it is a request to
// add, not an order. The bot cannot edit a placed order; it offers an add-on.
const ADD_TO_PLACED_RE = /^\s*(?:(?:emm+|pls|please|abeg|ok|okay|hi|hello|hey)\s*,?\s*)*(?:(?:can|could|may)\s+i\s+(?:still\s+)?(?:add|include|put)(?:\s+(?:sth|something|more|another(?:\s+thing)?|anything(?:\s+else)?|extra|a\s+(?:thing|item)))?(?:\s+(?:more\s+)?to\s+(?:my|the|that|this)\s+order)?|(?:i\s+)?(?:want|wanna|would\s+like|i'?d\s+like|need)\s+to\s+add(?:\s+(?:sth|something|more|another(?:\s+thing)?|anything|extra))?(?:\s+to\s+(?:my|the|that|this)\s+order)?|add\s+(?:sth|something|more|anything|extra)(?:\s+(?:more\s+)?to\s+(?:my|the|that|this)\s+order)?|add\s+to\s+(?:my|the|that|this)\s+order|i\s+(?:forgot|want)\s+to\s+add(?:\s+something)?)\s*[?.!]*\s*$/i;
// While an order is open, any message that talks about adding to it is an add-on:
// "add 2 coke", "I'd like to add 1 coke to my order", "also a zobo", "one more chapman".
const ADDON_KEYWORD_RE = /\b(add|adding|include|also|extra|another|plus|one more|1 more|put)\b/i;

/**
 * Fresh order (idle): menu-based AI match (matched / ambiguous / no_match per
 * item), merge the matched items into a held order, then EITHER ask the
 * customer to resolve any ambiguous/no_match terms (r_resolving_items — Bug 1
 * + Bug 3) OR, when everything matched, hold for confirmation with buttons.
 */
async function handleFreshOrder({ from, client, messageType, trimmedText, buttonReply, messageId }) {
  const clientId = client.id;

  // "Reorder last order" button (sent with the greeting) or typed "same again".
  if ((buttonReply && buttonReply.id === 'reorder') || (trimmedText && REORDER_RE.test(trimmedText))) {
    return startReorder({ from, client });
  }

  // A bare button/location tap with no text/state is not an order.
  if (messageType === 'interactive' || messageType === 'location') {
    await whatsappService.sendTextMessage(from, `Please send your order as a message (e.g. "2 jollof rice, 1 chicken").`);
    return { handled: true, status: 'prompt_for_order' };
  }

  // No text at all (voice note, photo, sticker, ...): we can't read it.
  if (!trimmedText) {
    const reply = messageType === 'audio'
      ? `🎙️ I can't listen to voice notes yet. Please type your order, e.g. "2 jollof rice, 1 chicken".`
      : `I can only read text messages for now. Please type your order, e.g. "2 jollof rice, 1 chicken".`;
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, status: 'prompt_for_order_text', reply };
  }

  // "Can I add something to my order?" after the order is already with the
  // kitchen: say so honestly (never promise an edit) and offer a linked add-on.
  if (ADD_TO_PLACED_RE.test(trimmedText)) {
    const active = await getActiveOrderForAddOn(from, client);
    if (active) {
      await db.setConversationState(from, 'idle', { addon_to: active.shortId, addon_t: Date.now() });
      const reply = `Your order #${active.shortId} is already with the kitchen, so I can't change it from here. ` +
        `But I can send them an add-on linked to it — just tell me what you'd like to add (e.g. "2 coke"). 😊`;
      await whatsappService.sendTextMessage(from, reply);
      return { handled: true, status: 'addon_offered', reply };
    }
  }

  // A plain greeting gets a welcome + how to order, never an order parse.
  if (GREETING_RE.test(trimmedText)) {
    let savedName = null;
    try { savedName = await db.getCustomerName(client.id, from); } catch (e) { /* greet without a name */ }
    const reply = buildWelcome({ businessName: client.business_name, customerName: savedName, text: trimmedText });

    // Repeat customer: the same greeting message carries a one-tap "Reorder last order"
    // button (no extra message). Falls back to the plain greeting on any problem.
    let last = null;
    try { last = await db.getLastOrderForCustomer(client.id, from); } catch (e) { last = null; }
    if (last && last.items && last.items.length) {
      const summary = last.items.slice(0, 6).map(i => `${i.quantity}x ${i.name}`).join(', ').slice(0, 300);
      const sent = await whatsappService.sendInteractiveButtons(
        from,
        `${reply}\n\n🔁 Last time: ${summary}`,
        [{ id: 'reorder', title: 'Reorder last order' }]
      );
      if (sent && sent.success === true) return { handled: true, status: 'welcome_reorder', reply };
    }
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, status: 'welcome', reply };
  }

  const menu = await db.getClientMenu(clientId);

  // An empty menu means the lookup failed (a live restaurant always has one).
  // Say so honestly instead of "we couldn't match that to our menu".
  if (!Array.isArray(menu) || menu.length === 0) {
    const reply = `Sorry, our menu is temporarily unavailable. Please try again in a minute 🙏`;
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, status: 'menu_unavailable', reply };
  }

  // "Show me the menu" is never an order — answer it before the parser can
  // mistake the phrase for a dish.
  if (isMenuRequest(trimmedText) && await tryAnswerQuestion(from, client, trimmedText, menu)) {
    return { handled: true, status: 'answered_question' };
  }

  let parsed;
  try {
    parsed = await aiService.parseRestaurantMenuOrder(trimmedText, menu);
  } catch (error) {
    console.error(`❌ Restaurant menu-parse error: ${error.message}`);
    await whatsappService.sendTextMessage(from, `Sorry, we couldn't read that order. Please send it again.`);
    return { handled: true, status: 'parse_error' };
  }

  const terms = Array.isArray(parsed.items) ? parsed.items : [];
  if (terms.length === 0) {
    if (await tryAnswerQuestion(from, client, trimmedText, menu)) {
      return { handled: true, status: 'answered_question' };
    }
    await whatsappService.sendTextMessage(from, whatsappService.buildMenuNoMatchMessage(menu));
    return { handled: true, status: 'no_match' };
  }

  const planned = planOrderItems([], terms, menu);

  const pending = {
    client_id: clientId,
    business_name: client.business_name || null,
    ops_contact_phone: client.operations_contact_phone || null,
    items: planned.items,
    total_amount: recomputeTotal(planned.items),
    unresolved: planned.unresolved,
    resolving_index: 0,
    fulfillment: null,
    delivery_location: null,
    location_pin: null
  };

  // An add-on to an order the kitchen already has: "add 2 coke", or a plain
  // item reply right after we offered an add-on. Linked on the ticket.
  try {
    const conv = await db.getConversationState(from);
    const flagged = conv && conv.pending_order_data && conv.pending_order_data.addon_to
      && Date.now() - Number(conv.pending_order_data.addon_t || 0) < 10 * 60 * 1000;
    if (flagged || ADDON_KEYWORD_RE.test(trimmedText)) {
      const active = await getActiveOrderForAddOn(from, client);
      if (active) pending.addon_to = active.shortId;
    }
  } catch (e) { /* treat as a normal order */ }

  if (planned.unresolved.length > 0) {
    // Some terms need clarification/alternatives — hold the matched items and
    // ask the first unresolved one (matched items are NOT silently dropped).
    await db.setConversationState(from, STATE_RESOLVING_ITEMS, pending);
    await askForUnresolved(from, client, menu, pending);
    return { handled: true, status: 'resolving_items', detail: `${planned.unresolved.length} unresolved item(s)` };
  }

  await db.setConversationState(from, STATE_AWAITING_CONFIRM, pending);
  await sendOrderPrompt(client, pending, from, whatsappService.buildRestaurantConfirmBody(pending));
  return { handled: true, status: 'awaiting_confirm', detail: pending.total_amount.toFixed(2) };
}

/**
 * "Reorder last order": rebuild the customer's previous order from TODAY'S
 * menu (so changed prices and sold-out items are handled), then go straight to
 * the normal confirm step.
 */
async function startReorder({ from, client }) {
  let last = null;
  try { last = await db.getLastOrderForCustomer(client.id, from); } catch (e) { last = null; }
  if (!last || !last.items || last.items.length === 0) {
    const reply = `I don't see an earlier order from you yet. Tell me what you'd like (e.g. "2 jollof rice, 1 chicken") or type MENU.`;
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, status: 'reorder_none', reply };
  }
  const menu = await db.getClientMenu(client.id);
  const dropped = [];
  const merged = [];
  for (const li of last.items) {
    const prod = (menu || []).find(m => m.id === li.product_id && m.is_available !== false);
    if (!prod) { dropped.push(li.name || 'an item'); continue; }
    const existing = merged.find(x => x.product_id === prod.id);
    const qty = Math.min(li.quantity, MAX_QTY_PER_ITEM);
    if (existing) { existing.quantity += qty; existing.item_total = parseFloat((existing.unit_price * existing.quantity).toFixed(2)); }
    else merged.push(canonicalItemFromProduct(prod, qty, []));
  }
  if (merged.length === 0) {
    const reply = `Sorry, none of the items from your last order are available right now. Type MENU to see what's available.`;
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, status: 'reorder_unavailable', reply };
  }
  const pending = {
    client_id: client.id,
    business_name: client.business_name || null,
    ops_contact_phone: client.operations_contact_phone || null,
    items: merged,
    total_amount: recomputeTotal(merged),
    unresolved: [],
    resolving_index: 0,
    fulfillment: null,
    delivery_location: null,
    location_pin: null
  };
  await db.setConversationState(from, STATE_AWAITING_CONFIRM, pending);
  const note = dropped.length ? `Heads up: ${dropped.join(', ')} isn't available right now, so I left it out.\n\n` : '';
  await sendOrderPrompt(client, pending, from, `${note}🔁 Same as last time:\n\n${whatsappService.buildRestaurantConfirmBody(pending).replace(/^📋 Please confirm your order:\n\n/, '')}`);
  return { handled: true, status: 'reorder_started', detail: pending.total_amount.toFixed(2) };
}

/**
 * Ask the customer to resolve the CURRENT unresolved item (pending.unresolved[
 * pending.resolving_index]) with the specific options it should be answered
 * against. Options are persisted on the item so a later text reply resolves
 * against those exact options only (Bug 3 — no guessing, no re-matching the
 * whole menu). When no options exist, the item is dropped with an apology and
 * resolution continues.
 */
async function askForUnresolved(from, client, menu, pending) {
  const index = pending.resolving_index || 0;
  const target = (pending.unresolved || [])[index];
  if (!target) return false;

  const options = await unresolvedOptions(client, menu, target);
  if (options.length === 0) {
    await whatsappService.sendTextMessage(from, `Sorry, we couldn't find "${target.term}" on our menu.`);
    pending.unresolved.splice(index, 1);
    pending.resolving_index = 0;
    pending.total_amount = recomputeTotal(pending.items);
    await db.setConversationState(from, STATE_RESOLVING_ITEMS, pending);
    return askNextOrComplete(from, client, menu, pending);
  }

  target.options = options;
  await db.setConversationState(from, STATE_RESOLVING_ITEMS, pending);
  const body = whatsappService.buildUnresolvedAsk({
    heldItems: pending.items,
    unresolved: { ...target, options }
  });
  await whatsappService.sendResolvePrompt(from, body, options);
  return true;
}

/**
 * After the current unresolved item is handled: ask the next one if any remain,
 * otherwise move the fully-resolved order back to confirmation (full updated
 * summary + Confirm/Cancel buttons — never a silent fresh-order replacement).
 */
async function askNextOrComplete(from, client, menu, pending) {
  const remaining = (pending.unresolved || []).filter(Boolean);
  if (remaining.length) {
    pending.resolving_index = 0;
    await db.setConversationState(from, STATE_RESOLVING_ITEMS, pending);
    await askForUnresolved(from, client, menu, pending);
    return { handled: true, status: 'resolving_items', detail: `${remaining.length} remaining` };
  }

  // Everything resolved by being DROPPED (customer skipped every term): no
  // empty order should ever hit the confirm stage.
  if (!pending.items || pending.items.length === 0) {
    await db.clearConversationState(from);
    const reply = `No items left on your order. Please send it again whenever you're ready.`;
    await whatsappService.sendTextMessage(from, reply);
    return { handled: true, status: 'no_items', reply };
  }

  const confirmPending = {
    client_id: pending.client_id || client.id,
    business_name: pending.business_name || client.business_name || null,
    ops_contact_phone: pending.ops_contact_phone || client.operations_contact_phone || null,
    items: pending.items || [],
    total_amount: pending.total_amount,
    fulfillment: pending.fulfillment || null,
    delivery_location: pending.delivery_location || null,
    location_pin: pending.location_pin || null
  };
  await db.setConversationState(from, STATE_AWAITING_CONFIRM, confirmPending);
  await sendOrderPrompt(client, confirmPending, from, whatsappService.buildRestaurantConfirmBody(confirmPending));
  return { handled: true, status: 'resolved_merged', detail: confirmPending.total_amount.toFixed(2) };
}

const MAX_QTY_PER_ITEM = 50;

/** A short word that tells `name` apart from the other candidates (for example hints). */
function distinctWord(name, others) {
  const toks = String(name).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  const otherToks = new Set(others.flatMap(o => String(o).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)));
  return toks.find(w => !otherToks.has(w)) || String(name);
}

/**
 * Apply a parsed confirm-stage edit (see utils/orderEdits). Totals are always
 * recomputed from catalogue unit prices already held in the order — the
 * customer's words never set a price.
 */
async function applyOrderEdit({ from, client, pending, edit }) {
  const items = (pending.items || []).map(i => ({ ...i }));
  const body = () => whatsappService.buildRestaurantConfirmBody(pending);

  if (edit.kind === 'notfound') {
    await db.setConversationState(from, STATE_AWAITING_CONFIRM, pending);
    await sendOrderPrompt(client, pending, from, `🤔 I don't see "${edit.target}" in your order.\n\n${body()}`);
    return { handled: true, status: 'order_edit_not_found' };
  }

  if (edit.kind === 'ask') {
    const names = edit.candidates.map(i => items[i].product_name);
    const lines = edit.candidates.map(i => `• ${items[i].product_name} (×${items[i].quantity})`).join('\n');
    const question = edit.verb === 'remove' ? 'Which one should I remove?'
      : edit.verb === 'set' ? `Which one should I change to ${edit.qty}?`
      : `Which one should I add ${edit.qty} more of?`;
    const w = distinctWord(names[0], names.slice(1));
    const example = edit.verb === 'remove' ? `remove the ${w}`
      : edit.verb === 'set' ? `make the ${w} ${edit.qty}`
      : `add ${edit.qty} more ${w}`;
    await whatsappService.sendTextMessage(from, `${question}\n\n${lines}\n\nJust tell me which, e.g. "${example}".`);
    return { handled: true, status: 'order_edit_clarify' };
  }

  const item = items[edit.index];
  let note;
  if (edit.kind === 'remove') {
    const left = edit.qty !== null ? item.quantity - edit.qty : 0;
    if (left > 0) {
      item.quantity = left;
      item.item_total = parseFloat((item.unit_price * left).toFixed(2));
      note = `Removed ${edit.qty} — ${item.product_name} is now ×${left}.`;
    } else {
      items.splice(edit.index, 1);
      note = `Removed ${item.product_name}.`;
    }
  } else {
    const newQty = edit.kind === 'add' ? item.quantity + edit.qty : edit.qty;
    if (newQty > MAX_QTY_PER_ITEM) {
      await whatsappService.sendTextMessage(from, `That's more than I can take in one order here — for ${newQty}× ${item.product_name}, please contact the restaurant directly. You can still adjust your order (or Confirm / Cancel above).`);
      return { handled: true, status: 'order_edit_too_large' };
    }
    item.quantity = newQty;
    item.item_total = parseFloat((item.unit_price * newQty).toFixed(2));
    note = edit.kind === 'add'
      ? `Added ${edit.qty} more — ${item.product_name} is now ×${newQty}.`
      : `Updated — ${item.product_name} is now ×${newQty}.`;
  }

  if (items.length === 0) {
    await whatsappService.sendTextMessage(from, `That would leave your order empty. Type CANCEL to cancel the order, or tell me what you'd like instead.`);
    return { handled: true, status: 'order_edit_would_empty' };
  }

  pending.items = items;
  pending.total_amount = recomputeTotal(items);
  await db.setConversationState(from, STATE_AWAITING_CONFIRM, pending);
  await sendOrderPrompt(client, pending, from, `✅ ${note}\n\n${whatsappService.buildRestaurantConfirmBody(pending)}`);
  return { handled: true, status: 'order_edited', detail: edit.kind };
}

/**
 * Confirm/Cancel stage: button reply OR plain text ('yes'/'confirm' /
 * 'no'/'cancel' — users type instead of tapping).
 *
 * Free text that is NOT a clean yes/no is handled per Bug 2:
 *   - If it mentions menu terms (a modification / question about a dish), it is
 *     parsed and routed through the SAME no-match/ambiguous resolution used at
 *     fresh order — resolved choices MERGE into the existing pending order —
 *     never blindly re-asked as a bare "YES or NO".
 *   - Otherwise (flat replies like "ok") the customer is re-prompted with the
 *     full order summary re-included, not a content-free YES/NO line.
 */
async function handleAwaitingConfirm({ from, client, messageType, trimmedText, buttonReply, pending }) {
  if (buttonReply && buttonReply.id === 'confirm') return advanceAfterConfirm(from, client, pending);
  if (buttonReply && buttonReply.id === 'confirm_pickup') return confirmWithChoice({ from, client, pending, choice: 'pickup' });
  if (buttonReply && buttonReply.id === 'confirm_delivery') return confirmWithChoice({ from, client, pending, choice: 'delivery' });
  if (buttonReply && buttonReply.id === 'cancel') return cancelRestaurantOrder(from, client);

  const intent = classifyConfirmReply(trimmedText);
  if (intent === 'yes') return advanceAfterConfirm(from, client, pending);
  if (intent === 'no') return cancelRestaurantOrder(from, client);

  // Typed "pickup" / "delivery" (short) at the confirm step = confirm + that choice.
  if (trimmedText && trimmedText.split(/\s+/).length <= 4 && !pending.addon_to) {
    const typedChoice = detectFulfillmentChoice(trimmedText);
    if (typedChoice && chooseFulfillment(client).includes(typedChoice)) {
      return confirmWithChoice({ from, client, pending, choice: typedChoice });
    }
  }

  // Order edits ("remove the chicken", "make it 3", "add one more") are matched
  // deterministically against the items already held — BEFORE any AI parsing,
  // which would otherwise read "remove the chicken" as a request to add chicken.
  if (trimmedText) {
    const edit = parseOrderEdit(trimmedText, pending.items || []);
    if (edit) return applyOrderEdit({ from, client, pending, edit });
  }

  // A real message at confirm stage that isn't a confirmation: treat mentions
  // of dishes as order modifications and route them through menu-based
  // resolution (Bug 2), so the customer isn't stuck at a bare YES/NO re-ask.
  if (trimmedText) {
    const menu = await db.getClientMenu(client.id);
    if (isMenuRequest(trimmedText) && await tryAnswerQuestion(from, client, trimmedText, menu)) {
      await sendOrderPrompt(client, pending, from, whatsappService.buildRestaurantConfirmBody(pending));
      return { handled: true, status: 'answered_question_at_confirm' };
    }
    let parsed;
    try {
      parsed = await aiService.parseRestaurantMenuOrder(trimmedText, menu);
    } catch (error) {
      parsed = { items: [] };
    }

    const terms = Array.isArray(parsed.items) ? parsed.items : [];
    if (terms.length > 0) {
      const planned = planOrderItems(pending.items || [], terms, menu);
      const changed = JSON.stringify(planned.items) !== JSON.stringify(pending.items || []);
      if (changed || planned.unresolved.length > 0) {
        pending.items = planned.items;
        pending.total_amount = recomputeTotal(planned.items);
        pending.unresolved = planned.unresolved;
        pending.resolving_index = 0;
        await db.setConversationState(from, STATE_RESOLVING_ITEMS, pending);
        if (planned.unresolved.length > 0) {
          await askForUnresolved(from, client, menu, pending);
        } else {
          // Clean modification merged outright — re-show the full updated
          // summary with Confirm/Cancel buttons.
          await db.setConversationState(from, STATE_AWAITING_CONFIRM, pending);
          await sendOrderPrompt(client, pending, from, whatsappService.buildRestaurantConfirmBody(pending));
        }
        return { handled: true, status: 'modification_resolving' };
      }
    }
  }

  if (trimmedText) {
    const qaMenu = await db.getClientMenu(client.id);
    if (await tryAnswerQuestion(from, client, trimmedText, qaMenu)) {
      // Answered; order stays pending — nudge them back to Confirm/Cancel.
      await sendOrderPrompt(client, pending, from, whatsappService.buildRestaurantConfirmBody(pending));
      return { handled: true, status: 'answered_question_at_confirm' };
    }
  }

  const reply = whatsappService.buildConfirmReaskWithContext(pending);
  await whatsappService.sendTextMessage(from, reply);
  return { handled: true, status: 're_prompt_confirm', reply };
}

/**
 * r_resolving_items: handle the customer's answer to the current unresolved
 * item. A button tap or a text reply matching one of the SPECIFIC shown options
 * resolves it; a skip word drops it; any other text is parsed as fresh/modified
 * content whose clean matches MERGE into the held items and whose own
 * ambiguous/no_match terms queue behind the current question. Everything
 * resolves → full updated summary + Confirm/Cancel (never a fresh order).
 */
async function handleResolvingItems({ from, client, messageType, trimmedText, buttonReply, pending, messageId }) {
  const clientId = client.id;
  const menu = await db.getClientMenu(clientId);
  const index = pending.resolving_index || 0;
  const current = (pending.unresolved || [])[index] || null;

  let additions = [];
  let removedCurrent = false;

  // 1) Button selection — the specific option shown for the current item.
  if (buttonReply && current) {
    const option = (current.options || []).find(o => String(o.id) === String(buttonReply.id));
    if (option) {
      const product = menu.find(m => m.id === option.id);
      if (product) {
        additions = [canonicalItemFromProduct(product, current.quantity || 1, [])];
        removedCurrent = true;
      }
    }
  }

  // 2) Text reply: resolve current, skip it, or carry fresh content.
  if (!removedCurrent && trimmedText) {
    const lower = trimmedText.toLowerCase();
    if (current && RESOLVE_SKIP_WORDS.some(w => lower.includes(w))) {
      removedCurrent = true;
    } else if (current) {
      const chosen = matchResolutionReply(trimmedText, current.options || []);
      if (chosen === 'ambiguous') {
        // Matched more than one SHOWN option — never guess (Bug 3): re-ask.
        await whatsappService.sendTextMessage(
          from,
          whatsappService.buildResolveReaskMessage({ unresolved: { ...current, options: current.options || [] } })
        );
        return { handled: true, status: 'resolving_reask' };
      } else if (chosen) {
        const product = menu.find(m => m.id === chosen.id);
        if (product) {
          additions = [canonicalItemFromProduct(product, current.quantity || 1, [])];
          removedCurrent = true;
        }
      }
    }

    if (!removedCurrent) {
      // Not a selection of the current item. A menu request is answered
      // first (never queued as a dish), then the pending item is re-asked.
      if (isMenuRequest(trimmedText) && await tryAnswerQuestion(from, client, trimmedText, menu)) {
        return askNextOrComplete(from, client, menu, pending);
      }
      // Otherwise parse as fresh/modified content:
      // merge clean matches, queue new ambiguous/no_match behind the current.
      let parsed;
      try {
        parsed = await aiService.parseRestaurantMenuOrder(trimmedText, menu);
      } catch (error) {
        parsed = { items: [] };
      }
      const terms = Array.isArray(parsed.items) ? parsed.items : [];
      if (terms.length === 0 && await tryAnswerQuestion(from, client, trimmedText, menu)) {
        // Genuine question answered — keep the held order untouched and
        // re-ask the SAME pending item so the customer can carry on.
        return askNextOrComplete(from, client, menu, pending);
      }
      if (terms.length > 0) {
        const before = pending.items || [];
        const after = planOrderItems(before, terms, menu);
        additions = itemsDelta(before, after.items);
        pending.items = after.items;
        // If the customer just re-typed something we were still asking about
        // and it now matches cleanly, drop the stale unresolved entry.
        const matchedTerms = new Set(
          terms.filter(t => t.outcome === 'matched')
            .map(t => String(t.term || '').trim().toLowerCase())
            .filter(Boolean)
        );
        if (matchedTerms.size > 0) {
          pending.unresolved = (pending.unresolved || []).filter(
            u => !matchedTerms.has(String(u.term || '').trim().toLowerCase())
          );
          pending.resolving_index = 0;
        }
        if (after.unresolved.length) {
          pending.unresolved = (pending.unresolved || []).concat(after.unresolved);
        }
      }
    }
  }

  // 3) Apply: merge any choices into the held items; drop the resolved item.
  if (removedCurrent) {
    if (additions.length) {
      pending.items = mergeTermsIntoItems(pending.items || [], additions);
    }
    pending.unresolved = (pending.unresolved || []).filter((_, i) => i !== index);
    pending.resolving_index = 0;
  } else if ((pending.unresolved || []).length === 0) {
    pending.resolving_index = 0;
  }

  pending.total_amount = recomputeTotal(pending.items);
  await db.setConversationState(from, STATE_RESOLVING_ITEMS, pending);

  // Acknowledge merges briefly, then keep asking until everything is resolved.
  if ((pending.unresolved || []).filter(Boolean).length > 0) {
    if (additions.length) {
      // A ✅ reaction replaces the "Got it! Added to your order" text (free, no extra message).
      if (!(await reactTo(from, messageId, '✅'))) {
        await whatsappService.sendTextMessage(from, whatsappService.buildResolveProgressMessage({ addedItems: additions }));
      }
    }
    return askNextOrComplete(from, client, menu, pending);
  }

  if (additions.length) {
    // The full updated summary follows right away (Confirm prompt), so a ✅ reaction is enough here.
    if (!(await reactTo(from, messageId, '✅'))) {
      await whatsappService.sendTextMessage(from, whatsappService.buildFreshResolveMessage({ items: pending.items }));
    }
  }
  return askNextOrComplete(from, client, menu, pending);
}

async function cancelRestaurantOrder(from, client) {
  await db.clearConversationState(from);
  const reply = `Order cancelled. Send a new order anytime.`;
  await whatsappService.sendTextMessage(from, reply);
  return { handled: true, status: 'cancelled', reply };
}

/**
 * Confirm accepted: move to the fulfillment choice (delivery/pickup).
 * If the client offers only ONE option, skip the buttons and proceed directly.
 */
async function advanceAfterConfirm(from, client, pending) {
  // An add-on inherits pickup/delivery (and the address) from the order it joins.
  if (pending.addon_to) {
    const original = await db.getOrderByShortReference(pending.addon_to, client.id, ['approved', 'in_progress']);
    if (original && String(original.customer_phone) === String(from)) {
      pending.fulfillment = original.order_type || 'pickup';
      pending.delivery_location = original.delivery_location || null;
      pending.customer_name = pending.customer_name || original.customer_name || null;
      return finalizeRestaurantOrder(from, client, pending);
    }
    pending.addon_to = null;
  }

  const offers = chooseFulfillment(client);

  if (offers.length === 0) {
    // Neither option offered — fall back to pickup so the order still completes.
    pending.fulfillment = 'pickup';
    return proceedToNameOrFinalize(from, client, pending);
  }

  if (offers.length === 1) {
    pending.fulfillment = offers[0];
    await db.setConversationState(from, STATE_AWAITING_FULFILLMENT, pending);
    return proceedAfterFulfillmentChoice({ from, client, pending });
  }

  // Both offered: hold and ask with buttons (text fallback also accepted).
  pending.fulfillment = null;
  await db.setConversationState(from, STATE_AWAITING_FULFILLMENT, pending);
  await whatsappService.sendFulfillmentPrompt(
    from,
    `How would you like to receive your order?`,
    { offers_delivery: true, offers_pickup: true }
  );
  return { handled: true, status: 'awaiting_fulfillment' };
}

/**
 * Delivery/Pickup stage: button reply OR text ('delivery'/'pickup'). Then
 * route to location (delivery) or straight to finalize (pickup).
 */
async function handleAwaitingFulfillment({ from, client, messageType, trimmedText, buttonReply, location, pending }) {
  const REPLY_NO_MATCH = `Please reply with "delivery" or "pickup".`;
  let choice = null;

  if (buttonReply && (buttonReply.id === 'delivery' || buttonReply.id === 'pickup')) {
    choice = buttonReply.id;
  } else if (buttonReply && (buttonReply.id === 'confirm_delivery' || buttonReply.id === 'confirm_pickup')) {
    choice = buttonReply.id === 'confirm_delivery' ? 'delivery' : 'pickup';
  } else if (trimmedText) {
    choice = detectFulfillmentChoice(trimmedText);
  }

  if (!choice) {
    // Stale-guard: only re-prompt if this step STILL expects the input right
    // now. If the same customer's conversation already moved past the
    // delivery/pickup step (e.g. their pickup selection was acked and the order
    // is placed / waiting on location), don't tell them to answer it again.
    const moved = await reDispatchIfStateMoved(
      { from, client, messageType, text: trimmedText, buttonReply, location },
      STATE_AWAITING_FULFILLMENT
    );
    if (moved) return moved;

    if (trimmedText) {
      const qaMenu = await db.getClientMenu(client.id);

      // Off-script text that is clearly about the ORDER ("add coke", "remove the
      // chicken", "make it 3"): change the held order — NEVER throw it away.
      // The customer is then taken back to the confirm step to re-confirm.
      if (!isMenuRequest(trimmedText) && !trimmedText.includes('?')) {
        // 1) Deterministic edits (utils/orderEdits).
        const edit = parseOrderEdit(trimmedText, pending.items || []);
        if (edit) return applyOrderEdit({ from, client, pending, edit });

        // 2) Menu items mentioned: ADD them to what is already held.
        let parsedAtStep = null;
        try { parsedAtStep = await aiService.parseRestaurantMenuOrder(trimmedText, qaMenu); } catch (e) { parsedAtStep = null; }
        const termsAtStep = parsedAtStep && Array.isArray(parsedAtStep.items) ? parsedAtStep.items : [];
        if (termsAtStep.some(t => t.outcome === 'matched')) {
          console.log(`➕ rest: order text at fulfillment step for ${from} — adding to the held order.`);
          const before = pending.items || [];
          const planned = planOrderItems(before, termsAtStep, qaMenu);
          pending.items = planned.items;
          pending.total_amount = recomputeTotal(planned.items);
          pending.fulfillment = null;
          if (planned.unresolved.length > 0) {
            pending.unresolved = planned.unresolved;
            pending.resolving_index = 0;
            await db.setConversationState(from, STATE_RESOLVING_ITEMS, pending);
            await askForUnresolved(from, client, qaMenu, pending);
          } else {
            const added = itemsDelta(before, planned.items).map(a => `${a.quantity}× ${a.product_name}`).join(', ');
            await db.setConversationState(from, STATE_AWAITING_CONFIRM, pending);
            await sendOrderPrompt(
              client, pending, from,
              `✅ ${added ? `Added ${added}.` : 'Updated your order.'}\n\n${whatsappService.buildRestaurantConfirmBody(pending)}`
            );
          }
          return { handled: true, status: 'modification_at_fulfillment' };
        }
      }

      // They typed their address instead of tapping "Delivery": that IS the
      // answer — take it as delivery to that address.
      const offeredNow = chooseFulfillment(client);
      if (offeredNow.includes('delivery') && looksLikeAddress(trimmedText)) {
        console.log(`📍 rest: ${from} typed an address at the fulfillment step — treating as DELIVERY.`);
        pending.fulfillment = 'delivery';
        pending.delivery_location = trimmedText;
        return proceedToNameOrFinalize(from, client, pending);
      }

      const answered = await tryAnswerQuestion(from, client, trimmedText, qaMenu);
      const offered = chooseFulfillment(client);
      await whatsappService.sendFulfillmentPrompt(
        from,
        answered
          ? `How would you like to receive your order?`
          : `I'm not sure about that one, but I can get your order moving! How would you like to receive it?`,
        { offers_delivery: offered.includes('delivery'), offers_pickup: offered.includes('pickup') }
      );
      return { handled: true, status: answered ? 'answered_question_at_fulfillment' : 're_prompt_fulfillment' };
    }

    await whatsappService.sendTextMessage(from, REPLY_NO_MATCH);
    return { handled: true, status: 're_prompt_fulfillment', reply: REPLY_NO_MATCH };
  }

  // Guard: the choice must actually be offered (a rogue button id / text).
  const offers = chooseFulfillment(client);
  if (!offers.includes(choice)) {
    const moved = await reDispatchIfStateMoved(
      { from, client, messageType, text: trimmedText, buttonReply, location },
      STATE_AWAITING_FULFILLMENT
    );
    if (moved) return moved;

    await whatsappService.sendTextMessage(from, REPLY_NO_MATCH);
    return { handled: true, status: 're_prompt_fulfillment', reply: REPLY_NO_MATCH };
  }

  console.log(`🛵 ${from} chose ${choice.toUpperCase()} (${messageType}); advancing past ${STATE_AWAITING_FULFILLMENT}.`);
  pending.fulfillment = choice;
  return proceedAfterFulfillmentChoice({ from, client, pending });
}

/**
 * After the fulfillment choice: delivery asks for an address/pin, pickup goes
 * straight to finalize. (Fulfillment+location complete -> kitchen + ETA.)
 */
async function proceedAfterFulfillmentChoice({ from, client, pending }) {
  if (pending.fulfillment === 'delivery') {
    console.log(`🚚 ${from}: delivery selected → state ${STATE_AWAITING_LOCATION}.`);
    await db.setConversationState(from, STATE_AWAITING_LOCATION, pending);
    const reply = `📍 Please send your delivery location — either attach your location pin, or type your address (e.g. "No 12, Awolowo Road, Ikoyi").`;
    await whatsappService.sendLocationRequest(from, reply);
    return { handled: true, status: 'awaiting_location', reply };
  }

  return proceedToNameOrFinalize(from, client, pending);
}

/**
 * Delivery location stage: a shared location pin OR a typed text address is
 * sufficient. If only a pin arrives (no address/name on it), ask once for a
 * landmark or house number before proceeding.
 */
async function handleAwaitingLocation({ from, client, messageType, trimmedText, location, pending }) {
  const REPLY_NO_MATCH = `Please send your address as text or share your location pin.`;

  // A question here ("how long will delivery take?") is NOT an address.
  if (messageType !== 'location' && await answerIfQuestionAtFreeTextStep(
    from, client, trimmedText, `Please send your delivery address as text, or share your location pin 📍`
  )) {
    return { handled: true, status: 'answered_question_at_location' };
  }

  // Typed text address -> sufficient, proceed.
  if (messageType !== 'location' && trimmedText && messageType !== 'interactive') {
    pending.delivery_location = trimmedText;
    return proceedToNameOrFinalize(from, client, pending);
  }

  // Location pin.
  if (messageType === 'location' && location) {
    const hasDescriptive = (location.name && String(location.name).trim()) || (location.address && String(location.address).trim());
    pending.location_pin = {
      latitude: location.latitude || null,
      longitude: location.longitude || null,
      name: location.name || null,
      address: location.address || null
    };
    if (hasDescriptive) {
      pending.delivery_location = [location.name, location.address].filter(Boolean).join(', ');
    } else {
      // Pin only (bare lat/lng) -> ask once for a landmark/house number.
      pending.delivery_location = `Pin: ${location.latitude},${location.longitude}`;
      await db.setConversationState(from, STATE_AWAITING_LANDMARK, pending);
      const reply = `📍 We have your pin! Please add a landmark or house number so the rider can find you easily.`;
      await whatsappService.sendTextMessage(from, reply);
      return { handled: true, status: 'awaiting_landmark', reply };
    }
    return proceedToNameOrFinalize(from, client, pending);
  }

  const moved = await reDispatchIfStateMoved(
    { from, client, messageType, text: trimmedText, buttonReply: null, location },
    STATE_AWAITING_LOCATION
  );
  if (moved) return moved;

  await whatsappService.sendTextMessage(from, REPLY_NO_MATCH);
  return { handled: true, status: 're_prompt_location', reply: REPLY_NO_MATCH };
}

/**
 * Landmark follow-up (after a bare pin): any text is taken as the landmark;
 * a second pin is accepted outright.
 */
async function handleAwaitingLandmark({ from, client, messageType, trimmedText, location, pending }) {
  if (messageType === 'location' && location) {
    pending.delivery_location =
      (location.name || location.address)
        ? [location.name, location.address].filter(Boolean).join(', ')
        : `Pin: ${location.latitude},${location.longitude}`;
    return proceedToNameOrFinalize(from, client, pending);
  }

  if (await answerIfQuestionAtFreeTextStep(
    from, client, trimmedText, `Please send a landmark or house number so the rider can find you.`
  )) {
    return { handled: true, status: 'answered_question_at_landmark' };
  }

  if (trimmedText) {
    pending.delivery_location = pending.delivery_location
      ? `${pending.delivery_location} — ${trimmedText}`
      : trimmedText;
    return proceedToNameOrFinalize(from, client, pending);
  }

  const moved = await reDispatchIfStateMoved(
    { from, client, messageType, text: trimmedText, buttonReply: null, location },
    STATE_AWAITING_LANDMARK
  );
  if (moved) return moved;

  const reply = `Please send a landmark or house number for the delivery.`;
  await whatsappService.sendTextMessage(from, reply);
  return { handled: true, status: 're_prompt_landmark', reply };
}


// ---------------------------------------------------------------------------
// Customer name step
// ---------------------------------------------------------------------------

const CHANGE_NAME_RE = /^\s*(please\s+)?(change|update|edit|correct)\s+(my\s+)?name\s*[.!]*\s*$/i;
const NAME_YES_RE = /^\s*(yes|y|yeah|yep|yup|ok|okay|correct|right|sure|that'?s right|that is right)\s*[.!]*\s*$/i;
const NAME_NO_RE = /^\s*(no|nope|n|change|wrong)\s*[.!]*\s*$/i;
const MAX_NAME_LENGTH = 30;

/**
 * Clean a name for use on a kitchen ticket: keep letters (any alphabet),
 * spaces, apostrophes, dots and hyphens; drop emojis, digits and symbols.
 */
function sanitizeName(raw) {
  let s = String(raw || '').normalize('NFKC');
  s = s.replace(/[^\p{L}\p{M}\s'.\-]/gu, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > MAX_NAME_LENGTH) s = s.slice(0, MAX_NAME_LENGTH).trim();
  return s;
}

/** A usable name has at least 2 letters and at most 4 words. */
// Words that are commands, greetings or order talk — never a customer's name.
const NOT_A_NAME_WORDS = new Set([
  'hi', 'hello', 'hey', 'hiya', 'menu', 'yes', 'yep', 'no', 'nope', 'ok', 'okay', 'cancel', 'help',
  'order', 'orders', 'dashboard', 'ready', 'price', 'info', 'out', 'pickup', 'pick', 'delivery', 'deliver',
  'thanks', 'thank', 'please', 'pls', 'abeg', 'good', 'morning', 'afternoon', 'evening', 'confirm',
  'what', 'how', 'when', 'where', 'why', 'who', 'which', 'add', 'remove', 'want', 'give'
]);

/** True when the typed "name" is really a command, greeting, or a dish from the menu. */
function looksLikeNotAName(typed, menu) {
  const tokens = String(typed || '').toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  if (tokens.length === 0) return true;
  if (tokens.some(t => NOT_A_NAME_WORDS.has(t))) return true;
  const dishWords = new Set();
  for (const m of menu || []) {
    for (const w of String(m.name || '').toLowerCase().split(/[^\p{L}]+/u)) if (w.length >= 3) dishWords.add(w);
  }
  return tokens.some(t => t.length >= 3 && dishWords.has(t));
}

function isPlausibleName(name) {
  if (!name) return false;
  const letters = (name.match(/\p{L}/gu) || []).length;
  const words = name.split(' ').filter(Boolean).length;
  return letters >= 2 && words <= 4;
}

/**
 * Gate in front of finalize. Returning customers (name saved for this
 * restaurant) skip straight through. New customers are asked once: a tap on
 * "Yes" when their WhatsApp profile name is usable, otherwise a typed name.
 */
async function proceedToNameOrFinalize(from, client, pending) {
  if (pending.customer_name) {
    return finalizeRestaurantOrder(from, client, pending);
  }

  let saved = null;
  try { saved = await db.getCustomerName(client.id, from); } catch (e) { saved = null; }
  if (saved) {
    console.log(`👤 rest: returning customer ${from} → "${saved}" (no name prompt).`);
    pending.customer_name = saved;
    return finalizeRestaurantOrder(from, client, pending);
  }

  // New customer: use the WhatsApp profile name (it arrives free with every
  // message) instead of asking. No usable profile name -> the order simply goes
  // through without a name (the ticket shows "Not given"); "change name" still works.
  const cleaned = sanitizeName(pending.profile_name);
  let menuForNameCheck = [];
  try { menuForNameCheck = await db.getClientMenu(client.id); } catch (e) { /* skip dish check */ }
  if (isPlausibleName(cleaned) && !looksLikeNotAName(cleaned, menuForNameCheck)) {
    pending.customer_name = cleaned;
    pending.name_from_profile = true; // not saved: the profile name is re-read each time
    console.log(`👤 rest: ${from} → profile name "${cleaned}" (no name prompt).`);
  } else {
    console.log(`👤 rest: ${from} has no usable profile name — continuing without a name.`);
  }
  return finalizeRestaurantOrder(from, client, pending);
}

/**
 * Name step. Accepts the Yes/Change buttons, "yes"/"no" text, or a typed
 * name. In name_only mode ("change name" command) it just saves the name.
 */
async function handleAwaitingName({ from, client, messageType, trimmedText, buttonReply, pending, messageId }) {
  const candidate = pending.name_candidate || null;
  const askAgain = async (prefix) => {
    if (candidate) {
      await whatsappService.sendNamePrompt(from, candidate);
    } else {
      await whatsappService.sendTextMessage(from, `${prefix}What name should I put this order under? (for example: Amaka)`);
    }
    return { handled: true, status: 're_prompt_name' };
  };

  // Late/duplicate taps on earlier buttons (a double-tap on Pickup, say).
  if (buttonReply && !['name_yes', 'name_change'].includes(buttonReply.id)) {
    return { handled: true, status: 'ignored_stale_button' };
  }

  let name = null;

  if (buttonReply && buttonReply.id === 'name_yes' && candidate) {
    name = candidate;
  } else if (buttonReply && buttonReply.id === 'name_change') {
    pending.name_candidate = null;
    await db.setConversationState(from, STATE_AWAITING_NAME, pending);
    await whatsappService.sendTextMessage(from, `No problem — what name should I put it under? (for example: Amaka)`);
    return { handled: true, status: 'awaiting_name_typed' };
  } else if (trimmedText) {
    if (candidate && NAME_YES_RE.test(trimmedText)) {
      name = candidate;
    } else if (candidate && NAME_NO_RE.test(trimmedText)) {
      pending.name_candidate = null;
      await db.setConversationState(from, STATE_AWAITING_NAME, pending);
      await whatsappService.sendTextMessage(from, `No problem — what name should I put it under? (for example: Amaka)`);
      return { handled: true, status: 'awaiting_name_typed' };
    } else {
      // A genuine question (not a short name like "Will") is answered, then re-asked.
      const wordCount = trimmedText.split(/\s+/).length;
      if (trimmedText.includes('?') || (wordCount >= 3 && looksLikeQuestion(trimmedText))) {
        const menu = await db.getClientMenu(client.id);
        const answered = await tryAnswerQuestion(from, client, trimmedText, menu);
        await whatsappService.sendTextMessage(
          from,
          (answered ? '' : `I'm not sure about that one. `) +
          (candidate ? `Should I put your order under *${candidate}*? Tap Yes, or type another name.` : `What name should I put this order under?`)
        );
        return { handled: true, status: 'answered_question_at_name' };
      }

      const typed = sanitizeName(trimmedText);
      let menuForNameCheck = [];
      try { menuForNameCheck = await db.getClientMenu(client.id); } catch (e) { /* skip dish check */ }
      if (trimmedText.length <= 40 && isPlausibleName(typed) && !looksLikeNotAName(typed, menuForNameCheck)) {
        name = typed;
      } else {
        return askAgain(`That doesn't look like a name. `);
      }
    }
  } else {
    return askAgain('');
  }

  // "change name" command: just save and confirm.
  if (pending.name_only) {
    await db.saveCustomerName(client.id, from, name);
    await db.clearConversationState(from);
    if (!(await reactTo(from, messageId, '✅'))) {
      await whatsappService.sendTextMessage(from, `Done ✅ I'll use *${name}* for your orders.`);
    }
    return { handled: true, status: 'name_changed' };
  }

  pending.customer_name = name;
  pending.name_candidate = null;
  console.log(`👤 rest: ${from} → name "${name}".`);
  return finalizeRestaurantOrder(from, client, pending);
}

module.exports = {
  handleRestaurantMessage,
  markOrderReady,
  cancelOrderByRestaurant,
  alertDeliveryFailure,
  retryTicketAsTemplate,
  processMerchantCommand,
  isRestaurantOpsSender,
  chooseFulfillment,
  computeEtaRange,
  BASE_PREP_MINUTES,
  PER_ORDER_MINUTES,
  STATE_AWAITING_CONFIRM,
  STATE_AWAITING_FULFILLMENT,
  STATE_AWAITING_LOCATION,
  STATE_AWAITING_LANDMARK,
  STATE_RESOLVING_ITEMS,
  STATE_AWAITING_NAME,
  sanitizeName,
  looksLikeNotAName,
  isPlausibleName,
  planOrderItems,
  matchResolutionReply,
  consolidateItem
};