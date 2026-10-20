# Owner dashboard (WhatsApp Flow) — Stage 1 setup

Stage 1 proves the pipeline: the owner types `DASHBOARD` (or taps it in the menu),
taps **Open dashboard**, and sees today's order counts, loaded live from your database.
Replace `<WORKER_URL>` with your Worker's address (the one used for the webhook).

## 1. Make the key pair (once)
```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out flows_private.pem
openssl rsa -pubout -in flows_private.pem -out flows_public.pem
head -1 flows_private.pem        # must print: -----BEGIN PRIVATE KEY-----
```
If it says `BEGIN RSA PRIVATE KEY`, convert it:
`openssl pkcs8 -topk8 -inform PEM -outform PEM -nocrypt -in flows_private.pem -out flows_private_pkcs8.pem`
and use that file below. **Never commit or paste the private key anywhere** (`*.pem` is in `.gitignore`).

## 2. Give the Worker its secrets
```bash
cat flows_private.pem | npx wrangler secret put FLOWS_PRIVATE_KEY
openssl rand -hex 32 | npx wrangler secret put FLOWS_TOKEN_SECRET
# META_APP_SECRET should already be set (webhook signature check) — Flow requests are signed with the same app secret.
```

## 3. Deploy and check the endpoint is reachable
```bash
npx wrangler deploy
curl https://<WORKER_URL>/api/flows/endpoint      # prints: Flows endpoint is up.
```

## 4. Register the PUBLIC key on the WhatsApp number that sends the Flow
```bash
curl -X POST "https://graph.facebook.com/v25.0/<PHONE_NUMBER_ID>/whatsapp_business_encryption" \
  -H "Authorization: Bearer <WHATSAPP_ACCESS_TOKEN>" \
  --data-urlencode "business_public_key@flows_public.pem"
# check it:
curl "https://graph.facebook.com/v25.0/<PHONE_NUMBER_ID>/whatsapp_business_encryption" \
  -H "Authorization: Bearer <WHATSAPP_ACCESS_TOKEN>"
# expect "business_public_key_signature_status": "VALID"
```
One key per phone number. If this call errors on the Meta **test** number, tell me the exact error —
that decides whether we need a real number to test Flows.

## 5. Create the Flow in WhatsApp Manager
1. WhatsApp Manager → **Flows** → **Create flow** (any name, e.g. "Owner dashboard", category "Other").
2. Open the JSON editor, replace everything with the contents of `flows/dashboard_stage1.json`.
   If it complains about the version (7.3), change `"version"` to `7.2` or `7.1` and tell me.
3. Use **Edit flow / Add endpoint**: endpoint URL `https://<WORKER_URL>/api/flows/endpoint`, and connect your Meta app.
4. **Preview** it (pick your sender number, any flow token). Expect "Link expired" in the preview —
   that is correct, because the preview token isn't one of ours. The real test is step 7.
5. Note the **Flow ID** (shown on the flow's page).

## 6. Tell the bot the Flow ID
```bash
echo "<FLOW_ID>" | npx wrangler secret put FLOWS_DASHBOARD_FLOW_ID
npx wrangler deploy
```
Leave `FLOWS_MODE` unset while testing: the bot sends the **draft** version (the owner sees a draft banner).

## 7. Test on your phone
1. From the restaurant's `operations_contact_phone`, send the bot: `DASHBOARD`
   (or `hi` and tap **Open dashboard** in the menu).
2. Tap **Open dashboard**. You should see the restaurant name and "N orders today".
3. Place a test order as a customer, then tap the button in the chat again — the count should go up.
4. Watch `npx wrangler tail` while testing; Flow lines start with 🧩 / 🔐 / 🚫.

## 8. Publish
In Flow Builder click **Publish**, then:
```bash
echo "published" | npx wrangler secret put FLOWS_MODE
npx wrangler deploy
```
(Published Flows can't be edited — changes go in a new draft/version, and a new Flow ID if needed.)

## If something goes wrong
| You see | Likely cause |
|---|---|
| "Something went wrong" when opening | Endpoint URL wrong/unreachable, key not registered (step 4), or `FLOWS_PRIVATE_KEY` isn't PKCS#8 |
| `🔐 Flow endpoint: Could not decrypt` in logs | Registered public key doesn't match the private key in the Worker — redo steps 1, 2, 4 together |
| `🚫 invalid X-Hub-Signature-256` | `META_APP_SECRET` is not the secret of the app connected to the Flow |
| "This dashboard link has expired" | Token older than 2 hours, or opened from the Builder preview — type `DASHBOARD` again |
| `DASHBOARD` replies "isn't set up yet" | One of `FLOWS_DASHBOARD_FLOW_ID`, `FLOWS_TOKEN_SECRET`, `FLOWS_PRIVATE_KEY` is missing |
| Send fails with a mode/draft error | Flow already published but `FLOWS_MODE` isn't `published` (or the reverse) |

Offline self-check (no network, throwaway keys): `node scripts/test_flows.js`
