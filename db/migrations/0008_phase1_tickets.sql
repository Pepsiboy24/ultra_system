-- Phase 1 (fewer billable messages): window-aware kitchen tickets.
-- Safe to run more than once. Without this migration the bot still works:
-- tickets simply keep going out as templates, exactly as before.

-- When each restaurant staff phone last messaged the bot. Meta's 24h service
-- window is open for 24h after that, so a normal (free) ticket can be sent.
CREATE TABLE IF NOT EXISTS contact_windows (
    phone           TEXT PRIMARY KEY,
    last_inbound_at TIMESTAMPTZ NOT NULL
);

-- Free-form tickets that were sent, so a later "131047" failure (window had
-- closed) can re-send the same ticket as a template, once.
CREATE TABLE IF NOT EXISTS ticket_sends (
    message_id  TEXT PRIMARY KEY,
    phone       TEXT NOT NULL,
    short_id    TEXT NOT NULL,
    client_id   UUID,
    v2_params   JSONB,
    old_params  JSONB,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    retried_at  TIMESTAMPTZ
);



-- Backend-only tables: switch on row-level security with no policies, so only
-- the service key (the Worker) can read or write them.
ALTER TABLE contact_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_sends   ENABLE ROW LEVEL SECURITY;
