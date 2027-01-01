import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  errorMessage,
  invitationApi,
  currentClient,
  factorsOf,
  isTransferable,
  pickSignIn,
  signInAttemptFirstFactor,
  signInAttemptSecondFactor,
  signInAuthenticateWithPasskey,
  signInAuthenticateWithRedirect,
  signInCreate,
  signInPrepareFirstFactor,
  signInPrepareSecondFactor,
  signInResetPassword,
  toAuthError,
} from "../_shared/api";
import { callbackError, callbackStatus, forgetCallback, formUrl, linkAttemptError, param, pendingEnrollment, replaceAttempt, returnUrl } from "../_shared/callback";
import { useAuthRuntime, type SignInFactorView } from "../_shared/w6";
import { OrbitIDOptionsContext } from "../../../provider";
import type { SignInProps, SignInResource } from "../_shared/types";
import { invitationLinkFromLocation, safeRedirectUrlFromLocation } from "../../../lib/redirects";
import { type SignInStep, type SignInFlow } from "./flow-steps";
import { hasOtherAttempt, isUnidentifiedPasskey, secondFactorToAsk, takesFirstFactor, useResumedStep } from "./resume";
import { EnrollmentContext } from "../_shared/loading";
import { useActivation } from "../_shared/use-activation";
import type { StepRouting } from "../_shared/use-step";
import { useLinkPoll } from "../_shared/use-link-poll";

export function useSignInFlow(
  props: SignInProps,
  { step, setStep, sessionId, restarted, startIdentifier }: StepRouting<SignInStep>,
  /** Whether to continue the attempt the client holds. */
  resume: boolean,
): SignInFlow {
  const runtime = useAuthRuntime();
  const enrollment = useContext(EnrollmentContext);
  const options = useContext(OrbitIDOptionsContext);
  const { orbit, t } = runtime;
  const [currentSignIn, setSignIn] = useState<SignInResource | null>(() => (resume && !restarted && !enrollment?.sessionId ? pickSignIn(orbit, null) : null));
  // Even a matching URL or router transition can refer to a passkey prompt that never identified anyone.
  const signIn = step === "choose-strategy" && isUnidentifiedPasskey(currentSignIn) ? null : currentSignIn;
  const [identifierDraft, setIdentifierDraft] = useState(
    startIdentifier ?? props.initialValues?.identifier ?? props.initialValues?.emailAddress ??
      props.initialValues?.phoneNumber ?? props.initialValues?.username ?? "",
  );
  const [error, setError] = useState<string | null>(() => callbackError(t));
  /** One-time explanation for the step that follows an automatic route (for example after a reset). */
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(() => {
    if (step === "setup-mfa") return sessionId ?? null;
    return !signIn && !restarted ? pendingEnrollment(runtime, step, enrollment?.sessionId) : null;
  });
  const [setupCompleted, setSetupCompleted] = useState(false);

  const redirectTarget = useMemo(
    () =>
      props.forceRedirectUrl ??
      options.signInForceRedirectUrl ??
      invitationLinkFromLocation(invitationApi(orbit)) ??
      safeRedirectUrlFromLocation({ allowedRedirectOrigins: options.allowedRedirectOrigins }) ??
      props.fallbackRedirectUrl ??
      options.signInFallbackRedirectUrl ??
      undefined,
    [orbit, props.forceRedirectUrl, props.fallbackRedirectUrl, options.signInForceRedirectUrl, options.signInFallbackRedirectUrl],
  );

  const linkUrl = formUrl(props.routing, props.path ?? "/sign-in");
  const signInRef = useRef(signIn);
  signInRef.current = signIn;

  // Creation can prepare a factor and navigate before React renders the new resource.
  const owner = useRef(signIn?.id);
  const handledEntry = useRef(restarted);
  const { activate: complete, reset, retryActivation, manualOnly } = useActivation<SignInResource>(runtime, {
    redirectTarget, setBusy, setError, setStep,
    onComplete: (next, pendingId) => {
      setPendingSessionId(pendingId);
      handledEntry.current = true;
      stopPolling();
      owner.current = undefined;
      setSignIn(next);
    },
  });
  const go = useCallback((next: SignInStep, identifier?: string) => {
    if (next === "start") {
      reset();
      setPendingSessionId(null);
      owner.current = undefined;
      setSignIn(null);
      if (identifier) setIdentifierDraft(identifier);
    }
    setStep(next, owner.current, { startIdentifier: identifier });
  }, [setStep, reset]);

  const waiting = !manualOnly && step === "email-link" ? signIn : null;
  const { pollCompletion, stopPolling } = useLinkPoll(runtime, waiting, pickSignIn, setError, async (next): Promise<void> => {
    if (next.status === "complete") return complete(next);
    setSignIn(next);
    if (next.status === "needs_new_password") go("reset-password");
    else if (next.status === "needs_second_factor") await enterSecondFactor(next);
  }, retryActivation);

  const run = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T | null> => {
      const stale = linkAttemptError(t, orbit.signIn ?? orbit.client?.signIn, owner.current);
      if (stale) {
        stopPolling();
        setError(stale);
        return null;
      }
      setBusy(true);
      setError(null);
      try {
        return await action();
      } catch (caught) {
        setError(errorMessage(t, caught));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [orbit, t, stopPolling],
  );

  const enterSecondFactor = useCallback(
    async (next: SignInResource, replace = false) => {
      setSignIn(next);
      const { factor: preferred, alreadySent } = secondFactorToAsk(next);
      if (!alreadySent && (preferred?.strategy === "phone_code" || preferred?.strategy === "email_code")) {
        await run(() =>
          signInPrepareSecondFactor(orbit, {
            strategy: preferred.strategy,
            ...(preferred.phone_number_id ? { phoneNumberId: preferred.phone_number_id } : {}),
            ...(preferred.email_address_id ? { emailAddressId: preferred.email_address_id } : {}),
          }),
        );
      }
      setStep("second-factor", owner.current, { replace });
    },
    [orbit, run, setStep],
  );

  useResumedStep(step, signIn, {
    hasSession: Boolean(runtime.session),
    heldId: runtime.signIn?.id,
    replaceStep: (next) => setStep(next, owner.current, { replace: true }),
    enterSecondFactor,
    startOver: () => {
      if (step === "reset-password") setError(t("signIn.resetPassword.startOver"));
      go("start");
    },
  });

  const route = useCallback(
    async (next: SignInResource | null, options: { autoPrepare?: boolean } = {}) => {
      if (!next) return;
      setSignIn(next);
      if (isTransferable(next)) {
        go("transfer");
        return;
      }
      if (next.status === "complete") {
        await complete(next);
        return;
      }
      if (next.status === "needs_second_factor") {
        await enterSecondFactor(next);
        return;
      }
      if (next.status === "needs_new_password") {
        go("reset-password");
        return;
      }
      if (next.status === "needs_first_factor") {
        const factors = factorsOf(next, "first");
        if (factors.some((factor) => factor.strategy === "password")) {
          go("password");
          return;
        }
        const emailCode = factors.find((factor) => factor.strategy === "email_code");
        const emailLink = factors.find((factor) => factor.strategy === "email_link");
        const phoneCode = factors.find((factor) => factor.strategy === "phone_code");
        if (options.autoPrepare !== false && emailCode) {
          const prepared = await run(() =>
            signInPrepareFirstFactor(orbit, {
              strategy: "email_code",
              ...(emailCode.email_address_id ? { emailAddressId: emailCode.email_address_id } : {}),
            }).then((result) => result.signIn),
          );
          if (prepared) setSignIn(prepared);
          go("email-code");
          return;
        }
        if (options.autoPrepare !== false && emailLink) {
          const prepared = await run(() =>
            signInPrepareFirstFactor(orbit, {
              strategy: "email_link",
              redirectUrl: linkUrl,
              ...(emailLink.email_address_id ? { emailAddressId: emailLink.email_address_id } : {}),
            }).then((result) => result.signIn),
          );
          if (prepared) setSignIn(prepared);
          go("email-link");
          return;
        }
        if (options.autoPrepare !== false && phoneCode) {
          const prepared = await run(() =>
            signInPrepareFirstFactor(orbit, {
              strategy: "phone_code",
              ...(phoneCode.phone_number_id ? { phoneNumberId: phoneCode.phone_number_id } : {}),
            }).then((result) => result.signIn),
          );
          if (prepared) setSignIn(prepared);
          go("phone-code");
          return;
        }
        go("choose-strategy");
        return;
      }
      go("start");
    },
    [complete, enterSecondFactor, go, orbit, run, linkUrl],
  );

  const authenticateWithRedirect = useCallback(
    async (strategy: string, extra: Record<string, unknown> = {}) => {
      const redirectUrl = returnUrl();
      // This leaves for the provider. Going to a step as well would call that navigation off.
      await run(() =>
        signInAuthenticateWithRedirect(orbit, {
          strategy,
          redirectUrl,
          redirectUrlComplete: redirectTarget,
          ...extra,
        }),
      );
    },
    [orbit, run, redirectTarget],
  );

  const create = useCallback(
    async (params: Record<string, unknown>, options: { route?: boolean } = {}) => {
      owner.current = undefined;
      forgetCallback();
      const result = await run(() => signInCreate(orbit, params));
      const next = result?.signIn ?? null;
      if (next) {
        owner.current = next.id;
        // Domain discovery prepares a redirect to the server's default home, before resolving a user.
        const factors = factorsOf(next, "first");
        const enterprise = next.first_factor_verification?.strategy === "enterprise_sso" ||
          (factors.length === 1 && factors[0]?.strategy === "enterprise_sso");
        if (typeof params.identifier === "string" && next.status === "needs_first_factor" && enterprise) {
          await authenticateWithRedirect("enterprise_sso", { identifier: params.identifier });
          return null;
        }
        // The chooser selects a factor as soon as create resolves, before React renders the attempt.
        signInRef.current = next;
        setSignIn(next);
        setIdentifierDraft(next.identifier ?? identifierDraft);
        if (options.route !== false) await route(next);
      }
      return next;
    },
    [orbit, run, route, identifierDraft, authenticateWithRedirect],
  );

  const prepareFirstFactor = useCallback(
    async (strategy: string, extra: Record<string, unknown> = {}) => {
      const next = await run(() =>
        signInPrepareFirstFactor(orbit, { strategy, ...(strategy === "email_link" ? { redirectUrl: linkUrl } : {}), ...extra }).then((result) => result.signIn),
      );
      if (next) setSignIn(next);
      return next;
    },
    [orbit, run, linkUrl],
  );

  const attemptFirstFactor = useCallback(
    async (params: Record<string, unknown>) => {
      setNotice(null);
      const next = await run(() =>
        signInAttemptFirstFactor(orbit, params).then((result) => result.signIn),
      );
      if (next) {
        setSignIn(next);
        if (next.status === "complete") await complete(next);
        else if (next.status === "needs_second_factor") await enterSecondFactor(next);
        else if (next.status === "needs_new_password") go("reset-password");
      }
      return next;
    },
    [orbit, run, complete, enterSecondFactor, go],
  );

  const prepareSecondFactor = useCallback(
    async (strategy: string, extra: Record<string, unknown> = {}) => {
      const next = await run(() => signInPrepareSecondFactor(orbit, { strategy, ...extra }));
      if (next) setSignIn(next);
      return next;
    },
    [orbit, run],
  );

  const attemptSecondFactor = useCallback(
    async (params: Record<string, unknown>) => {
      const next = await run(() => signInAttemptSecondFactor(orbit, params));
      if (next) {
        setSignIn(next);
        if (next.status === "complete") await complete(next);
        else if (next.status === "needs_new_password") go("reset-password");
      }
      return next;
    },
    [orbit, run, complete, go],
  );

  const resetPassword = useCallback(
    async (params: Record<string, unknown>) => {
      let over = false;
      const next = await run(() =>
        signInResetPassword(orbit, params).catch((caught: unknown) => {
          over = toAuthError(caught).code === "client_state_invalid";
          throw caught;
        }),
      );
      if (over) {
        // It expired, or the password was replaced elsewhere. This attempt cannot continue, so begin another.
        setError(t("signIn.resetPassword.startOver"));
        go("start");
      }
      if (next) {
        setSignIn(next);
        if (next.status === "complete") await complete(next);
        else if (next.status === "needs_second_factor") await enterSecondFactor(next);
        else if (next.status === "needs_first_factor") {
          // The server deliberately refuses to create a session when recovery consumed the channel of the
          // account's only second factor: the password is now changed, so ask for it again before MFA.
          setNotice(t("signIn.resetPassword.changed"));
          go("password");
        }
      }
      return next;
    },
    [orbit, run, complete, enterSecondFactor, go, t],
  );

  const authenticateWithPasskey = useCallback(async (options?: { autofill?: boolean }) => {
    const withPasskey = async () => {
      const previous = owner.current;
      let attemptId = previous;
      // The SDK would go on with the attempt the browser holds, which this form may have left, or is past its first factor.
      if (!takesFirstFactor(signInRef.current)) {
        const created = await signInCreate(orbit, { strategy: "passkey" });
        if (!created.signIn?.id) throw new Error(t("common.internalError"));
        attemptId = created.signIn.id;
        // Replace an existing owner immediately. A prompt on the start screen can be dismissed or left open.
        if (previous) {
          owner.current = attemptId;
          if (param("__orbit_attempt") === previous) replaceAttempt(attemptId);
        }
      }
      const stale = linkAttemptError(t, orbit.signIn ?? orbit.client?.signIn, attemptId);
      if (stale) throw new Error(stale);
      const result = await signInAuthenticateWithPasskey(orbit, options ?? {});
      if (!previous && result.signIn) owner.current = result.signIn.id;
      return result;
    };
    if (options?.autofill) {
      // Nobody asked for this one, so it must not end an attempt that is open elsewhere in this browser.
      if (hasOtherAttempt(currentClient(orbit)?.sign_in, signInRef.current)) return;
      // Conditional UI runs in the background: a dismissed or unavailable prompt is not an error to show.
      try {
        const result = await withPasskey();
        if (result?.signIn) await route(result.signIn);
      } catch {
        /* the user kept typing an identifier instead */
      }
      return;
    }
    const previous = signInRef.current;
    const result = await run(withPasskey);
    if (result?.signIn) await route(result.signIn);
    else if (previous && previous.id !== owner.current) {
      // The replacement passkey attempt has no account. Identify it again before offering other methods.
      go("start", previous.identifier ?? undefined);
    }
  }, [orbit, run, route, go, t]);

  const selectFirstFactor = useCallback(
    async (factor: SignInFactorView) => {
      const { strategy } = factor;
      if (strategy === "password") {
        go("password");
        return;
      }
      if (strategy === "email_code" || strategy === "email_link" || strategy === "phone_code") {
        const prepared = await prepareFirstFactor(strategy, {
          ...(factor.email_address_id ? { emailAddressId: factor.email_address_id } : {}),
          ...(factor.phone_number_id ? { phoneNumberId: factor.phone_number_id } : {}),
        });
        if (prepared) {
          go(
            strategy === "email_code" ? "email-code" : strategy === "email_link" ? "email-link" : "phone-code",
          );
        }
        return;
      }
      if (strategy === "reset_password_email_code" || strategy === "reset_password_phone_code") {
        go("forgot-password");
        return;
      }
      if (strategy === "passkey") {
        await authenticateWithPasskey();
        return;
      }
      if (strategy === "enterprise_sso" || strategy === "saml") {
        const identifier = signInRef.current?.identifier;
        if (identifier) await authenticateWithRedirect("enterprise_sso", { identifier });
        else go("enterprise-sso");
        return;
      }
      if (strategy.startsWith("oauth_")) {
        await authenticateWithRedirect(strategy);
      }
    },
    [go, prepareFirstFactor, authenticateWithPasskey, authenticateWithRedirect],
  );

  const completeSetup = useCallback(() => {
    setPendingSessionId(null);
    setSetupCompleted(true);
    if (redirectTarget) runtime.navigate(redirectTarget, { replace: true });
    else setStep("success", undefined, { replace: true });
  }, [runtime, redirectTarget, setStep]);

  // Sign-in tokens and impersonation links from the Backend API arrive as `?__orbit_ticket=`.
  // A visitor who already has an active session skips the form and goes where the sign-in would have led.
  useEffect(() => {
    if (!runtime.loaded || busy || retryActivation || handledEntry.current || step === "setup-mfa" || typeof window === "undefined") return;
    const ticket = new URLSearchParams(window.location.search).get("__orbit_ticket");
    if (!ticket || step === "success") {
      // A session appearing while we wait may belong to a different attempt.
      if (step === "email-link" || step === "sso-callback" || (owner.current && step !== "start" && step !== "success")) return;
      const leavesThisPage = (target: string) => {
        try {
          return new URL(target, window.location.href).pathname !== window.location.pathname;
        } catch {
          return false;
        }
      };
      if (runtime.session?.status === "active" && redirectTarget && leavesThisPage(redirectTarget)) {
        handledEntry.current = true;
        runtime.navigate(redirectTarget, { replace: true });
      }
      return;
    }
    handledEntry.current = true;
    // A provider callback can carry the invitation that started it. Redeeming it would end this sign-in.
    if (step !== "sso-callback" && !callbackStatus()) void create({ strategy: "ticket", ticket });
  }, [runtime, redirectTarget, create, step, busy, retryActivation]);

  return {
    signIn,
    identifier: signIn?.identifier ?? identifierDraft,
    identifierDraft,
    setIdentifierDraft,
    error,
    setError,
    notice,
    busy,
    step,
    go,
    redirectTarget,
    create,
    prepareFirstFactor,
    attemptFirstFactor,
    prepareSecondFactor,
    attemptSecondFactor,
    resetPassword,
    authenticateWithRedirect,
    authenticateWithPasskey,
    selectFirstFactor,
    enterSecondFactor,
    complete,
    pendingSessionId,
    completeSetup,
    setupCompleted,
    pollCompletion,
    retryActivation,
  };
}
