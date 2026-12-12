-- no-transaction
-- Stable newest-first pagination and bounded overview lookups.
CREATE INDEX CONCURRENTLY IF NOT EXISTS users_created_id_idx
    ON users (created_at DESC, id DESC);
