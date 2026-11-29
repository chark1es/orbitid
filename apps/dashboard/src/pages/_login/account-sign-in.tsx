import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate, type NavigateFunction } from "react-router-dom";
import { OrbitID } from "@orbitid/js";
import {
  OAuthConsent,
  OrbitIDProvider,
  SignIn,
  light,
  useAuth as useAccountAuth,
  type Appearance,
  type BaseTheme,
  type OrbitIDInstance,
} from "@orbitid/react";
import { useTheme } from "@orbitid/ui";

/**
 * The console's own scheme for the form. Without it the form would use the instance's branding theme, which is meant
 * for hosted components in your apps: an instance branded "dark" would put a dark form on a light console.
 * Class only: the dashboard's `.dark` tokens already apply, so branding falls back exactly as it does elsewhere.
 */
const consoleDark: BaseTheme = { name: "dark", classNames: ["dark"] };
/** Full width inside the dashboard column; the card keeps its own step titles (second factor, reset, …). */
const elements: Appearance["elements"] = { rootBox: "items-stretch", card: "max-w-none shadow-none" };
const appearances: Record<"light" | "dark", Appearance> = {
  light: { baseTheme: light, elements },
  dark: { baseTheme: consoleDark, elements },
};

/**
 * The instance's own sign-in, the one its users see in your apps: every enabled method, second factors and passkeys
 * included. Loaded only on the sign-in screen, and only when nobody is signed in yet.
 *
 * The SDK talks to this page's origin. On the instance that is the Frontend API itself; behind the Vite dev server the
 * `/v1` proxy forwards it, so the `__client` cookie is first-party either way.
 */

interface Prepared {
  publishableKey: string;
  orbit: OrbitIDInstance;
  /** The SDK navigates through the router of whichever form is mounted; until then, through the browser. */
  navigate: { current: NavigateFunction | null };
}

let prepared: Prepared | null = null;

/** Paths the server answers itself; the dashboard's router has no page for them. */
const SERVER_PATHS = /^\/(?:v1|oauth|\.well-known|docs|health|ready)(?:\/|$)/;

/**
 * The dashboard path the SDK's navigation lands on, or `null` when it has to be a full page load: another origin
 * (an OAuth client's `redirect_uri`) or a route the server answers itself (`/oauth/authorize` after a hosted sign-in).
 */
export function routerPath(to: string, base: string = window.location.href): string | null {
  let url: URL;
  try {
    url = new URL(to, base);
  } catch {
    return null;
  }
  if (url.origin !== new URL(base).origin || SERVER_PATHS.test(url.pathname)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

function createInstance(publishableKey: string): Prepared {
  const navigate: Prepared["navigate"] = { current: null };
  const go = (to: string, replace: boolean) => {
    const path = routerPath(to);
    if (path !== null && navigate.current) navigate.current(path, { replace });
    else if (replace) window.location.replace(to);
    else window.location.assign(to);
  };
  const orbit = new OrbitID(publishableKey, {
    frontendApi: window.location.origin,
    routerPush: (to: string) => go(to, false),
    routerReplace: (to: string) => go(to, true),
  }) as unknown as OrbitIDInstance;
  // The provider loads it too and reports failures; this only starts the requests before React gets there.
  void Promise.resolve(orbit.load()).catch(() => {});
  return { publishableKey, orbit, navigate };
}

/**
 * Creates the SDK client and starts loading `/v1/client` as soon as this chunk arrives, so the requests overlap the
 * render instead of waiting for the provider to mount. The next form that mounts takes it; a later mount (after
 * signing out, say) starts fresh, so it never shows a stale client.
 */
export function prepareAccountSignIn(publishableKey: string): void {
  if (prepared?.publishableKey !== publishableKey) prepared = createInstance(publishableKey);
}

/** The SDK client this form takes over, wired to the dashboard's router. */
function useAccountInstance(publishableKey: string): OrbitIDInstance {
  const navigate = useNavigate();
  const [{ orbit, navigate: router }] = useState(() =>
    prepared?.publishableKey === publishableKey ? prepared : createInstance(publishableKey),
  );
  useLayoutEffect(() => {
    router.current = navigate;
  }, [router, navigate]);
  // Taken: the next mount gets its own client.
  useEffect(() => {
    if (prepared?.orbit === orbit) prepared = null;
  }, [orbit]);
  return orbit;
}

export default function AccountSignIn({
  publishableKey,
  onSignedIn,
  redirectUrl,
  identifier,
}: {
  publishableKey: string;
  /** Called once the account has an active session. */
  onSignedIn?: () => void;
  /** Where the form goes after signing in, for example back to `/oauth/authorize`. Validated by the caller. */
  redirectUrl?: string;
  /** Prefills the identifier, from an OAuth client's `login_hint`. */
  identifier?: string;
}) {
  const { resolvedTheme } = useTheme();
  const orbit = useAccountInstance(publishableKey);
  return (
    <OrbitIDProvider publishableKey={publishableKey} orbit={orbit}>
      {onSignedIn ? <SignedInWatcher onSignedIn={onSignedIn} /> : null}
      <SignIn
        routing="virtual"
        withSignUp={false}
        appearance={appearances[resolvedTheme]}
        {...(redirectUrl ? { forceRedirectUrl: redirectUrl } : {})}
        {...(identifier ? { initialValues: { identifier } } : {})}
      />
    </OrbitIDProvider>
  );
}

/** The consent screen `/oauth/authorize` sends a signed-in account to when an OAuth app asks for its approval. */
export function AccountConsent({ publishableKey }: { publishableKey: string }) {
  const { resolvedTheme } = useTheme();
  const orbit = useAccountInstance(publishableKey);
  return (
    <OrbitIDProvider publishableKey={publishableKey} orbit={orbit}>
      <OAuthConsent appearance={appearances[resolvedTheme]} />
    </OrbitIDProvider>
  );
}

/** Hands control back to the dashboard as soon as the account has an active session. */
function SignedInWatcher({ onSignedIn }: { onSignedIn: () => void }) {
  const { isLoaded, isSignedIn } = useAccountAuth();
  const reported = useRef(false);
  useEffect(() => {
    if (isLoaded && isSignedIn && !reported.current) {
      reported.current = true;
      onSignedIn();
    }
  }, [isLoaded, isSignedIn, onSignedIn]);
  return null;
}
