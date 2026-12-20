/**
 * Instagram Webhook Controller
 *
 * - GET  /api/instagram : Meta webhook verification handshake.
 * - POST /api/instagram : incoming Instagram DMs. Each message is converted to
 *   the same input the WhatsApp restaurant flow takes, so ordering behaves the
 *   same. Kitchen tickets still go out over WhatsApp (restaurantService).
 */

const express = require('express');
const router = express.Router();
const db = require('../config/db');
const restaurantService = require('../services/restaurantService');
const instagramService = require('../services/instagramService');

const RATE_LIMIT_MAX = Number(process.env.MAX_MESSAGES_PER_MINUTE) || 20;
const rateBuckets = new Map();
function isRateLimited(id) {
  const now = Date.now();
  const recent = (rateBuckets.get(id) || []).filter(t => now - t < 60000);
  recent.push(now);
  rateBuckets.set(id, recent);
  return recent.length > RATE_LIMIT_MAX;
}

router.get('/', (req, res) => {
  const token = process.env.INSTAGRAM_VERIFY_TOKEN || process.env.WHATSAPP_VERIFY_TOKEN || 'your-whatsapp-verify-token';
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === token) {
    console.log('✅ Instagram Webhook Verified Successfully.');
    return res.status(200).send(req.query['hub.challenge']);
  }
  console.warn('❌ Instagram Webhook Verification Failed: Verify Token Mismatch.');
  return res.sendStatus(403);
});

async function handleEvent(ev, entryId) {
  if (!ev || !ev.sender || !ev.sender.id) return { status: 'ignored_no_sender' };
  if (ev.message && ev.message.is_echo) return { status: 'ignored_echo' };

  const quick = ev.message && ev.message.quick_reply;
  const postback = ev.postback;
  const text = ev.message && typeof ev.message.text === 'string' ? ev.message.text : null;
  if (!ev.message && !postback) return { status: 'ignored_not_a_message' }; // read receipts, reactions...

  const accountId = (ev.recipient && ev.recipient.id) || entryId;
  const igsid = ev.sender.id;
  const from = instagramService.makeId(accountId, igsid);

  const mid = ev.message && ev.message.mid;
  if (isRateLimited(from)) return { status: 'rate_limited' };

  const client = await db.getClientByInstagramId(accountId);
  if (!client) {
    console.warn(`⚠️ Instagram message for account ${accountId} matched NO client (set clients.instagram_account_id).`);
    return { status: 'no_client' };
  }
  // Claim only after tenant resolution/rate limiting. A failed handler is
  // released for Meta retry; a completed event is safely deduplicated.
  if (mid && !(await db.claimMessageProcessing(mid))) {
    return { status: 'duplicate_message_skipped' };
  }

  try {
    if (client.business_category !== 'restaurant') {
      await instagramService.sendText(from, 'Ordering on Instagram is not available for this business yet. Please message us on WhatsApp.');
      if (mid) await db.completeMessageProcessing(mid);
      return { status: 'category_not_supported' };
    }

    let buttonReply = null;
    if (quick && quick.payload) buttonReply = { id: quick.payload, title: text || quick.payload };
    else if (postback && postback.payload) buttonReply = { id: postback.payload, title: postback.title || postback.payload };

    if (!buttonReply && (!text || !text.trim())) {
      await instagramService.sendText(from, 'Please type your order as a text message, for example: 2 jollof rice and 1 zobo.');
      if (mid) await db.completeMessageProcessing(mid);
      return { status: 'non_text_message' };
    }

    console.log(`📸 INSTAGRAM MESSAGE from ${igsid} -> ${client.business_name}: "${text || buttonReply.id}"`);
    const conversation = await db.getConversationState(from);
    const result = await restaurantService.handleRestaurantMessage({
      from,
      client,
      conversation,
      messageType: buttonReply ? 'interactive' : 'text',
      text,
      buttonReply,
      location: null,
      profileName: null, // Instagram does not send a profile name; the bot asks for one
      messageId: mid
    });
    if (mid) await db.completeMessageProcessing(mid);
    return { status: result.status };
  } catch (error) {
    if (mid) await db.failMessageProcessing(mid, error);
    throw error;
  }
}

router.post('/', async (req, res) => {
  try {
    const body = req.body || {};
    if (body.object && body.object !== 'instagram') {
      return res.status(200).json({ success: true, status: 'ignored_not_instagram' });
    }
    const statuses = [];
    for (const entry of body.entry || []) {
      for (const ev of entry.messaging || []) {
        try {
          statuses.push((await handleEvent(ev, entry.id)).status);
        } catch (err) {
          console.error(`❌ Instagram event failed: ${err.stack || err.message}`);
          statuses.push('error');
        }
      }
    }
    const hasFailure = statuses.includes('error');
    // Meta retries non-2xx deliveries. Completed events in a mixed batch are
    // deduplicated on retry; only failed claims are processed again.
    return res.status(hasFailure ? 500 : 200).json({ success: !hasFailure, statuses });
  } catch (err) {
    console.error(`❌ Instagram webhook error: ${err.message}`);
    return res.status(500).json({ success: false });
  }
});

module.exports = router;
module.exports.handleEvent = handleEvent;
