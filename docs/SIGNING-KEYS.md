# Signing key rotation and withdrawal

The server applies migrations 0025 and 0026 itself when the new release starts. Drain old replicas before the first
rotation. Old servers cannot interpret pending or withdrawn keys. Make an encrypted backup first. Verify
that a nonempty signing key table has exactly one active signer and the original encryption key is available.
An empty table bootstraps its first signer automatically.

* Use `POST /v1/instance/signing_keys/rotate` with the admin API or `rotateSigningKey()`.
  The response describes a **pending** key (`active: false`, `activate_at` in epoch milliseconds).
  Repeated requests before activation return the same key. Verify its public fields on `/oauth/jwks`,
  `/.well-known/jwks.json` and `/v1/jwks`. No private key is returned by these routes.
* The next signing or key lookup after 16 minutes activates it under a database lock. This covers the
  five-minute HTTP cache, the default ten-minute SDK cache and one minute of margin. Update any pinned
  PEM files and check custom proxy or client cache times before rotating.
* Retirement clears the old encrypted private key from the live row. Public keys remain through the
  longest reserved token lifetime plus 60 seconds of skew, with up to an hour of extra retention to avoid
  updating the row for every signature. ID tokens also reserve 30 days for logout hints. Custom template
  keys have their own lifecycle. Keys predating the migration have unknown expiry. Keep their public
  keys until you have inventoried old tokens and can explicitly withdraw them.
* For emergency withdrawal use `POST /v1/instance/signing_keys/{kid}/revoke` or `revokeSigningKey(kid)`.
  This immediately invalidates the key for local verification. Withdrawing the active signer promotes
  the staged key immediately or generates a new one. Expect temporary failures in external verifiers.
  Purge downstream caches, replace pinned PEMs and restart any idle replicas to clear in-memory copies.
  The Node SDK allows one extra minute of stale keys on fetch failure. Database backups and WAL follow
  your infrastructure retention policy. Never restore a withdrawn key from an older backup.
