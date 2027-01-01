import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { accountApiUrl } from "../../lib/api";
import { parseSearch } from "../../lib/search";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { OrbitID } from "@orbitid/js";
import {
  OAuthConsent,
  OrbitIDProvider,
  SignIn,
  SignUp,
  getRedirectUrlFromLocation,
  light,
  resolveRedirectUrl,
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
const elements: Appearance["elements"] = { rootBox: "items-stretch", card: "w-full max-w-none shadow-none" };
const appearances: Record<"light" | "dark", Appearance> = {
  light: { baseTheme: light, elements },
  dark: { baseTheme: consoleDark, elements },
};

/**
 * The instance's own sign-in and sign-up, the ones its users see in your apps: every enabled method, second factors and
 * passkeys included. Loaded only on the sign-in screen, and only when nobody is signed in yet.
 *
 * Both forms live on that one screen. Their links to each other are caught here and swap the form in place, so
 * "Sign up" never leaves the page; the SDK itself hides that link while sign-ups are restricted.
 *
 * The SDK talks to this page's origin. On the instance that is the Frontend API itself; behind the Vite dev server the
 * `/v1` proxy forwards it, so the `__client` cookie is first-party either way.
 */

export type AccountForm = "sign-in" | "sign-up";

/** Where the SDK points its links between the forms. Never routes of their own: following one swaps the form. */
const FORM_LINKS: Record<string, AccountForm> = { "/sign-in": "sign-in", "/login": "sign-in", "/sign-up": "sign-up" };
/** What a link to the sign-up form may carry over: the identifier typed so far, and an external account to adopt. */
const CARRIED_PARAMS = ["transfer", "identifier", "__orbit_attempt"];
/** What the sign-up form hands over when a provider's answer left a sign-in to finish: the step, and where to go then. */
const HANDED_OVER_PARAMS = ["redirect_url", "__orbit_status"];
/** What an invitation's sign-up link holds. */
const INVITATION_PARAMS = ["__orbit_ticket", "identifier", "redirect_url"];

/** Read the same destination as both SDK forms, including after a virtual step rewrites the URL. */
function formDestination() {
  return resolveRedirectUrl({ redirectUrl: getRedirectUrlFromLocation() });
}

/** The form a same-origin link points at, with the query that form should see, or null for any other URL. */
export function formLink(to: string): { form: AccountForm; search: string } | null {
  let url: URL;
  try {
    url = new URL(to, window.location.origin);
  } catch {
    return null;
  }
  const form = url.origin === window.location.origin ? FORM_LINKS[url.pathname] : undefined;
  if (!form) return null;
  const carried = new URLSearchParams();
  const status = url.searchParams.get("__orbit_status");
  const names = status
    ? [...HANDED_OVER_PARAMS, status === "complete" ? "__orbit_session" : "__orbit_attempt", ...(form === "sign-up" ? ["__orbit_ticket"] : [])]
    : form === "sign-up" ? CARRIED_PARAMS : [];
  for (const name of names) {
    const value = url.searchParams.get(name);
    if (value) carried.set(name, value);
  }
  const search = carried.toString();
  return { form, search: search ? `?${search}` : "" };
}

/** The invitation in this page's query, as its sign-up link had it, or null without one. */
function invitationIn(search: string): URLSearchParams | null {
  const page = new URLSearchParams(search);
  const params = new URLSearchParams(page.get("invitation") ?? search);
  if (!params.get("__orbit_ticket")) return null;
  return new URLSearchParams(INVITATION_PARAMS.flatMap((name) => (params.get(name) ? [[name, params.get(name)!]] : [])));
}

/**
 * The query of the sign-in form on the `/sign-up` page. It says which form to show, and keeps the invitation under a name
 * the sign-in form does not act on, for when a provider returns here or the visitor goes back.
 */
function signInOnSignUpPage(invitation: URLSearchParams | null, handedOver: string): string {
  const params = new URLSearchParams(handedOver);
  params.set("form", "sign-in");
  if (invitation) params.set("invitation", invitation.toString());
  return `?${params}`;
}

type Navigate = (to: string, options?: { replace?: boolean }) => void;

interface Prepared {
  publishableKey: string;
  orbit: OrbitIDInstance;
  /** The SDK navigates through the router of whichever form is mounted; until then, through the browser. */
  navigate: { current: Navigate | null };
}

let prepared: Prepared | null = null;

function createInstance(publishableKey: string): Prepared {
  const navigate: Prepared["navigate"] = { current: null };
  const orbit = new OrbitID(publishableKey, {
    frontendApi: accountApiUrl(),
    signInUrl: "/sign-in",
    signUpUrl: "/sign-up",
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
 * The SDK client this form takes over, navigating through `routeTo`. The console's form passes one; the hosted forms
 * pass `null`: they only ever leave the page, back to the OAuth request or the client's callback, which may share a
 * path with a dashboard page behind a proxy, so they always load the page.
 */
function useAccountInstance(publishableKey: string, routeTo: Navigate | null): OrbitIDInstance {
  const [{ orbit, navigate: router }] = useState(() =>
    prepared?.publishableKey === publishableKey ? prepared : createInstance(publishableKey),
  );
  useLayoutEffect(() => {
    router.current = routeTo;
  }, [router, routeTo]);
  // Taken: the next mount gets its own client.
  useEffect(() => {
    if (prepared?.orbit === orbit) prepared = null;
  }, [orbit]);
  return orbit;
}

export default function AccountSignIn({
  publishableKey,
  onSignedIn,
  form: shown = "sign-in",
  onFormChange,
  redirectUrl,
  identifier,
  fresh: asksForFresh = false,
}: {
  publishableKey: string;
  /** Called once the account has an active session. */
  onSignedIn?: () => void;
  /** Which form shows. The page owns it, so its title and heading always match the form. */
  form?: AccountForm;
  /** Called when the visitor follows a link to the other form. */
  onFormChange?: (form: AccountForm) => void;
  /** Where the form goes after signing in, for example back to `/oauth/authorize`. Validated by the caller. */
  redirectUrl?: string;
  /** Prefills the identifier, from an OAuth client's `login_hint`. */
  identifier?: string;
  /** The server asked for a new sign-in (`fresh=1`): existing sessions must end first, see {@link FreshSession}. */
  fresh?: boolean;
}) {
  // Decided when the page opens: `FreshSession` takes the request out of the URL once it is met.
  const [fresh] = useState(asksForFresh);
  const navigate = useNavigate();
  const location = useLocation();
  const { resolvedTheme } = useTheme();
  const latest = useRef({ location, onFormChange });
  latest.current = { location, onFormChange };
  const consoleNavigate = useCallback<Navigate>(
    (to, options) => {
      // A post-auth destination can belong to the application or the API behind this same origin.
      if (options?.replace && to === formDestination()) {
        void navigate({ href: to, ...options, reloadDocument: true });
        return;
      }
      const link = formLink(to);
      if (!link) {
        void navigate({ href: to, ...options });
        return;
      }
      const { location: here, onFormChange: report } = latest.current;
      const invited = invitationIn(here.searchStr);
      if (link.form === "sign-in" && here.pathname === "/sign-up") {
        link.search = signInOnSignUpPage(invited, link.search);
      } else if (link.form === "sign-up" && invited) {
        const merged = new URLSearchParams(invited);
        new URLSearchParams(link.search).forEach((value, name) => merged.set(name, value));
        link.search = `?${merged}`;
      }
      // Virtual steps return to this same URL after email verification or a provider redirect.
      if (link.form === "sign-up" && here.pathname === "/login") {
        const params = new URLSearchParams(link.search);
        params.set("form", "sign-up");
        link.search = `?${params}`;
      }
      // The sign-up form reads what it carries over from the address bar when it mounts, so set that first. Same
      // page, same history entry, and the state that says where to go after signing in is kept.
      if (here.searchStr !== link.search) {
        void navigate({ to: ".", search: parseSearch(link.search), hash: true, replace: true, state: true })
          .then(() => report?.(link.form));
        return;
      }
      report?.(link.form);
    },
    [navigate],
  );
  const orbit = useAccountInstance(publishableKey, redirectUrl ? null : consoleNavigate);
  const appearance = appearances[resolvedTheme];

  // Hosted sign-in for an OAuth request: sign-in only, back to the request afterwards.
  if (redirectUrl) {
    const form = (
      <SignIn
        routing="virtual"
        withSignUp={false}
        appearance={appearance}
        forceRedirectUrl={redirectUrl}
        {...(identifier ? { initialValues: { identifier } } : {})}
      />
    );
    return (
      <OrbitIDProvider publishableKey={publishableKey} orbit={orbit}>
        {fresh ? <FreshSession>{form}</FreshSession> : <AfterLoad>{form}</AfterLoad>}
      </OrbitIDProvider>
    );
  }

  return (
    <OrbitIDProvider publishableKey={publishableKey} orbit={orbit}>
      {onSignedIn ? <SignedInWatcher onSignedIn={onSignedIn} /> : null}
      {shown === "sign-up" ? (
        <SignUp routing="virtual" signInUrl="/sign-in" appearance={appearance} />
      ) : (
        <>
          <SignIn routing="virtual" signUpUrl="/sign-up" appearance={appearance} />
          {/* The form itself offers no sign-up while sign-ups are restricted, but an invitation admits anyway. */}
          {invitationIn(location.searchStr) ? (
            <Button variant="link" className="mx-auto flex" onClick={() => consoleNavigate("/sign-up")}>
              Back to your invitation
            </Button>
          ) : null}
        </>
      )}
    </OrbitIDProvider>
  );
}

/** The consent screen `/oauth/authorize` sends a signed-in account to when an OAuth app asks for its approval. */
export function AccountConsent({ publishableKey }: { publishableKey: string }) {
  const { resolvedTheme } = useTheme();
  const orbit = useAccountInstance(publishableKey, null);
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

  // Met: a provider login that starts here returns to this URL with the session it created, which is the fresh one.
  useLayoutEffect(() => {
    if (phase !== "ready") return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("fresh")) return;
    url.searchParams.delete("fresh");
    window.history.replaceState(window.history.state, "", url);
  }, [phase]);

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
    // The SDK can report activation before the form finishes /touch and follows its redirect.
    if (isLoaded && isSignedIn && !reported.current && !formDestination()) {
      reported.current = true;
      onSignedIn();
    }
  }, [isLoaded, isSignedIn, onSignedIn]);
  return null;
}
