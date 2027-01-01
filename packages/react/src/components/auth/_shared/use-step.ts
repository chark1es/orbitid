import type { InvitationLinkOptions } from "@orbitid/shared";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { invitationLinkFromLocation, safeRedirectUrlFromLocation, type RedirectAllowlistOptions } from "../../../lib/redirects";
import { callbackStatus, forgetCallback, isEmailLinkFailure, param, returnUrl } from "./callback";
import type { AuthRouting } from "./types";
import { selectedSession } from "./api/session";
import { useAuthRuntime, type OrbitInstance } from "./w6";

/** Enrollment may lose its session after the initial check, including while submitting a code. */
export const EnrollmentContext = createContext<{ sessionId?: string; expire: () => void; restart: () => void } | null>(null);

export interface StepRoutingOptions<TStep extends string> {
  routing?: AuthRouting;
  path?: string;
  steps: readonly TStep[];
  initialStep: TStep;
  /** Where a provider's answer puts the form. It outranks the URL, which still names the step that left for it. */
  callbackStep?: TStep | null;
  /** Override the URL slug of a step. `"start"` defaults to the bare `path`. */
  slugFor?: (step: TStep) => string;
  /** Query parameters later steps still need (after a remount or reload); the others go when the step changes. */
  keepParams?: readonly string[];
}

interface StepOptions {
  startIdentifier?: string;
  replace?: boolean;
}

export interface StepRouting<TStep extends string> {
  step: TStep;
  /** The owner is the attempt until setup-mfa, then the session that attempt created. */
  setStep: (step: TStep, ownerId?: string, options?: StepOptions) => void;
  /** The router may remount before the attempt ID reaches the URL. */
  transitionAttemptId?: string;
  sessionId?: string;
  /** The attempt an explicit Back transition returned to edit, for a router that remounts the form. */
  editId?: string;
  startIdentifier?: string;
  /** Start over declined both the previous attempt and any session already in this browser. */
  restarted?: boolean;
  /** Slug of the current step, ready for `<title>`/debugging. */
  slug: string;
}

/** How long a step the router was asked for outranks the URL it has not updated yet. */
const TRANSITION_TTL_MS = 5_000;

interface StepTransition {
  from: string;
  to: string;
  step: string;
  at: number;
  attemptId?: string;
  sessionId?: string;
  editId?: string;
  startIdentifier?: string;
  restarted?: boolean;
}

/**
 * The last step each widget navigated to, kept outside React on purpose. Some routers (the Next.js
 * App Router renders a catch-all auth route this way) remount the page before they update
 * `window.location`; the fresh mount would then read the slug of the step that was just left and
 * paint that step again. The requested step is the truth until the URL catches up — or until the
 * short window in which that can happen has passed, so a later visit to the old URL is not hijacked.
 */
const transitions = new Map<string, StepTransition>();

function saveTransition(key: string, transition: StepTransition) {
  const cutoff = Date.now() - TRANSITION_TTL_MS;
  for (const [id, entry] of transitions) {
    if (entry.at <= cutoff) transitions.delete(id);
  }
  transitions.set(key, transition);
}

// A router may load a new document for Back or Start over.
const START_KEY = "orbitid:auth:start";

function pathPrefix(pathname: string): string {
  return pathname.replace(/\/+$/, "");
}

function normalizedPath(pathname: string): string {
  return pathPrefix(pathname) || "/";
}

// Sort by key only. Repeated values for the same key must stay in their original order.
function normalizedQuery(value: string): string {
  const index = value.indexOf("?");
  if (index < 0) return value;
  const params = new URLSearchParams(value.slice(index));
  params.sort();
  return value.slice(0, index + 1) + params.toString();
}

// Hosts may canonicalize a step with a trailing slash or sorted query, including on a full page load.
function atDestination(target: string): boolean {
  const url = new URL(target, window.location.href);
  const { origin, pathname, search, hash } = window.location;
  return url.origin === origin && normalizedPath(url.pathname) === normalizedPath(pathname) &&
    normalizedQuery(url.search) === normalizedQuery(search) && normalizedQuery(url.hash) === normalizedQuery(hash);
}

function saveStart(to: string, editId?: string, startIdentifier?: string, formKey?: string): void {
  try {
    window.sessionStorage.setItem(START_KEY, JSON.stringify({
      to, editId, startIdentifier, formKey, restarted: !editId && !startIdentifier, at: Date.now(),
    }));
  } catch {
    // Restricted storage still allows the in-memory transition.
  }
}

function takeStart(key: string, settledIdentifier?: string): StepTransition | undefined {
  try {
    const stored = window.sessionStorage.getItem(START_KEY);
    if (!stored) return;
    const { to, editId, startIdentifier, formKey, restarted, at } = JSON.parse(stored);
    const matches = typeof to === "string" && atDestination(to);
    if (settledIdentifier && (formKey !== key || startIdentifier !== settledIdentifier || !matches)) return;
    window.sessionStorage.removeItem(START_KEY);
    if (!matches || settledIdentifier) return;
    // Allow a slow SDK load only if the document opened at the destination, before any SPA navigation.
    const now = Date.now();
    const docStart = window.performance?.timeOrigin;
    const [navigation] = window.performance?.getEntriesByType?.("navigation") ?? [];
    const newDocument = at < docStart && docStart <= now &&
      navigation?.name && atDestination(navigation.name);
    const fresh = newDocument ? docStart - at <= TRANSITION_TTL_MS : now >= at && now - at <= TRANSITION_TTL_MS;
    if (!fresh) return;
    const start = { from: "", to: "", step: "start", at: newDocument ? now : at };
    if (restarted === true) return { ...start, restarted };
    if (navigation && (navigation as PerformanceNavigationTiming).type !== "navigate") return;
    if (formKey === key && typeof startIdentifier === "string" && startIdentifier) return { ...start, startIdentifier };
    if (typeof editId === "string" && editId) return { ...start, editId };
  } catch {
    // Restricted storage still allows the in-memory transition.
  }
}

/** Test helper: forget pending step transitions. */
export function resetStepTransitions(): void {
  transitions.clear();
}

function kebab(step: string): string {
  return step.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`).replace(/^-/, "");
}

export function readSlug(routing: AuthRouting, path: string | undefined, location: Location): string {
  if (routing === "hash") {
    const hash = location.hash.replace(/^#\/?/, "");
    return hash;
  }
  if (routing === "virtual") return "";
  const base = pathPrefix(path ?? "");
  let pathname = normalizedPath(location.pathname);
  if (base && pathname.startsWith(base)) pathname = pathname.slice(base.length);
  return pathname.replace(/^\//, "");
}

function keptSearch(names: readonly string[] = [], attemptId?: string, sessionId?: string): string {
  const current = new URLSearchParams(window.location.search);
  const kept = new URLSearchParams();
  for (const name of names) {
    const value = name === "__orbit_attempt" && attemptId ? attemptId : current.get(name);
    if (value) kept.set(name, value);
  }
  if (sessionId) kept.set("__orbit_session", sessionId);
  const search = kept.toString();
  return search ? `?${search}` : "";
}

// With what the URL keeps: a page opened with another invitation is not the one that was left.
function transitionKeyFor(routing: AuthRouting, path?: string, keepParams?: readonly string[]) {
  return typeof window === "undefined" ? "" : `${routing}:${path ?? ""}:${keepParams?.join(",")}:${keptSearch(keepParams)}`;
}

// Only the history entry where the attempt finished may resume its enrollment.
export function enrollmentOwner(path?: string): string | undefined {
  try {
    const marker = window.history.state?.__orbitMfa;
    if (marker?.href !== window.location.href || marker.path !== path || typeof marker.sessionId !== "string") return;
    return marker.sessionId;
  } catch {
    return;
  }
}

// A pushed setup page cannot edit the preceding history entry on restart or completion.
// Keep its owner revocable across document loads in this tab.
const ENROLLMENT_KEY = "orbitid:auth:enrollment";
let localOwner: string | undefined;

function rememberOwner(id?: string) {
  localOwner = id;
  try {
    if (id) window.sessionStorage.setItem(ENROLLMENT_KEY, id);
    else window.sessionStorage.removeItem(ENROLLMENT_KEY);
  } catch {
    // Restricted storage still allows same-document Back.
  }
}

export function validEnrollment(orbit: OrbitInstance, id: string): boolean {
  if (!selectedSession(orbit, id)) return false;
  try {
    return window.sessionStorage.getItem(ENROLLMENT_KEY) === id;
  } catch {
    return localOwner === id;
  }
}

function saveEnrollment(path?: string, sessionId?: string) {
  if (typeof window === "undefined") return;
  try {
    const state = { ...window.history.state };
    if (sessionId) {
      delete state.__orbitRestart;
      state.__orbitMfa = { path, sessionId, href: window.location.href };
    } else if (state.__orbitMfa) delete state.__orbitMfa;
    else return;
    window.history.replaceState(state, "");
  } catch {
    // Restricted history still allows the mounted form to finish.
  }
}

export function clearEnrollment(sessionId?: string) {
  for (const [key, transition] of transitions) {
    if (sessionId && transition.sessionId === sessionId) transitions.delete(key);
  }
  rememberOwner();
  saveEnrollment();
  forgetCallback();
}

/** A router can remount before the address bar contains the new slug or attempt id. */
export function pendingTransition(routing: AuthRouting, path?: string, keepParams?: readonly string[]): StepTransition | undefined {
  if (typeof window === "undefined") return;
  if (routing === "virtual") {
    const sessionId = keepParams?.includes("__orbit_attempt") && enrollmentOwner(path);
    if (sessionId) return { from: "", to: "", step: "setup-mfa", at: Date.now(), sessionId };
    return;
  }
  const key = transitionKeyFor(routing, path, keepParams);
  const pending = transitions.get(key);
  if (!pending) return;
  const slug = readSlug(routing, path, window.location);
  // Once the destination is visible its own session id is authoritative.
  if (pending.sessionId && (slug === pending.to || callbackStatus())) {
    transitions.delete(key);
    return;
  }
  if (pending.startIdentifier && slug === pending.to && !atDestination(normalizedPath(path ?? "") + keptSearch(keepParams))) {
    transitions.delete(key);
    return;
  }
  const fresh = Date.now() - pending.at < TRANSITION_TTL_MS && !(pending.restarted && callbackStatus());
  if (fresh && (slug === pending.from || slug === pending.to)) return pending;
  transitions.delete(key);
}

/** An expired step can restart before the router has replaced the old slug. */
export function restartForm(
  routing: AuthRouting,
  path: string,
  keepParams: readonly string[],
  api: InvitationLinkOptions,
  allowedRedirectOrigins: RedirectAllowlistOptions["allowedRedirectOrigins"],
) {
  rememberOwner();
  saveEnrollment();
  const url = new URL(returnUrl()!);
  // A sign-in handoff drops the ticket. Keep its validated destination on a provider or email-link retry.
  const status = callbackStatus();
  const keepTarget = (url.searchParams.get("__orbit_ticket") || status?.startsWith("needs_") || isEmailLinkFailure(status)) &&
    safeRedirectUrlFromLocation({ allowedRedirectOrigins });
  if (status && !keepTarget && !invitationLinkFromLocation(api)) url.searchParams.delete("redirect_url");
  if (!keepParams.includes("__orbit_ticket")) url.searchParams.delete("__orbit_ticket");
  window.history.replaceState({ ...window.history.state, __orbitRestart: url.href }, "", url);
  if (routing === "virtual") return;
  saveTransition(transitionKeyFor(routing, path, keepParams), {
    from: readSlug(routing, path, window.location), to: "", step: "start", at: Date.now(), restarted: true,
  });
  const target = normalizedPath(path) + keptSearch(keepParams);
  saveStart(target);
  return target;
}

/**
 * Step state machine with optional URL mirroring (`path` / `hash`) and back/forward support.
 * Steps are ordinary strings; the component decides how each renders.
 */
export function useStep<TStep extends string>({
  routing = "path",
  path,
  steps,
  initialStep,
  callbackStep,
  slugFor,
  keepParams,
}: StepRoutingOptions<TStep>): StepRouting<TStep> {
  const runtime = useAuthRuntime();
  const expire = useContext(EnrollmentContext)?.expire;
  const slugify = useMemo(() => slugFor ?? ((step: TStep) => (step === "start" ? "" : kebab(step))), [slugFor]);
  const transitionKey = transitionKeyFor(routing, path, keepParams);

  const stepFromLocation = useCallback((): TStep | null => {
    if (typeof window === "undefined" || routing === "virtual") return null;
    const slug = readSlug(routing, path, window.location);
    return steps.find((step) => slugify(step) === slug) ?? (slug ? null : initialStep);
  }, [routing, path, steps, slugify, initialStep]);

  const [transition] = useState(() => {
    if (typeof window === "undefined") return;
    const pending = pendingTransition(routing, path, keepParams);
    // A new attempt may already be on its way out of the restarted history entry.
    if (!keepParams?.includes("__orbit_attempt") || (pending && !pending.editId && !pending.startIdentifier)) return pending;
    if (window.history.state?.__orbitRestart === window.location.href) {
      return { step: "start", restarted: true, from: "", to: "", at: Date.now() };
    }
    if (routing === "virtual") return;
    const start = takeStart(transitionKey);
    // Keep the single-use handoff through Strict Mode's repeated initializer.
    if (start) saveTransition(transitionKey, start);
    return start ?? pending;
  });
  useEffect(() => {
    // Keep the restart local to this history entry if the user reloads it.
    if (transition?.restarted && window.history.state?.__orbitRestart !== window.location.href) {
      window.history.replaceState({ ...window.history.state, __orbitRestart: window.location.href }, "");
    }
  }, [transition]);
  useEffect(() => {
    // Once mounted, the form holds the edit id or identifier. A later visit to this URL starts afresh.
    if ((transition?.editId || transition?.startIdentifier) && transitions.get(transitionKey) === transition) {
      transitions.delete(transitionKey);
    }
  }, [transition, transitionKey]);

  const [step, setStepState] = useState<TStep>(() => {
    if (transition) return transition.step as TStep;
    // The bare URL names no step when the form opens: it shows wherever the attempt is. Later, it names the first one.
    const slug = typeof window === "undefined" ? "" : readSlug(routing, path, window.location);
    const fromLocation = slug ? stepFromLocation() : null;
    // The callback step reads the answer itself.
    if (callbackStep && fromLocation !== "sso-callback") return callbackStep;
    return fromLocation ?? initialStep;
  });

  const [sessionId, setSessionId] = useState(() =>
    step === "setup-mfa" ? transition?.sessionId ?? param("__orbit_session") ?? undefined : undefined,
  );

  // A link can land directly on success without calling setStep.
  useEffect(() => {
    if (step === "success" && keepParams?.includes("__orbit_attempt")) forgetCallback();
  }, [step, keepParams]);

  const setStep = useCallback(
    (next: TStep, ownerId?: string, { startIdentifier, replace }: StepOptions = {}) => {
      const sessionId = next === "setup-mfa" ? ownerId : undefined;
      setSessionId(sessionId);
      setStepState(next);
      const slug = slugify(next);
      // Restarting or finishing the attempt ends ownership by the link.
      const finished = !slug || next === "success" || next === "setup-mfa";
      if (finished) forgetCallback();
      if (routing === "virtual") {
        if (keepParams?.includes("__orbit_attempt")) saveEnrollment(path, sessionId);
        return;
      }
      if (typeof window === "undefined") return;
      if (sessionId && !replace) {
        saveEnrollment(path, sessionId);
        rememberOwner(sessionId);
      }
      const editId = !slug ? ownerId : undefined;
      const owner = finished ? undefined : ownerId;
      const search = keptSearch(keepParams, owner, sessionId);
      const key = transitionKeyFor(routing, path, keepParams);
      // A remount can resume the same factor before the router has written its URL.
      if (owner && transition?.attemptId === owner && transition.step === next && transitions.get(key) === transition) return;
      saveTransition(key, {
        from: readSlug(routing, path, window.location),
        to: slug,
        step: next,
        at: Date.now(),
        attemptId: owner,
        sessionId,
        editId,
        startIdentifier,
      });
      const base = path ?? window.location.pathname;
      const pathname = routing === "path" && slug ? `${pathPrefix(base)}/${slug}` : normalizedPath(base);
      const hash = routing === "hash" && slug ? `#/${slug}` : "";
      const target = pathname + search + hash;
      // A router may remount the form on every navigation, including a resumed step.
      if (!editId && atDestination(target)) return;
      if (editId || startIdentifier) saveStart(target, editId, startIdentifier, key);
      runtime.navigate(target, { replace });
      // A synchronous push has settled. An immediate Back remount must read the previous entry.
      if ((owner || sessionId) && atDestination(target)) transitions.delete(key);
    },
    [routing, path, slugify, runtime, keepParams, transition],
  );

  useEffect(() => {
    if (routing === "virtual" || typeof window === "undefined") return;
    const start = normalizedPath(path ?? "") + keptSearch(keepParams);
    // Give a remount a frame to take the draft, including when the router arrives late.
    let frame: number | undefined;
    const scheduleCleanup = (pending: StepTransition) => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(function check() {
        if (transitions.get(transitionKey) !== pending) return;
        // A delayed pushState doesn't fire a navigation event.
        if (!atDestination(start) && Date.now() - pending.at < TRANSITION_TTL_MS) {
          frame = window.requestAnimationFrame(check);
          return;
        }
        transitions.delete(transitionKey);
        takeStart(transitionKey, pending.startIdentifier);
      });
    };
    const draft = transitions.get(transitionKey);
    if (step === "start" && draft?.startIdentifier) scheduleCleanup(draft);
    const sync = () => {
      const pending = transitions.get(transitionKey);
      if (pending?.startIdentifier && atDestination(start)) scheduleCleanup(pending);
      else transitions.delete(transitionKey);
      // Back can reach the consumed step after Start over has revoked its enrollment.
      const saved = expire && enrollmentOwner(path);
      if (saved && !validEnrollment(runtime.orbit, saved)) return expire();
      // A remount checks the old attempt ID in InitialCheck. Keep a mounted form from editing it after success too.
      if (expire && step === "success" && runtime.orbit.session?.status === "active" && param("__orbit_attempt")) return expire();
      const next = stepFromLocation();
      if (next) {
        setSessionId(next === "setup-mfa" ? param("__orbit_session") ?? undefined : undefined);
        setStepState(next);
      }
    };
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, [routing, stepFromLocation, transitionKey, path, keepParams, step, runtime.orbit, expire]);

  return {
    step, setStep, sessionId, slug: slugify(step), editId: transition?.editId, transitionAttemptId: transition?.attemptId,
    startIdentifier: transition?.startIdentifier, restarted: transition?.restarted,
  };
}

/** Keep the current setup mounted while replacing a history entry for a consumed step. */
export function useEnrollmentStep<TStep extends string>(
  { step, setStep, sessionId }: StepRouting<TStep | "setup-mfa">,
  pendingSessionId: string | null,
) {
  const restore = pendingSessionId && step !== "setup-mfa" && step !== "sso-callback";
  useEffect(() => {
    if (restore) setStep("setup-mfa", pendingSessionId, { replace: true });
  }, [restore, pendingSessionId, setStep]);

  if (restore) return { step: "setup-mfa" as const, sessionId: pendingSessionId };
  // A different setup URL cannot transfer ownership of this enrollment.
  return { step, sessionId: pendingSessionId && pendingSessionId !== sessionId ? undefined : sessionId };
}
