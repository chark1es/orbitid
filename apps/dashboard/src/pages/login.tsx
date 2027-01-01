import { useCallback, useEffect, useRef, useState } from "react";
import { parseSearch } from "../lib/search";
import { useNavigate } from "@tanstack/react-router";
import { verifiedAttemptSession } from "@orbitid/shared";
import { resolveRedirectUrl } from "@orbitid/react";
import { AppIcon, Button } from "@orbitid/ui";
import { RefreshCw, Sun } from "lucide-react";
import { accountApiUrl } from "../lib/api";
import { useAuth } from "../lib/auth";
import { usePageLocation } from "../lib/page-location";
import { errorMessage } from "../lib/errors";
import { ThemeToggle } from "../components/layout/theme-toggle";
import { FormSkeleton } from "../components/shared/page-skeleton";
import { OwnerSetup, OwnerSetupHelp } from "./_login/owner-setup";
import { SignedInAccount } from "./_login/signed-in-account";
import { FormError } from "./_login/form-error";
import { AccountSlot, loadAccountSignIn } from "./_login/account-slot";

type AccountForm = import("./_login/account-sign-in").AccountForm;

export default function LoginPage({ initialForm = "sign-in" }: { initialForm?: AccountForm }) {
  const { authenticated, checking, status, statusError, refresh, openConsole } = useAuth();
  const navigate = useNavigate();
  const { location, isCurrent } = usePageLocation();
  const [failedCallback, setFailedCallback] = useState<string>();
  const callbackFailed = failedCallback === location.searchStr;
  const [retrying, setRetrying] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [form, setForm] = useState<AccountForm>(initialForm);
  const { from } = location.state;
  const target = from && /^\/(?![\\/])/.test(from) ? from : "/";
  const entering = useRef(false);
  const enter = useCallback(() => {
    if (entering.current) return;
    entering.current = true;
    void navigate({ href: target, replace: true });
  }, [navigate, target]);

  useEffect(() => {
    if (authenticated) enter();
  }, [authenticated, enter]);

  useEffect(() => {
    document.title = form === "sign-up" ? "Create your account · OrbitID" : "Sign in · OrbitID";
  }, [form]);

  const view = checking ? "checking" : status?.setup_required ? "setup" : status?.user ? "account" : "sign-in";
  const unclaimed = !!status?.console_unclaimed;

  // The form starts over on sign-in whenever the signed-out screen comes back, e.g. after signing out of an account
  // that was just created. What the sign-up form was handed in the address bar (see `formLink`) goes too, so the
  // last identifier does not linger in the URL.
  useEffect(() => {
    if (view !== "account" && view !== "setup") return;
    setForm("sign-in");
    if (authenticated || !isCurrent()) return;
    const params = new URLSearchParams(location.searchStr);
    const callback = params.get("__orbit_status");
    const cleanup = () => {
      const handedOver = [
        "transfer", "identifier", "__orbit_ticket", "form", "invitation", "__orbit_status", "__orbit_attempt",
        "__orbit_error", "__orbit_error_message", "__orbit_session",
      ];
      if (callback || params.has("__orbit_attempt") || params.has("__orbit_session")) handedOver.push("redirect_url");
      if (!handedOver.some((name) => params.has(name))) return;
      for (const name of handedOver) params.delete(name);
      void navigate({ to: "/login", search: parseSearch(params.toString()), hash: true, replace: true, state: true });
    };
    // A verification link can finish the sign-up before the dashboard loads, so the SDK form never mounts.
    const href = resolveRedirectUrl({ redirectUrl: params.get("redirect_url") });
    if (
      view !== "account" || initialForm !== "sign-up" || !params.get("__orbit_ticket") ||
      params.has("__orbit_error") || !href
    ) return cleanup();
    const follow = () => void navigate({ href, replace: true, reloadDocument: true });
    // A session-bound callback belongs to the pending enrollment form, never a signed-in account.
    if (callback === "complete") return params.has("__orbit_session") ? cleanup() : follow();
    const id = params.get("__orbit_attempt");
    if (callback !== "verified" || !id) return cleanup();
    if (callbackFailed) return;
    const controller = new AbortController();
    const { signal } = controller;
    verifiedAttemptSession(accountApiUrl(), "sign_up", id, signal).then(
      (session) => {
        if (signal.aborted || !isCurrent()) return;
        if (session?.status === "active" && session.user?.id === status?.user?.id) follow();
        else cleanup();
      },
      () => { if (!signal.aborted && isCurrent()) setFailedCallback(location.searchStr); },
    );
    return () => controller.abort();
  }, [view, authenticated, initialForm, location, isCurrent, navigate, status?.user?.id, callbackFailed]);

  const retry = useCallback(async () => {
    setRetrying(true);
    try {
      await refresh();
    } catch {
      // `statusError` says why.
    } finally {
      setRetrying(false);
    }
  }, [refresh]);

  // Start downloading the sign-in form the moment we know it will be needed.
  useEffect(() => {
    // A failed download is reported by the mounted form; the preload only starts it early.
    if (view === "sign-in") loadAccountSignIn().catch(() => undefined);
  }, [view]);

  /** After signing in here, go straight into the console when the account may open it. */
  const afterAccountSignIn = useCallback(async () => {
    setOpenError(null);
    try {
      const next = await refresh();
      if (next.user?.console_access) {
        await openConsole();
        enter();
      }
    } catch (cause) {
      setOpenError(errorMessage(cause, "Signed in, but the console did not open. Try again."));
    }
  }, [refresh, openConsole, enter]);

  if (authenticated) return null;

  const statusErrorNotice =
    view !== "checking" && statusError ? (
      <div className="mb-6 space-y-2">
        <FormError id="status-error" title="Could not check your session" message={statusError} />
        <Button variant="outline" size="sm" onClick={() => void retry()} disabled={retrying}>
          <RefreshCw className={retrying ? "animate-spin" : undefined} aria-hidden /> Try again
        </Button>
      </div>
    ) : null;
  // After signing in, the screen switches to the signed-in account before the console opens: show a failure there
  // too, next to its manual "Open the admin console".
  const openErrorNotice = openError ? (
    <div className="mt-5">
      <FormError id="open-error" title="Could not open the console" message={openError} />
    </div>
  ) : null;

  // Signed out, the page is the sign-in form (or, after "Sign up", the sign-up form) and nothing else.
  const formLabel = form === "sign-up" ? "Create your account" : "Sign in";
  if (view === "checking" || view === "sign-in") {
    return (
      <div className="relative flex min-h-svh items-center justify-center bg-background px-2 py-12 sm:px-6">
        <div className="absolute top-2.5 right-6">
          <ThemeToggle />
        </div>
        <main aria-label={view === "checking" ? "Checking your session" : formLabel} className="w-full max-w-[27rem] min-w-0">
          {view === "checking" ? (
            <FormSkeleton label="Checking your session" />
          ) : (
            <>
              {/* The page's heading for assistive technology; nothing visible besides the form. */}
              <h1 className="sr-only">{formLabel}</h1>
              {statusErrorNotice}
              <AccountSignInSlot form={form} onSignedIn={() => void afterAccountSignIn()} onFormChange={setForm} />
              {openErrorNotice}
            </>
          )}
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-svh bg-background">
      <header className="flex h-12 items-center justify-between border-b border-border px-6">
        <div className="flex items-center gap-2.5">
          <AppIcon className="size-7" />
          <span className="text-sm font-semibold">OrbitID</span>
        </div>
        <ThemeToggle />
      </header>

      <main className="mx-auto grid w-full max-w-[1040px] grid-cols-[minmax(0,1fr)] gap-10 px-6 py-12 lg:grid-cols-[minmax(0,440px)_minmax(0,1fr)] lg:gap-16 lg:py-20">
        <section aria-labelledby="sign-in-heading" className="min-w-0">
          {statusErrorNotice}
          {view === "setup" ? <OwnerSetup onDone={enter} /> : null}
          {view === "account" && status?.user ? <SignedInAccount account={status.user} unclaimed={unclaimed} onOpened={enter} /> : null}
          {view === "account" && callbackFailed ? (
            <div className="mt-5 space-y-2">
              <FormError id="callback-error" title="Could not check your invitation" message="Try again to continue." />
              <Button variant="outline" size="sm" onClick={() => setFailedCallback(undefined)}>Try again</Button>
            </div>
          ) : null}
          {view === "account" ? openErrorNotice : null}
        </section>

        <aside className="min-w-0 lg:border-l lg:border-border lg:pl-10" aria-labelledby="help-heading">
          {view === "setup" ? <OwnerSetupHelp /> : <AccountHelp />}
          <p className="mt-6 flex items-start gap-2 border-t border-border pt-6 text-sm text-muted-foreground">
            <Sun className="mt-0.5 size-4 shrink-0" aria-hidden />
            The dashboard that manages an instance is served by that instance, so every session cookie stays same-origin.
          </p>
        </aside>
      </main>
    </div>
  );
}

function AccountSignInSlot({
  form,
  onSignedIn,
  onFormChange,
}: {
  form: AccountForm;
  onSignedIn: () => void;
  onFormChange: (form: AccountForm) => void;
}) {
  return (
    <AccountSlot>
      {({ default: AccountSignIn }, publishableKey) => (
        <AccountSignIn publishableKey={publishableKey} form={form} onSignedIn={onSignedIn} onFormChange={onFormChange} />
      )}
    </AccountSlot>
  );
}

function AccountHelp() {
  return (
    <>
      <h2 id="help-heading" className="text-[0.9375rem] font-heading tracking-[-0.01em]">
        Who can open the console
      </h2>
      <dl className="mt-4 space-y-4 text-sm">
        <div>
          <dt className="font-medium">Owners and administrators</dt>
          <dd className="mt-0.5 text-muted-foreground">
            Accounts with the <span className="text-foreground">Owner</span> or{" "}
            <span className="text-foreground">Administrator</span> role. An owner assigns them from a user&apos;s page.
          </dd>
        </div>
        <div>
          <dt className="font-medium">Everyone else</dt>
          <dd className="mt-0.5 text-muted-foreground">
            Can sign in, and sees that the account has no console access. An owner grants it from the user's page.
          </dd>
        </div>
        <div>
          <dt className="font-medium">Not the secret key</dt>
          <dd className="mt-0.5 text-muted-foreground">
            The secret key authenticates your servers' Backend API calls; it does not open the dashboard. If no account
            can, run <code className="font-data text-foreground">orbitid owner &lt;email&gt;</code> on the server.
          </dd>
        </div>
      </dl>
    </>
  );
}
