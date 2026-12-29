# `@orbitid/tanstack-start`

OrbitID for TanStack Start with React 19 and Vite. The package exports the React SDK, a Router-aware
provider, request middleware, server helpers, and a Svix-compatible webhook verifier.

## Setup

In an existing Start app, install `@orbitid/tanstack-start`. Keep `tanstackStart()` before the React
plugin in your Vite config. The default Start server entry works without changes. Add your app's origin
to OrbitID's `application.allowedOrigins` or set it as `application.homeUrl` so the Frontend API can
return a session token to it.

### Environment

Vite includes public values in browser code. Put them in the **app's** environment before building.

| Public variable | Meaning |
| --- | --- |
| `VITE_ORBITID_PUBLISHABLE_KEY` | Required `pk_test_…` or `pk_live_…` key encoding the Frontend API URL |
| `VITE_ORBITID_API_URL` | Browser and handshake API override, otherwise the publishable key's URL |
| `VITE_ORBITID_SIGN_IN_URL` | Defaults to `/sign-in` |
| `VITE_ORBITID_SIGN_UP_URL` | Defaults to `/sign-up` |
| `VITE_ORBITID_AFTER_SIGN_IN_URL` | Fallback after sign-in, defaults to `/` |
| `VITE_ORBITID_AFTER_SIGN_UP_URL` | Fallback after sign-up, defaults to `/` |

The source package uses literal `import.meta.env.VITE_ORBITID_…` reads. In a linked workspace, Vite
transforms the SDK source with the application's env. Keep it in Vite's transform pipeline. If your
deployment externalizes workspace packages, include this package in `ssr.noExternal`. On the server,
non-empty runtime `process.env.VITE_ORBITID_…` values take precedence over build-time values. Keep
them consistent with the browser build to avoid hydration differences. Rebuild the browser app when
public values change. Explicit middleware options and provider props override their respective defaults.

Supply server settings to the runtime process. Never prefix secrets with `VITE_`, pass them as
provider props, or include them in loader results.

| Server variable | Meaning |
| --- | --- |
| `ORBITID_SECRET_KEY` | Required for `currentUser()`, `orbitIdClient()`, and minting custom JWT templates |
| `ORBITID_JWT_KEY` | Optional PEM public key or X.509 certificate for offline verification |
| `ORBITID_API_URL` | Internal backend and JWKS base URL, defaults to the public API URL |
| `ORBITID_AUTHORIZED_PARTIES` | Comma-separated app origins to require in the token's `azp` claim |
| `ORBITID_WEBHOOK_SECRET` | Default signing secret for `verifyWebhook()` |

The internal URL never becomes a browser handshake destination. If you set the middleware's explicit
`apiUrl` option it applies to both backend calls and the handshake, so use a public URL there.

### Styles

The prebuilt components use Tailwind v4 and the design tokens in `@orbitid/ui`. Install both, add the
`@tailwindcss/vite` plugin, and load this stylesheet from the root route. The `@source` lines point from
your CSS file to the installed packages, because Tailwind skips `node_modules` by default.

```css
/* src/styles.css */
@import "tailwindcss";
@import "@orbitid/ui/styles.css";
@source "../node_modules/@orbitid/react/src";
@source "../node_modules/@orbitid/ui/src";
```

You can skip this if you only use the hooks and server helpers.

## Global middleware

`src/start.ts` is shared with the browser. Wrap the request middleware list in
`createIsomorphicFn().server(...)` to remove its configuration and server imports from client code.
Keep the tuple with `as const` for typed `context.auth`.

```ts
// src/start.ts
import { createCsrfMiddleware, createIsomorphicFn, createStart } from "@tanstack/react-start";
import { createRouteMatcher, orbitIdMiddleware } from "@orbitid/tanstack-start/server";

const requestMiddleware = createIsomorphicFn().server(() => {
  const isPrivate = createRouteMatcher(["/dashboard(.*)", "/api/private/:path*"]);
  const isAdmin = createRouteMatcher("/admin/:path*");
  return [
    createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === "serverFn" }),
    orbitIdMiddleware(async (auth, request) => {
      if (isPrivate(request)) await auth.protect();
      if (isAdmin(request)) {
        await auth.protect({ permission: "org:sys_memberships:manage", unauthorizedUrl: "/dashboard" });
      }
    }),
  ] as const;
});

export const startInstance = createStart(() => ({ requestMiddleware: requestMiddleware() }));
```

**Keep the CSRF middleware first.** Start supplies a default same-origin check for server functions
only when there is no custom `src/start.ts`. With this file, explicitly register
[`createCsrfMiddleware`](https://tanstack.com/start/latest/docs/framework/react/guide/middleware)
as shown. Start checks Fetch Metadata, Origin or Referer and rejects calls without same-origin evidence.
Protect cookie-authenticated mutations in custom server routes too, for example with
`server.middleware: [createCsrfMiddleware()]`. Keep external webhook delivery separate and verify its signature.

Global middleware sees requests handled by Start, including SSR documents, server routes and direct
`/_serverFn/<id>` calls. An in-process server function during SSR shares its enclosing request. Static
files served before Start and client-side route transitions do not run request middleware on the page URL.
**A page matcher does not protect a server function.** Check authorization in every private endpoint.

Use `orbitIdMiddleware()` without a handler to resolve auth without protecting routes. Options include
`publishableKey`, `jwtKey`, `issuer`, `apiUrl`, `jwksUrl`, `authorizedParties`, `clockSkewInMs`,
`expClockSkewInMs`, `signInUrl`, `signUpUrl`, `secretKey`, `handshake`, `debug`, and
`contentSecurityPolicy` (a header string or `{ directives, reportOnly, reportUri, nonce }`).
For a nonce policy supply a fresh nonce per request and use the same value in the rendered scripts.
Debug mode logs the method, pathname, status and reason. Middleware sets `Cache-Control: no-store`
on responses, including redirects and responses from downstream handlers.

## Root route and hydration

Load the snapshot through a server function. Start loaders also run in the browser during navigation.
Only reference server helpers inside the server function's handler.

```tsx
// src/routes/__root.tsx
import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { OrbitIDProvider } from "@orbitid/tanstack-start";
import { initialAuthState } from "@orbitid/tanstack-start/server";

const loadAuth = createServerFn().handler(() => initialAuthState());

export const Route = createRootRoute({
  loader: () => loadAuth(),
  component: Root,
});

function Root() {
  const initialState = Route.useLoaderData();
  return (
    <html lang="en">
      <head><HeadContent /></head>
      <body>
        <OrbitIDProvider initialState={initialState}>
          <Outlet />
        </OrbitIDProvider>
        <Scripts />
      </body>
    </html>
  );
}
```

`useAuth()` can read the user on the first render. The snapshot contains verified session claims,
including custom claims, so keep their contents suitable for the browser. Pending MFA sessions keep
their session ID and `sessionStatus: "pending"` with no user or hydration claims. Neither raw tokens
nor backend credentials belong in a loader result.

The provider supplies `routerPush` and `routerReplace` via Router's `navigate({ href, replace })`.
You can override both props. For a `handshake` snapshot, `HandshakeRefresher` waits for a fresh token
and calls `router.invalidate()` once to reload the active routes.

## Protecting routes and server functions

```ts
import { createRouteMatcher } from "@orbitid/tanstack-start/server";

createRouteMatcher("/api/:id");                     // one segment
createRouteMatcher("/api/:path*");                  // includes /api
createRouteMatcher("/admin/**");                    // descendants
createRouteMatcher([/^\/account(\/|$)/i, "/me"]);
createRouteMatcher((request) => new URL(request.url).pathname.startsWith("/private"));
```

Start's router opens the same page for `/admin`, `/ADMIN`, `/admin/` and `/%61dmin`. String patterns match all of
them. Regular expressions are tested against the decoded path without its trailing slash, but need the `i` flag to
ignore case unless your router sets `caseSensitive: true`. A function receives the raw request, so it has to handle
these spellings itself.

Inside the middleware handler, `await auth.protect()` short-circuits with a plain 307 for a signed-out
visitor, or a 404 when an authenticated visitor fails a check. Return `auth.redirectToSignIn()` or
`auth.redirectToSignUp()` to send your own redirect. Use trusted configuration for absolute URLs.
Supported checks include `role`, `permission`, `feature`, and `has: (session) => boolean`.
Use `redirectUrl` to send signed-out visitors somewhere other than the sign-in page,
`unauthorizedUrl` for a custom denial page, or `unauthenticated: "throw"` to raise an error.

```ts
// src/account.functions.ts
import { createServerFn } from "@tanstack/react-start";
import { auth, currentUser } from "@orbitid/tanstack-start/server";

export const getAccount = createServerFn().handler(async () => {
  const session = await auth();
  await session.protect({ returnBackUrl: "/account" });
  const user = await currentUser();
  return { userId: session.userId, firstName: user?.firstName };
});
```

Call this from `loader: () => getAccount()` or `useServerFn(getAccount)`. Server-side `protect()`
throws Router's `redirect()` or `notFound()`. Let Start handle both. Supply a trusted `returnBackUrl`
for RPC requests. Direct server function requests default to the app origin's root to avoid putting
serialized RPC arguments in the sign-in URL. Document requests default to the current URL.

`auth()` and `context.auth` expose the verified user, session, organization, roles, claims, `has()`,
`getToken()`, `protect()` and redirect helpers. `getAuth(request)` accepts a Fetch Request and also works
without middleware, verifying its credentials directly. Use `currentUser()` for the backend user record
(cached per request), `session.getToken({ template: "hasura" })` for a template token, and
`orbitIdClient()` for a backend client configured from the server environment. Middleware's handler
only returns the session token from `getToken()`. Template minting requires a server helper.

```ts
// src/routes/api/me.ts
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/me")({
  server: {
    handlers: {
      GET: ({ context }) => {
        if (!context.auth.isAuthenticated) return new Response("Unauthorized", { status: 401 });
        return Response.json({ userId: context.auth.userId });
      },
    },
  },
});
```

## Webhooks

```ts
// src/routes/api/webhooks.ts
import { createFileRoute } from "@tanstack/react-router";
import { verifyWebhook, WebhookVerificationError } from "@orbitid/tanstack-start/webhooks";

export const Route = createFileRoute("/api/webhooks")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const event = await verifyWebhook(request);
          return Response.json({ received: true, type: event.type });
        } catch (error) {
          if (error instanceof WebhookVerificationError) return new Response("Invalid webhook", { status: 400 });
          throw error;
        }
      },
    },
  },
});
```

Pass the original request before parsing its body. Verification checks `svix-id`, `svix-timestamp`
and `svix-signature` with a five-minute tolerance. Override the secret with
`verifyWebhook(request, "whsec_…")`. Errors expose `reason` as `missing-headers`, `invalid-secret`,
`invalid-signature`, `timestamp-out-of-tolerance` or `invalid-payload`.

## Verification and handshake

- A bearer token takes precedence over `__session`. Start's request context and a request-keyed cache
  carry verified state. Client-supplied `x-orbitid-auth-*` headers have no effect.
- JWKS defaults to `<apiUrl>/.well-known/jwks.json`. The expected issuer is the publishable key's
  Frontend API URL, falling back to the API URL. Override it explicitly with `issuer`. Asymmetric
  verification permits RS256, ES256 and PS256. HS256 requires an explicit `hs256:` secret of at least
  16 characters or a byte array. Session tokens require `sub`, `sid` and `exp`. Audience-bearing
  tokens and JWT templates are rejected. Clock tolerance is 60 seconds for `iat` and `nbf` and
  10 seconds for expiry.
- With a live `__client_uat`, a missing, expired or unknown-key token on a top-level GET navigation
  starts the [handshake](../../docs/HANDSHAKE.md). The middleware verifies the return, writes
  `__session` and `__client_uat`, and redirects to the clean URL. Only the API's authoritative
  `signed_out` response clears credentials. A transient failure or unverifiable return gets a 503,
  with up to three automatic retries before manual retry. Keep query strings out of access logs.
- Server functions, fetches, prefetches, bearer requests and non-GET requests skip handshake redirects.
  Use `handshake: { enabled: false }` to leave refresh to the browser. The default cookies are
  host-only with `Path=/`, `SameSite=Lax` and `Secure` on HTTPS. Retry cookies are HTTP-only. Match
  the browser SDK's scope with `handshake.cookieDomain` and use `handshake.secure` behind a TLS proxy.

## Entry points

| Import | Exports |
| --- | --- |
| `@orbitid/tanstack-start` | React SDK, `OrbitIDProvider` (also `ClientOrbitIDProvider`), `HandshakeRefresher`, auth types, `AUTH_STATUS`, `AUTH_REASONS`, `getPublicEnv`, `getPublishableKey`, `buildAuthUrl` |
| `@orbitid/tanstack-start/server` | `orbitIdMiddleware`, `createRouteMatcher`, `compileRoutePattern`, `auth`, `getAuth`, `currentUser`, `initialAuthState`, `redirectToSignIn`, `redirectToSignUp`, `orbitIdClient`, `verifyWebhook`, handshake helpers and types |
| `@orbitid/tanstack-start/webhooks` | `verifyWebhook`, `WebhookVerificationError`, signature constants and types |
