-- Retryable webhook processing state (WhatsApp legacy rows stay completed).
ALTER TABLE processed_messages
  ALTER COLUMN processed_at DROP NOT NULL;

ALTER TABLE processed_messages
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'completed',
  ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_error TEXT;

UPDATE processed_messages SET status = 'completed' WHERE status IS NULL;

ALTER TABLE processed_messages
  DROP CONSTRAINT IF EXISTS processed_messages_status_check;
ALTER TABLE processed_messages
  ADD CONSTRAINT processed_messages_status_check
  CHECK (status IN ('processing', 'completed', 'failed'));

CREATE INDEX IF NOT EXISTS idx_processed_messages_status_started
  ON processed_messages (status, processing_started_at);
