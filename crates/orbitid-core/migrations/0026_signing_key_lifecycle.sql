-- Older releases could reactivate the latest signer without clearing its
-- previous rotation timestamp. Preserve the signer and its unknown expiry.
UPDATE signing_keys SET rotated_at = NULL WHERE active AND rotated_at IS NOT NULL;

-- Times are epoch milliseconds. A NULL retention bound means that pre-upgrade
-- tokens may still be in use. Only explicit withdrawal can remove those keys.
ALTER TABLE signing_keys
    ADD COLUMN activate_at bigint,
    ADD COLUMN retire_at bigint,
    ADD COLUMN revoked_at bigint,
    ADD COLUMN retain_until bigint,
    ADD CONSTRAINT signing_keys_active_state CHECK
        (NOT active OR (activate_at IS NULL AND retire_at IS NULL AND revoked_at IS NULL AND rotated_at IS NULL)),
    ADD CONSTRAINT signing_keys_staged_state CHECK
        (activate_at IS NULL OR (retire_at IS NULL AND revoked_at IS NULL AND rotated_at IS NULL));

CREATE UNIQUE INDEX signing_keys_one_active ON signing_keys (active) WHERE active;
CREATE UNIQUE INDEX signing_keys_one_staged ON signing_keys ((true)) WHERE activate_at IS NOT NULL;
