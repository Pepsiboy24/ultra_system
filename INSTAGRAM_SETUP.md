# Instagram ordering — setup

Customers DM the restaurant's Instagram account; the bot runs the same order flow
as WhatsApp. Kitchen tickets, "Mark ready" and staff commands stay on WhatsApp.

## 1. Files in this patch
New:      src/services/instagramService.js, src/controllers/instagramController.js,
          db/migrations/0009_instagram.sql
Modified: src/app.js (mounts /api/instagram), src/config/db.js (getClientByInstagramId),
          src/services/whatsappService.js (send functions route ids starting "ig:" to Instagram)

## 2. Database
Run db/migrations/0009_instagram.sql in the Supabase SQL editor, then link the restaurant:

    UPDATE clients
    SET instagram_account_id = 'THE_IG_ACCOUNT_ID',
        instagram_access_token = 'THE_IG_ACCESS_TOKEN'
    WHERE id = '2f983732-6164-4b5a-ae97-9a86caf94135'
    RETURNING id, business_name, instagram_account_id;

instagram_account_id is the numeric Instagram professional account id (not the @handle).

## 3. Meta setup
1. Instagram account must be Professional (Business/Creator).
2. In your Meta app add the Instagram product (Instagram API with Instagram Login).
3. Webhook callback URL:  https://<your-host>/api/instagram
   Verify token: INSTAGRAM_VERIFY_TOKEN (falls back to WHATSAPP_VERIFY_TOKEN). Subscribe to "messages".
4. Generate the account's access token and put it in clients.instagram_access_token
   (or INSTAGRAM_ACCESS_TOKEN env var as a single-account fallback).
5. In development mode only people with a role on the app can message the bot.
   Real customers need the messaging permission approved via Meta App Review.

Optional env vars: INSTAGRAM_VERIFY_TOKEN, INSTAGRAM_ACCESS_TOKEN,
INSTAGRAM_GRAPH_HOST (default https://graph.instagram.com), INSTAGRAM_GRAPH_VERSION (default v21.0).
Check Meta's current Instagram messaging docs: endpoint/version/permission names change.

## 4. Known differences
- Customers have no phone number here: they are stored as ig:<account>:<igsid>.
- No location pins: customers type their delivery address.
- Instagram gives no profile name, so no name suggestion.
- Buttons are quick replies (max 20 chars); no WhatsApp templates/Flows.
- Messaging window is 24h from the customer's last message.
