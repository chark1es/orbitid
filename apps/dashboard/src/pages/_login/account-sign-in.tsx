import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
import { Button, Skeleton, useTheme } from "@orbitid/ui";
import { Loader2 } from "lucide-react";
import { FormError } from "./form-error";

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

function createInstance(publishableKey: string): Prepared {
  const navigate: Prepared["navigate"] = { current: null };
  const orbit = new OrbitID(publishableKey, {
    frontendApi: window.location.origin,
    routerPush: (to: string) => (navigate.current ? navigate.current(to) : window.location.assign(to)),
    routerReplace: (to: string) => (navigate.current ? navigate.current(to, { replace: true }) : window.location.replace(to)),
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

/**
 * The SDK client this form takes over. The console's form navigates through the dashboard's router; the hosted forms
 * (`useRouter: false`) only ever leave the page, back to the OAuth request or the client's callback, which may share a
 * path with a dashboard page behind a proxy, so they always load the page.
 */
function useAccountInstance(publishableKey: string, useRouter: boolean): OrbitIDInstance {
  const navigate = useNavigate();
  const [{ orbit, navigate: router }] = useState(() =>
    prepared?.publishableKey === publishableKey ? prepared : createInstance(publishableKey),
  );
  useLayoutEffect(() => {
    router.current = useRouter ? navigate : null;
  }, [router, navigate, useRouter]);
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
  fresh = false,
}: {
  publishableKey: string;
  /** Called once the account has an active session. */
  onSignedIn?: () => void;
  /** Where the form goes after signing in, for example back to `/oauth/authorize`. Validated by the caller. */
  redirectUrl?: string;
  /** Prefills the identifier, from an OAuth client's `login_hint`. */
  identifier?: string;
  /** The server asked for a new sign-in (`fresh=1`): existing sessions must end first, see {@link FreshSession}. */
  fresh?: boolean;
}) {
  const { resolvedTheme } = useTheme();
  const orbit = useAccountInstance(publishableKey, !redirectUrl);
  const form = (
    <SignIn
      routing="virtual"
      withSignUp={false}
      appearance={appearances[resolvedTheme]}
      {...(redirectUrl ? { forceRedirectUrl: redirectUrl } : {})}
      {...(identifier ? { initialValues: { identifier } } : {})}
    />
  );
  return (
    <OrbitIDProvider publishableKey={publishableKey} orbit={orbit}>
      {onSignedIn ? <SignedInWatcher onSignedIn={onSignedIn} /> : null}
      {fresh ? <FreshSession>{form}</FreshSession> : redirectUrl ? <AfterLoad>{form}</AfterLoad> : form}
    </OrbitIDProvider>
  );
}

/** The consent screen `/oauth/authorize` sends a signed-in account to when an OAuth app asks for its approval. */
export function AccountConsent({ publishableKey }: { publishableKey: string }) {
  const { resolvedTheme } = useTheme();
  const orbit = useAccountInstance(publishableKey, false);
  return (
    <OrbitIDProvider publishableKey={publishableKey} orbit={orbit}>
      <OAuthConsent appearance={appearances[resolvedTheme]} />
    </OrbitIDProvider>
  );
}

const loading = (
  <div role="status" aria-label="Loading sign-in" className="space-y-4">
    <Skeleton className="h-9 w-full" />
    <Skeleton className="h-9 w-full" />
    <Skeleton className="h-9 w-full" />
  </div>
);

/**
 * Mounts the form once the SDK has loaded the client. The form picks its first step when it mounts, so a sign-in that
 * comes back from a social provider still owing a second factor would otherwise start over at the identifier.
 */
export function AfterLoad({ children }: { children: ReactNode }) {
  const { isLoaded } = useAccountAuth();
  return isLoaded ? <>{children}</> : loading;
}

/**
 * Holds the form back while the browser still has a session, active or paused at MFA enrolment, when the server asked
 * for a new sign-in (`fresh=1`: `prompt=login`, `select_account`, `max_age`, another account's `login_hint`). The form
 * would otherwise skip straight back with the old session, or resume the paused one. Ending them takes a click, so a
 * link alone never signs anyone out. Decided once, on load: the session the form itself creates is never ended.
 *
 * Without `fresh=1` there is nothing to hold back: the browser had no active session, and a session paused at MFA
 * enrolment is the one a social sign-in just created, which the form finishes.
 */
export function FreshSession({ children }: { children: ReactNode }) {
  // A session paused at MFA enrolment counts: finishing it later is not a fresh sign-in.
  const { isLoaded, isSignedIn, sessionId, signOut } = useAccountAuth({ treatPendingAsSignedOut: false });
  const [phase, setPhase] = useState<"checking" | "confirm" | "ending" | "ready" | "failed">("checking");
  // Bumped when a sign-out settles, so the next active session (multi-session mode) is looked at too.
  const [settled, setSettled] = useState(0);
  const pending = useRef(false);
  const ended = useRef(new Set<string>());
  useEffect(() => {
    if (!isLoaded || pending.current) return;
    const signedIn = !!isSignedIn && !!sessionId;
    if (phase === "checking") {
      setPhase(signedIn ? "confirm" : "ready");
      return;
    }
    if (phase !== "ending") return;
    if (!signedIn) {
      setPhase("ready");
      return;
    }
    // A session that is still active after its own sign-out did not end.
    if (ended.current.has(sessionId)) {
      setPhase("failed");
      return;
    }
    ended.current.add(sessionId);
    pending.current = true;
    signOut({ sessionId }).then(
      () => {
        pending.current = false;
        setSettled((count) => count + 1);
      },
      () => {
        pending.current = false;
        setPhase("failed");
      },
    );
  }, [phase, settled, isLoaded, isSignedIn, sessionId, signOut]);

  if (phase === "ready") return <>{children}</>;
  if (phase === "failed") {
    return (
      <FormError
        id="sign-out-failed"
        title="Could not start a fresh sign-in"
        message="The current session did not end. Reload this page to try again."
      />
    );
  }
  if (phase === "checking") return loading;
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-heading">Sign in again</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          The app asked you to sign in again before it continues. This signs you out of every account in this browser.
        </p>
      </div>
      <Button className="w-full" onClick={() => setPhase("ending")} disabled={phase === "ending"}>
        {phase === "ending" ? <Loader2 className="animate-spin" aria-hidden /> : null}
        Sign in again
      </Button>
    </div>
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
