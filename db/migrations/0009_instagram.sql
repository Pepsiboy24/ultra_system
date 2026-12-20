-- Instagram ordering channel.
-- Each restaurant that takes orders on Instagram gets its own Instagram
-- professional account id (the "IG user id", NOT the @handle) and an access
-- token for sending replies from that account.
ALTER TABLE clients ADD COLUMN IF NOT EXISTS instagram_account_id TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS instagram_access_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_instagram_account_id
  ON clients (instagram_account_id) WHERE instagram_account_id IS NOT NULL;
