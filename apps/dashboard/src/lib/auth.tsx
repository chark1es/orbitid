import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Navigate, useLocation } from "@tanstack/react-router";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, api, getApiUrl, isSameOrigin } from "./api";
import { errorMessage } from "./errors";

export interface OperatorSession {
  object: "operator_session";
  id: string;
  expires_at: number;
  /** The account that opened the console; the secret key never does. */
  user_id: string;
}

/** The account signed in to this instance in this browser (its own session, not the console's). */
export interface ConsoleAccount {
  id: string;
  first_name: string | null;
  last_name: string | null;
  username: string | null;
  email_address: string | null;
  image_url: string | null;
  /** True when one of the account's instance roles grants `app:sys_dashboard:access`. */
  console_access: boolean;
}

/** `GET /v1/operator_sessions/status`: the dashboard's whole boot decision in one answer. */
export interface OperatorStatus {
  object?: "operator_status";
  operator_session: OperatorSession | null;
  user: ConsoleAccount | null;
  /** The instance has no account yet: the first person to finish setup becomes its owner. */
  setup_required: boolean;
  /** Accounts exist but none can open the console yet: whoever runs the server grants the Owner role. */
  console_unclaimed?: boolean;
}

export interface OwnerSetupInput {
  first_name?: string;
  last_name?: string;
  email_address: string;
  password: string;
}

declare global {
  interface Window {
    /** Started by an inline script in the shell (`session-boot.js`), so the status request runs while the bundle downloads. */
    __ORBITID_BOOT__?: { status?: Promise<unknown>; value?: unknown };
  }
}

interface AuthContextValue {
  /** True only once the server confirmed a live console session. */
  authenticated: boolean;
  /** True while the first status answer is pending. */
  checking: boolean;
  /** The last status answer; `null` until the first one arrives. */
  status: OperatorStatus | null;
  /** Why the last status check failed (unreachable, rate limited), or `null` when it answered. */
  statusError: string | null;
  /** Re-reads the status, for example after signing in to the account in another tab. */
  refresh: () => Promise<OperatorStatus>;
  /** Opens the console for the account signed in on this browser. */
  openConsole: () => Promise<OperatorSession>;
  /** Creates the owner account on a fresh instance and opens the console. */
  setupOwner: (input: OwnerSetupInput) => Promise<OperatorStatus>;
  /** Ends the console session. `account: true` also signs this browser's account out. */
  signOut: (options?: { account?: boolean }) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function isOperatorStatus(value: unknown): value is OperatorStatus {
  return !!value && typeof value === "object" && "setup_required" in value && typeof value.setup_required === "boolean";
}

/** `GET /v1/operator_sessions/status` with the browser's cookies. Signed out is a normal answer, not an error. */
export async function readOperatorStatus(): Promise<OperatorStatus> {
  const status = await api<unknown>("GET", "/operator_sessions/status");
  if (!isOperatorStatus(status)) throw new ApiError(502, "unexpected_response", "The instance answered with an unexpected status.");
  return status;
}

/** The answer the inline boot script already has, when it is for this origin. Read once: later reads go to the network. */
function takeBootStatus(): { value: OperatorStatus | null; pending: Promise<unknown> | null } {
  const boot = typeof window === "undefined" ? undefined : window.__ORBITID_BOOT__;
  if (!boot || !isSameOrigin()) return { value: null, pending: null };
  window.__ORBITID_BOOT__ = undefined;
  return { value: isOperatorStatus(boot.value) ? boot.value : null, pending: boot.status ?? null };
}

/**
 * An older dashboard kept the secret key in `sessionStorage`. Clear it on every load, so an upgraded tab in
 * an existing browser stops carrying the credential even though nothing reads it any more.
 */
export function clearLegacyCredentials(storage: Storage | undefined = typeof sessionStorage === "undefined" ? undefined : sessionStorage): void {
  try {
    storage?.removeItem("orbitid.secretKey");
  } catch {
    // Storage can be blocked (private mode, a policy). Nothing to clear then.
  }
}

const SIGNED_OUT: OperatorStatus = { operator_session: null, user: null, setup_required: false };

/** The guard and React must see the same status, even between opening a session and the next render. */
export function createSession(queryClient: QueryClient) {
  const boot = takeBootStatus();
  let snapshot: { status: OperatorStatus | null; statusError: string | null } = { status: boot.value, statusError: null };
  const subscribers = new Set<() => void>();
  function update(status: OperatorStatus | null, statusError: string | null = null) {
    snapshot = { status, statusError };
    subscribers.forEach((notify) => notify());
  }

  async function refresh() {
    try {
      const next = await readOperatorStatus();
      update(next);
      return next;
    } catch (cause) {
      update(snapshot.status ?? SIGNED_OUT, errorMessage(cause, "The instance did not answer."));
      throw cause;
    }
  }

  let initial: Promise<void> | undefined;
  async function check() {
    if (snapshot.status) return;
    if (boot.pending) {
      const value = await boot.pending.catch(() => null);
      if (isOperatorStatus(value)) {
        update(value);
        return;
      }
    }
    // An unusable boot response gets one ordinary request, including normal API error reporting.
    await refresh().catch(() => undefined);
  }

  function ready() {
    // Prefetches can produce a 401 before React mounts the provider.
    window.addEventListener("orbitid:unauthorized", onUnauthorized);
    return initial ??= check();
  }

  async function openConsole() {
    // The answer carries the console session and the account it belongs to, set together: the browser may have
    // switched accounts since this page loaded, and the menu must never name a different one.
    const next = await api<OperatorStatus>("POST", "/operator_sessions/from_user");
    if (!isOperatorStatus(next) || !next.operator_session) {
      throw new ApiError(502, "unexpected_response", "The instance answered with an unexpected status.");
    }
    queryClient.clear();
    update(next);
    return next.operator_session;
  }

  async function setupOwner(input: OwnerSetupInput) {
    const next = await api<OperatorStatus>("POST", "/operator_sessions/setup", input);
    queryClient.clear();
    update(next);
    return next;
  }

  async function signOut(options: { account?: boolean } = {}) {
    try {
      await api("DELETE", options.account ? "/operator_sessions/current?account=true" : "/operator_sessions/current");
    } catch (cause) {
      // A 401 means the session was already gone server-side: that is a completed sign-out. Any other failure
      // (network, 5xx) leaves the cookie live, so the shell must keep showing the session and report the error
      // rather than claim the operator is signed out while the browser can still reach the Backend API.
      if (!(cause instanceof ApiError && cause.status === 401)) throw cause;
    }
    queryClient.clear();
    // Ending a console session ends the account session behind it, so the account is signed out too.
    const current = snapshot.status ?? SIGNED_OUT;
    update({ ...current, operator_session: null, user: options.account || current.operator_session ? null : current.user });
    void refresh().catch(() => undefined);
  }

  function onUnauthorized(event: Event) {
    update({ ...(snapshot.status ?? SIGNED_OUT), operator_session: null });
    queryClient.clear();
    void refresh().catch(() => undefined);
    const reason =
      event instanceof CustomEvent && typeof event.detail === "string"
        ? event.detail
        : "Your session is no longer valid. Sign in again.";
    if (!window.location.pathname.startsWith("/login")) toast.error(reason);
  }

  return {
    ready,
    snapshot: () => snapshot,
    subscribe(notify: () => void) {
      subscribers.add(notify);
      return () => { subscribers.delete(notify); };
    },
    dispose: () => window.removeEventListener("orbitid:unauthorized", onUnauthorized),
    refresh, openConsole, setupOwner, signOut,
  };
}

export type Session = ReturnType<typeof createSession>;

export function AuthProvider({ children, session }: { children: ReactNode; session?: Session }) {
  const queryClient = useQueryClient();
  const [store] = useState(() => session ?? createSession(queryClient));
  const { status, statusError } = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const { refresh, openConsole, setupOwner, signOut } = store;

  useEffect(() => {
    clearLegacyCredentials();
    void store.ready();
    return store.dispose;
  }, [store]);

  const value = useMemo<AuthContextValue>(
    () => ({
      authenticated: !!status?.operator_session,
      checking: status === null,
      status,
      statusError,
      refresh,
      openConsole,
      setupOwner,
      signOut,
    }),
    [status, statusError, refresh, openConsole, setupOwner, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within <AuthProvider>");
  return context;
}

/** A display name for the signed-in account: full name, else username, else email. */
export function accountLabel(account: Pick<ConsoleAccount, "first_name" | "last_name" | "username" | "email_address">): string {
  const name = [account.first_name, account.last_name].filter(Boolean).join(" ").trim();
  return name || account.username || account.email_address || "Your account";
}

export function CheckingSession() {
  return (
    <div role="status" aria-label="Checking your session" className="min-h-svh bg-background">
      <span className="sr-only">Checking your session…</span>
    </div>
  );
}

/** Also unmount the shell immediately if sign-out or a 401 ends a session on an already loaded route. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { authenticated, checking } = useAuth();
  const location = useLocation();
  if (checking) return <CheckingSession />;
  if (!authenticated) {
    if (location.pathname === "/login") return null;
    return <Navigate to="/login" replace state={{ from: location.pathname + location.searchStr }} />;
  }
  return <>{children}</>;
}

export { getApiUrl };
