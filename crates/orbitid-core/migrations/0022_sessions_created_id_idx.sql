-- no-transaction
-- Stable newest-first pagination and bounded overview lookups.
CREATE INDEX CONCURRENTLY IF NOT EXISTS sessions_created_id_idx
    ON sessions (created_at DESC, id DESC);
