# Reliability and diagnostics update

## Instagram webhook retries

Apply `db/migrations/0010_retryable_webhook_processing.sql` before deploying the new code. Existing rows are backfilled as `completed`, preserving the old WhatsApp deduplication behavior. Instagram messages are now claimed as `processing`, marked `completed` only after the shared restaurant handler returns, and marked `failed` if it throws. A failed event returns HTTP 500 so Meta can retry it; completed events in a retried batch are deduplicated. A processing claim older than five minutes can be reclaimed.

This is a retryable delivery mechanism, not a guarantee of exactly-once side effects. If a process crashes after creating an order but before marking the message completed, a retry could still repeat part of the work. For strict exactly-once order creation, the order write should also carry a unique source message id and a database uniqueness constraint in a later hardening pass.

## Parser diagnostics

Set `ORDER_DEBUG_LOGS=true` temporarily in the local environment or Worker secrets. The `ORDER_PARSE_DIAGNOSTICS` line includes raw parser items, normalized/final items, menu count, duration, and ranked fuzzy candidate scores. These logs can contain customer-entered food terms; disable after troubleshooting and apply your normal log-retention controls.

## Local Instagram fixture

`db/mock_db.json` now includes a clearly labelled LOCAL TEST FIXTURE for Ngozi's Kitchen, a synthetic Instagram account id, and Chicken Shawarma. The price is a placeholder test value (NGN 2,500), not verified restaurant pricing. There is deliberately no Instagram access token, so this fixture cannot send real Instagram replies. Never copy this fixture into production Supabase.

## Tests

Run `npm test`. The suite uses Node's built-in test runner and requires no external test framework.

## Production menu verification

The production menu is not included in the project archive. Run the following read-only SQL in the Supabase SQL Editor to inspect the actual production records:

```sql
SELECT c.id, c.business_name, c.business_category, c.instagram_account_id,
       p.id AS product_id, p.name AS menu_item, p.price, p.is_available
FROM clients c
LEFT JOIN products p ON p.client_id = c.id
WHERE c.business_name ILIKE '%Ngozi%Kitchen%'
ORDER BY p.name;
```

Verify the returned client and product rows before making any production menu changes. Confirm the `instagram_account_id` matches the Instagram professional account ID in the webhook recipient field, and confirm `instagram_access_token` is stored securely. Do not paste service-role keys or access tokens into chat.
