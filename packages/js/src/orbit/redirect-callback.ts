import { invitationRedirectUrl, type InvitationLinkOptions } from "@orbitid/shared";
import { inBrowser } from "../util/browser";
import { isOrbitAPIResponseError } from "../util/errors";
import { validateRedirectUrl } from "../util/url";
import { commitPendingSignInStrategy } from "../util/last-used-strategy";
import type { Client } from "../resources/client";
import type { SignUp } from "../resources/sign-up";
import { isNavigationTarget } from "./navigation";
import type {
  HandleRedirectCallbackParams,
  HandleRedirectCallbackResult,
  OrbitIDOptions,
  SetActiveParams,
  SetActiveResult,
} from "./types";

export interface RedirectCallbackContext {
  readonly options: OrbitIDOptions;
  readonly api: InvitationLinkOptions;
  client(): Client | null;
  /** The always-usable sign-up resource (mirrors the `OrbitID.signUp` getter). */
  signUp(): SignUp;
  refreshClient(): Promise<Client | null>;
  setActive(params: SetActiveParams): Promise<SetActiveResult>;
  navigate(to: string, options?: { replace?: boolean }): void;
}

/**
 * Handles the OAuth/SAML return on the app's origin (the server has already set the client cookie):
 * completes the pending sign-in/up, follows transferable OAuth attempts into sign-up, and routes
 * `needs_second_factor` / `needs_new_password` attempts back into the sign-in UI.
 */
export async function handleRedirectCallback(
  ctx: RedirectCallbackContext,
  params: HandleRedirectCallbackParams = {},
): Promise<HandleRedirectCallbackResult> {
  await ctx.refreshClient();
  const signIn = ctx.client()?.signIn ?? null;
  const signUp = ctx.client()?.signUp ?? null;
  // The form these lead to may be a full page load away. Tell it, as the server told this page, that it continues an
  // attempt; or why the provider's answer was refused, which ends one.
  const here = new URLSearchParams(inBrowser ? window.location.search : "");
  const refused = here.get("__orbit_error");
  const status = here.get("__orbit_status");
  const attempt = here.get("__orbit_attempt");
  const ticket = here.get("__orbit_ticket") ?? undefined;
  // Existing accounts return through Accept without a separate sign-up ticket.
  const redirectUrl = here.get("redirect_url");
  const validated = invitationRedirectUrl(redirectUrl, ctx.api) ?? validateRedirectUrl(redirectUrl);
  const callbackTarget = validated && isNavigationTarget(validated) ? validated : null;
  const signInTarget = params.signInForceRedirectUrl ?? callbackTarget ?? ctx.options.afterSignInUrl ?? params.signInFallbackRedirectUrl;
  const signUpTarget =
    params.signUpForceRedirectUrl ?? callbackTarget ?? ctx.options.afterSignUpUrl ?? params.signUpFallbackRedirectUrl ?? signInTarget;
  const continueAt = (url: string, redirectUrl: string | undefined, status: string | null, owner?: string | null, invitation?: string) => {
    const answer = {
      __orbit_ticket: invitation,
      identifier: here.get("identifier"),
      redirect_url: redirectUrl,
      __orbit_status: refused ? null : status,
      __orbit_attempt: refused || status === "complete" ? null : owner,
      __orbit_session: !refused && status === "complete" ? owner : null,
      __orbit_error: refused,
      __orbit_error_message: null,
      transfer: null,
    };
    // A configured form URL may already contain a default destination or a previous answer.
    const path = url.split(/[?#]/, 1)[0]!;
    const hash = url.indexOf("#");
    const search = new URLSearchParams(url.slice(path.length, hash < 0 ? undefined : hash));
    for (const [name, value] of Object.entries(answer)) {
      if (value) search.set(name, value);
      else if (name !== "redirect_url") search.delete(name);
    }
    ctx.navigate(path + (search.size ? `?${search}` : "") + (hash < 0 ? "" : url.slice(hash)), { replace: true });
    return { signIn, signUp };
  };
  const signInUrl = ctx.options.signInUrl ?? "/sign-in";
  const continueSignUp = (status: string, owner?: string | null) =>
    continueAt(
      // The invitation that lets this sign-up in also lets it start again.
      params.continueSignUpUrl ?? ctx.options.signUpUrl ?? "/sign-up",
      signUpTarget,
      status,
      owner,
      ticket,
    );
  /** Goes on with a new session, unless it still has to enrol a second factor: only the form can do that. */
  const finish = async (sessionId: string, target: string | undefined, enrol: (id: string) => HandleRedirectCallbackResult) => {
    await ctx.setActive({ session: sessionId });
    const session = ctx.client()?.sessions.find((candidate) => candidate.id === sessionId);
    if (session?.status === "pending") return enrol(sessionId);
    ctx.navigate(target ?? "/", { replace: true });
    return { signIn, signUp };
  };
  const enrolAtSignIn = (id: string) => continueAt(signInUrl, signInTarget, "complete", id);
  const enrolAtSignUp = (id: string) => continueSignUp("complete", id);

  const continueSignIn = (status: string, owner?: string | null) => {
    const url = status === "needs_new_password" ? params.resetPasswordUrl ?? signInUrl
      : (status === "needs_second_factor" ? params.secondFactorUrl : params.firstFactorUrl) ?? params.continueSignInUrl ?? signInUrl;
    return continueAt(url, ticket ? signUpTarget : signInTarget, status, owner);
  };

  // Route the answer as received, even when the client now holds a different attempt.
  if (refused) return ticket ? continueSignUp("") : continueAt(signInUrl, signInTarget, null);
  if (status === "verified" || status === "expired" || status === "failed" || status === "different_browser") {
    // Only the destination form can check the link's owner or the session it created.
    const forSignUp = attempt === signUp?.id || attempt?.startsWith("sua_") ||
      (ticket && attempt !== signIn?.id && !attempt?.startsWith("sia_"));
    return forSignUp ? continueSignUp(status, attempt) : continueAt(signInUrl, signInTarget, status, attempt);
  }
  if (status === "missing_requirements") return continueSignUp(status, attempt);
  if (status?.startsWith("needs_")) return continueSignIn(status, attempt);
  const transferable = signIn?.firstFactorVerification?.status === "transferable";
  if (status === "transferable" || (!status && transferable)) {
    const restart = () => ticket ? continueSignUp("transferable", attempt) : continueAt(signInUrl, signInTarget, "transferable", attempt);
    if (!signIn || !transferable || (status && (!attempt || attempt !== signIn.id))) return restart();
    let transferred;
    try {
      transferred = await ctx.signUp().create({ transfer: true, transferSignInId: signIn.id, ticket });
    } catch (error) {
      if (!isOrbitAPIResponseError(error) || error.code !== "client_state_invalid") throw error;
      await ctx.refreshClient();
      return restart();
    }
    if (transferred.status === "complete" && transferred.createdSessionId) {
      await finish(transferred.createdSessionId, signUpTarget, enrolAtSignUp);
    } else {
      continueSignUp(transferred.status ?? "", transferred.id);
    }
    return { signIn, signUp: transferred };
  }

  // A provider's callback owns one pending session. Never select another tab's session or
  // completed attempt. Keep even a stale answer intact so the form can offer Start over.
  const session = ctx.client()?.session;
  const complete = status === "complete";
  const expected = here.get("__orbit_session");
  const pendingAttempt = complete && ctx.client()?.sessions.some(({ id, status }) =>
    status === "pending" && (id === signUp?.createdSessionId || id === signIn?.createdSessionId),
  );
  if (complete && (expected !== null || session?.status === "pending" || pendingAttempt)) {
    const enrol = ticket ? enrolAtSignUp : enrolAtSignIn;
    if (!expected || session?.id !== expected || session.status !== "pending") return enrol(expected ?? "");
    return finish(expected, ticket ? signUpTarget : signInTarget, enrol);
  }
  if (signUp?.status === "complete" && signUp.createdSessionId) {
    return finish(signUp.createdSessionId, signUpTarget, enrolAtSignUp);
  }
  if (signIn?.status === "complete" && signIn.createdSessionId) {
    // The provider leg remembered its strategy before navigating away; now that the session exists
    // it is the visitor's last-used sign-in method.
    const result = await finish(signIn.createdSessionId, signInTarget, enrolAtSignIn);
    commitPendingSignInStrategy();
    return result;
  }
  // The server no longer lists a finished attempt, only the session it left. An invitation means it was a sign-up.
  if (session && complete) {
    return ticket
      ? finish(session.id, signUpTarget, enrolAtSignUp)
      : finish(session.id, signInTarget, enrolAtSignIn);
  }
  if (signIn && signIn.status !== "complete") return continueSignIn(signIn.status, signIn.id);
  if (signUp && signUp.status !== "complete") return continueSignUp(signUp.status ?? "", signUp.id);
  ctx.navigate(params.signInFallbackRedirectUrl ?? ctx.options.afterSignInUrl ?? "/", { replace: true });
  return { signIn, signUp };
}
