-- An operator who creates an account with a password can require the user to
-- replace it: the next sign-in stops at `needs_new_password` until they do.
-- Every write of `password_hash` by the user clears the flag.
ALTER TABLE users
    ADD COLUMN password_reset_required boolean NOT NULL DEFAULT false;
