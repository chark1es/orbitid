# OrbitID test site

A server-rendered TanStack Start test console for a running OrbitID instance. It reads the instance's public environment from the publishable key and renders what that instance supports: sign-in and sign-up, account, organizations, API keys, waitlist, a session inspector, route protection, webhooks, and seed data.

This site is not for production. It exposes the Backend API actions it is configured for and stores webhook events in server memory.

## Start

Run these from the repository root.

```bash
# 1. Start the Rust server against Postgres. It prints the public URL and publishable key,
#    never the secret key.
export ORBITID_DATABASE_URL=postgres://user:password@localhost:5432/orbitid
export ORBITID_ENCRYPTION_KEY="$(openssl rand -base64 32)"
cargo run -p orbitid-server -- start

# 2. Create the environment file.
cp playground/.env.example playground/.env.local

# 3. In another terminal, retrieve the keys explicitly for the same environment.
cargo run -q -p orbitid-server -- keys
# Put the keys in playground/.env.local, then start the test site.
bun run --filter orbitid-playground dev
```

Open http://localhost:3300. The instance's cross-site session cookie is scoped to `localhost`, so the IP form looks signed out.

The publishable key carries the Frontend API URL, so `ORBITID_API_URL` is optional. When the key is missing or the server does not answer, the Setup page shows the variables to set and the commands above.

## Environment

| Variable | Required | Purpose |
| --- | --- | --- |
| `VITE_ORBITID_PUBLISHABLE_KEY` | yes | Frontend API key. Its decoded host is the instance URL. |
| `ORBITID_SECRET_KEY` | no | Backend API key. Unlocks seed data, webhook endpoint registration and deliveries, session and provider settings in the matrix, and the OAuth application used by the device flow. |
| `ORBITID_API_URL` | no | Overrides the server API host decoded from the key. |
| `VITE_ORBITID_API_URL` | no | Public API URL override for the SDK. |
| `ORBITID_WEBHOOK_SECRET` | no | Endpoint secret used by the webhook receiver. Without it, register the receiver on the Webhooks page or paste the secret there. |
| `VITE_ORBITID_SIGN_IN_URL` | no | Defaults to `/sign-in`. |
| `VITE_ORBITID_SIGN_UP_URL` | no | Defaults to `/sign-up`. |

`playground/.env.local` is gitignored. The test site never writes keys to disk.

When upgrading from Next.js, rename each `NEXT_PUBLIC_ORBITID_*` variable to `VITE_ORBITID_*` in `playground/.env.local`. For example, change `NEXT_PUBLIC_ORBITID_PUBLISHABLE_KEY` to `VITE_ORBITID_PUBLISHABLE_KEY`. Setup flags old names that still need to be changed.

Vite includes public `VITE_*` values in the browser bundle. Restart the dev server or rebuild after changing them. Keep secrets unprefixed. Both Vite development and the built Nitro server read server variables from `.env.local` at startup.

## Pages

| Page | What it exercises |
| --- | --- |
| `/` | Connection state and a feature matrix built from `GET /v1/client/environment`, plus mail, OIDC provider, trusted-device, guest and handshake rows read with the secret key. Social providers start a real sign-in. |
| `/sign-in`, `/sign-up` | Prebuilt `SignIn` and `SignUp` with path routing. Operator-minted sign-in links are not supported. |
| `/guest` | `signUp.createAnonymous()` makes a guest session, `useUser().isAnonymous` and the `anonymous` claim are read back, and the same account is upgraded in place by verifying an email address. |
| `/device` | Device authorization grant (RFC 8628): registers or picks an OAuth application through the Backend API, starts `POST /oauth/device_authorization` from the server, shows the code and link, and polls the token endpoint. |
| `/account` | Prebuilt `UserProfile`: profile, emails, connected accounts, password, passkeys, MFA, sessions and trusted devices. |
| `/organizations` | `OrganizationList`, `OrganizationSwitcher`, `OrganizationProfile` and `CreateOrganization`. |
| `/api-keys` | `APIKeys` for the user and the active organization. |
| `/waitlist` | `Waitlist`. |
| `/inspector` | `useAuth`, `useUser`, `useSession`, the decoded session JWT with a countdown, `getToken({ template })`, a `has()` tester, sessions, trusted devices and an activity board. Sessions that skipped their second factor on a trusted device are marked. |
| `/api-lab` | Calls `/api/public`, `/api/whoami` and `/api/admin` with and without a bearer token, plus `/api/handshake`, `/api/device` (discovery, probe, start) and `/api/email-test`. Shows status, headers and body. |
| `/webhooks` | Svix signature verification, the last 100 received events, endpoint registration, a test event, deliveries. |
| `/seed` | Creates users and an organization through the Backend API, then lists and deletes the users it made. Seeded users must complete a normal sign-in. |

The middleware protects `/account`, `/organizations`, `/api-keys` and `/inspector`. `/`, `/sign-in`, `/sign-up`, `/guest`, `/device` and the lab pages stay public so a signed-out test is possible.

Organization widgets and routes remain locked while organizations are disabled. User API keys stay available
without an organization. Light/dark mode applies to both the site shell and embedded authentication widgets.

## Commands

Use Bun and a recent Node.js release (tested with Node 24). The production build runs through Nitro on Node.

```bash
cd playground
bun run dev        # Start the Vite dev server
bun run test
bun run typecheck
bun run build
bun run start      # Serve the build on localhost:3300
```

The unit tests cover the feature matrix builder against an `EnvironmentJSON` fixture, the mail transport resolution, the device-flow response and poll parsing, the raw session skip marker, the JWT decoder and countdown, and the `has()` probe helpers.

## Local only

The playground holds your secret key and exposes Backend API operations such as seeding users, registering webhooks and sending test emails without requiring a login. Both `bun run dev` and `bun run start` bind to `localhost` on port 3300.

Start checks the Host header before handling pages, API routes or server functions. It accepts `localhost`, subdomains of `localhost`, `127.0.0.1` and `[::1]`. Server functions also require same-origin requests. The client controls the Host header, so keep the loopback binding. Only on a trusted network, you can change the bind address and set `ORBITID_PLAYGROUND_ALLOW_REMOTE=true` to allow other hosts.
