import { opensInvitation } from "../../../lib/redirects";
import { errorMessage, invitationApi } from "./api";
import type { AuthRouting, VerificationLike } from "./types";
import type { AuthRuntime, OrbitInstance, TranslateFn } from "./w6";

export function param(name: string): string | null {
  return typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get(name);
}

/** How a provider login or an emailed link ended, when this page is where it returned to. */
export function callbackStatus(): string | null {
  return param("__orbit_status");
}

export function isEmailLinkFailure(status: string | null): boolean {
  return status === "expired" || status === "failed" || status === "different_browser";
}

/** The provider verification belongs to the sign-in until sign-up consumes it. */
export function isTransfer(): boolean {
  const status = callbackStatus();
  if (status) return status === "transferable";
  const transfer = param("transfer");
  return transfer === "1" || transfer === "true";
}

/** Keep the current step but bind it to the replacement attempt, dropping the previous callback. */
export function replaceAttempt(id: string): void {
  const url = new URL(returnUrl()!);
  url.searchParams.set("__orbit_attempt", id);
  window.history.replaceState(window.history.state, "", url);
}

/**
 * Why it was refused, in our words: the URL also carries the server's message, but anyone can write a URL, so only the
 * code is used.
 */
export function callbackError(t: TranslateFn): string | null {
  const code = param("__orbit_error");
  if (code) return errorMessage(t, { code });
  // An emailed link reports only how it went.
  const status = callbackStatus();
  if (status === "different_browser") return t("unstable__errors.link_different_browser");
  if (status === "expired" || status === "failed") return errorMessage(t, { code: `verification_${status}` });
  return null;
}

/** A link may have been opened after another attempt replaced its owner on this client. */
export function linkAttemptError(
  t: TranslateFn,
  attempt: { id?: string; status: string; abandonAt?: number } | null | undefined,
  ownedId?: string,
): string | null {
  const linkedId = param("__orbit_attempt");
  const status = callbackStatus();
  const owner = ownedId ?? linkedId;
  if (status === "different_browser" && (owner || attempt?.id)) return t("unstable__errors.link_different_browser");
  if (!linkedId && (status === "verified" || (attempt?.id && isEmailLinkFailure(status)))) {
    return t("unstable__errors.link_superseded");
  }
  if (!owner) return null;
  if (
    (linkedId && linkedId !== owner) || attempt?.id !== owner || attempt.status === "abandoned" ||
    attempt.status === "expired" || (attempt.abandonAt != null && attempt.abandonAt <= Date.now())
  ) {
    return t("unstable__errors.link_superseded");
  }
  return null;
}

/** Whether this page's URL holds the ticket of an invitation. */
export function carriesInvitation(): boolean {
  return param("__orbit_ticket") !== null;
}

const ANSWER_PARAMS = ["transfer", "__orbit_status", "__orbit_attempt", "__orbit_session", "__orbit_error", "__orbit_error_message"];

/** A handoff replaces the previous answer and keeps the form's default destination unless it supplies a new one. */
export function handoffUrl(url: string, params: Record<string, string | null | undefined>): string {
  const path = url.split(/[?#]/, 1)[0]!;
  const hash = url.indexOf("#");
  const search = new URLSearchParams(url.slice(path.length, hash < 0 ? undefined : hash));
  for (const name of [...ANSWER_PARAMS, "__orbit_ticket", "identifier"]) search.delete(name);
  if (params.redirect_url) search.delete("redirect_url");
  for (const [name, value] of Object.entries(params)) {
    if (value) search.set(name, value);
  }
  return path + (search.size ? `?${search}` : "") + (hash < 0 ? "" : url.slice(hash));
}

/** This page's URL for a provider to return to, without how an earlier round trip ended. */
export function returnUrl(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const url = new URL(window.location.href);
  for (const name of ANSWER_PARAMS) {
    if (url.searchParams.has(name)) url.searchParams.delete(name);
  }
  return url.toString();
}

/** Where an emailed link comes back to: this form's first page, which finds the step the attempt is on. */
export function formUrl(routing: AuthRouting | undefined, path: string): string | undefined {
  const here = returnUrl();
  if (!here || routing === "virtual") return here;
  const url = new URL(here);
  url.hash = "";
  if (routing !== "hash") url.pathname = path;
  return url.toString();
}

/** Takes the provider's answer out of the address bar, once it no longer says where the form is. */
export function forgetCallback(): void {
  if (typeof window === "undefined" || !ANSWER_PARAMS.some((name) => param(name) !== null)) return;
  window.history.replaceState(window.history.state, "", returnUrl());
}

/**
 * Whether a form that mounts now continues the attempt the browser still has. It does on the way back from a provider
 * and when it mounts in an app that had already loaded the SDK. A page that is still loading starts over, and so does
 * any an invitation led to: the attempt may be hours old, somebody else's, or without the invitation this link brings.
 */
export function continuesAttempt(loadedBefore: boolean, orbit: OrbitInstance): boolean {
  if (callbackStatus()) return true;
  return loadedBefore && !startsFresh(orbit);
}

function startsFresh(orbit: OrbitInstance): boolean {
  return !!param("__orbit_error") || carriesInvitation() || opensInvitation(invitationApi(orbit));
}

/** A fresh invitation belongs to its recipient. Only a completed callback or the enrolment step can resume it. */
export function pendingEnrollment({ session, orbit }: AuthRuntime, step: string, confirmedId?: string): string | null {
  if (confirmedId) return confirmedId;
  // A factor URL alone cannot claim a pending session while waiting for its attempt.
  return step === "start" && session?.status === "pending" && !callbackStatus() && !startsFresh(orbit) ? session.id : null;
}

/** Whether the server has sent a code or link for this verification that can still be used. */
export function isSent(verification: VerificationLike | null | undefined): boolean {
  // The server also describes a verification it has yet to send: that one has no expiry.
  return verification?.status === "unverified" && (verification.expire_at ?? 0) > Date.now();
}
