import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { OrbitID } from "@orbitid/js";
import { OrbitIDProvider, SignIn, SignUp, light, useAuth as useAccountAuth, type Appearance, type BaseTheme, type OrbitIDInstance } from "@orbitid/react";
import { useTheme } from "@orbitid/ui";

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
const CARRIED_PARAMS = ["transfer", "identifier"];

/** The form a same-origin link points at, with the query the sign-up form should see, or null for any other URL. */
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
  if (form === "sign-up") {
    for (const name of CARRIED_PARAMS) {
      const value = url.searchParams.get(name);
      if (value) carried.set(name, value);
    }
  }
  const search = carried.toString();
  return { form, search: search ? `?${search}` : "" };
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
    frontendApi: window.location.origin,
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

export default function AccountSignIn({
  publishableKey,
  onSignedIn,
  form = "sign-in",
  onFormChange,
}: {
  publishableKey: string;
  onSignedIn: () => void;
  /** Which form shows. The page owns it, so its title and heading always match the form. */
  form?: AccountForm;
  /** Called when the visitor follows a link to the other form. */
  onFormChange?: (form: AccountForm) => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { resolvedTheme } = useTheme();
  const [{ orbit, navigate: router }] = useState(() =>
    prepared?.publishableKey === publishableKey ? prepared : createInstance(publishableKey),
  );
  const latest = useRef({ location, onFormChange });
  latest.current = { location, onFormChange };
  useLayoutEffect(() => {
    router.current = (to, options) => {
      const link = formLink(to);
      if (!link) {
        navigate(to, options);
        return;
      }
      const { location: here, onFormChange: report } = latest.current;
      // The sign-up form reads what it carries over from the address bar when it mounts, so set that first. Same
      // page, same history entry, and the state that says where to go after signing in is kept.
      if (here.search !== link.search) {
        navigate({ pathname: here.pathname, search: link.search, hash: here.hash }, { replace: true, state: here.state });
      }
      report?.(link.form);
    };
  }, [router, navigate]);
  // Taken: the next mount gets its own client.
  useEffect(() => {
    if (prepared?.orbit === orbit) prepared = null;
  }, [orbit]);

  return (
    <OrbitIDProvider publishableKey={publishableKey} orbit={orbit}>
      <SignedInWatcher onSignedIn={onSignedIn} />
      {form === "sign-up" ? (
        <SignUp routing="virtual" signInUrl="/sign-in" appearance={appearances[resolvedTheme]} />
      ) : (
        <SignIn routing="virtual" signUpUrl="/sign-up" appearance={appearances[resolvedTheme]} />
      )}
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
