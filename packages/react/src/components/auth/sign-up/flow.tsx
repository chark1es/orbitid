import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  invitationApi,
  apiRequest,
  errorMessage,
  isTransferable,
  pickSignIn,
  pickSignUp,
  reloadOrbit,
  signUpAttemptVerification,
  signUpAuthenticateWithRedirect,
  signUpCreate,
  signUpPrepareVerification,
  signUpUpdate,
  toAuthError,
  verificationStatus,
} from "../_shared/api";
import { callbackError, forgetCallback, formUrl, isSent, isTransfer, linkAttemptError, param, pendingEnrollment, replaceAttempt, returnUrl } from "../_shared/callback";
import { EnrollmentContext } from "../_shared/loading";
import { useActivation } from "../_shared/use-activation";
import type { StepRouting } from "../_shared/use-step";
import { useLinkPoll } from "../_shared/use-link-poll";
import { useAuthRuntime } from "../_shared/w6";
import { OrbitIDOptionsContext } from "../../../provider";
import { invitationLinkFromLocation, safeRedirectUrlFromLocation } from "../../../lib/redirects";
import type { SignUpProps, SignUpResource } from "../_shared/types";

export const SIGN_UP_STEPS = [
  "start",
  "verify-email-code",
  "verify-email-link",
  "verify-phone-code",
  "continue",
  "setup-mfa",
  "success",
] as const;

export type SignUpStep = (typeof SIGN_UP_STEPS)[number];

export function signUpSlug(step: SignUpStep): string {
  if (step === "start") return "";
  return step;
}

export interface SignUpInitialForm {
  emailAddress: string;
  phoneNumber: string;
  username: string;
  firstName: string;
  lastName: string;
  password: string;
}

export interface SignUpFlow {
  signUp: SignUpResource | null;
  error: string | null;
  setError: (value: string | null) => void;
  busy: boolean;
  step: SignUpStep;
  go: (step: SignUpStep) => void;
  redirectTarget: string | undefined;
  ticket: string | null;
  transfer: boolean;
  captchaToken: string | null;
  setCaptchaToken: (token: string | null) => void;
  initialForm: SignUpInitialForm;
  create: (params: Record<string, unknown>) => Promise<SignUpResource | null>;
  update: (params: Record<string, unknown>) => Promise<SignUpResource | null>;
  prepareVerification: (strategy: "email_code" | "email_link" | "phone_code") => Promise<SignUpResource | null>;
  attemptVerification: (
    strategy: "email_code" | "email_link" | "phone_code",
    code: string,
  ) => Promise<SignUpResource | null>;
  pollCompletion: () => Promise<void>;
  retryActivation?: () => Promise<void>;
  finish: (signUp: SignUpResource) => Promise<void>;
  /** The session the sign-up created, while the server keeps it `pending` for MFA enrolment. */
  pendingSessionId: string | null;
  completeSetup: () => void;
  setupCompleted: boolean;
  authenticateWithRedirect: (strategy: string, legalAccepted?: boolean) => Promise<void>;
}

function readTicket(): string | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  return params.get("__orbit_ticket") || null;
}

function signUpWireParams(params: Record<string, unknown>, captchaToken: string): Record<string, unknown> {
  return {
    email_address: params.emailAddress,
    phone_number: params.phoneNumber,
    username: params.username,
    password: params.password,
    first_name: params.firstName,
    last_name: params.lastName,
    strategy: params.strategy,
    ticket: params.ticket,
    transfer: params.transfer,
    transfer_sign_in_id: params.transferSignInId,
    legal_accepted: params.legalAccepted,
    unsafe_metadata: params.unsafeMetadata,
    captcha_token: captchaToken,
  };
}

export function preferredEmailStrategy(
  verifications: string[] | undefined,
  signUp: SignUpResource | null,
): "email_code" | "email_link" {
  // One that was not sent names no choice: the server fills in a code, whatever the instance offers.
  const verification = signUp?.verifications?.email_address;
  const fromVerification = isSent(verification) ? verification?.strategy : undefined;
  if (fromVerification === "email_link" || fromVerification === "email_code") return fromVerification;
  if (verifications?.includes("email_link") && !verifications.includes("email_code")) return "email_link";
  return "email_code";
}

export function useSignUpFlow(
  props: SignUpProps,
  { step, setStep, sessionId, restarted, editId }: StepRouting<SignUpStep>,
  /** Whether to continue the attempt the client holds. */
  resume: boolean,
): SignUpFlow {
  const runtime = useAuthRuntime();
  const enrollment = useContext(EnrollmentContext);
  const options = useContext(OrbitIDOptionsContext);
  const { orbit, t, environment } = runtime;
  const [transferId] = useState(() => isTransfer() ? param("__orbit_attempt") : null);
  const [identifier] = useState(() => param("identifier") ?? "");
  const ticket = useMemo(readTicket, []);
  const [signUp, setSignUp] = useState<SignUpResource | null>(() => (resume && !restarted && !enrollment?.sessionId ? pickSignUp(orbit, null) : null));
  // A transfer is single-use. A remounted verification step can also recognize the provider on the sign-up.
  const [transferredId, setTransferredId] = useState(() => {
    if (step === "start") return editId ?? null;
    return signUp?.verifications?.external_account?.status === "verified" ? signUp.id : null;
  });
  const [error, setError] = useState<string | null>(() => callbackError(t));
  const [busy, setBusy] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(() => {
    if (step === "setup-mfa") return sessionId ?? null;
    return !signUp && !transferId && !editId && !restarted ? pendingEnrollment(runtime, step, enrollment?.sessionId) : null;
  });
  const [setupCompleted, setSetupCompleted] = useState(false);

  const redirectTarget =
    props.forceRedirectUrl ??
    options.signUpForceRedirectUrl ??
    invitationLinkFromLocation(invitationApi(orbit)) ??
    safeRedirectUrlFromLocation({ allowedRedirectOrigins: options.allowedRedirectOrigins }) ??
    props.fallbackRedirectUrl ??
    options.signUpFallbackRedirectUrl;

  const initialForm = useMemo<SignUpInitialForm>(
    () => ({
      emailAddress: props.initialValues?.emailAddress ?? identifier,
      phoneNumber: props.initialValues?.phoneNumber ?? "",
      username: props.initialValues?.username ?? "",
      firstName: props.initialValues?.firstName ?? "",
      lastName: props.initialValues?.lastName ?? "",
      password: props.initialValues?.password ?? "",
    }),
    [props.initialValues, identifier],
  );

  const owner = useRef(editId ?? signUp?.id);
  const { activate: finish, reset, retryActivation, manualOnly } = useActivation<SignUpResource>(runtime, {
    redirectTarget, setBusy, setError, setStep,
    onComplete: (next, pendingId) => {
      setPendingSessionId(pendingId);
      stopPolling();
      owner.current = undefined;
      setSignUp(next);
    },
  });
  const go = useCallback((next: SignUpStep, replace = false) => {
    if (next === "start") {
      reset();
      setPendingSessionId(null);
      owner.current = transferredId ?? undefined;
      if (!owner.current) setSignUp(null);
    }
    setStep(next, owner.current, { replace });
  }, [setStep, transferredId, reset]);

  const waiting = !manualOnly && step === "verify-email-link" ? signUp : null;
  const { pollCompletion, stopPolling } = useLinkPoll(runtime, waiting, pickSignUp, setError, async (next): Promise<void> => {
    if (next.status === "complete") return finish(next);
    setSignUp(next);
    if (verificationStatus(next.verifications?.email_address) === "verified") {
      // The page the link opened may have asked for the next code already.
      await route(next, { prepare: false });
    }
  }, retryActivation);

  const run = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T | null> => {
      const transferring = transferId && !owner.current;
      if (transferring) {
        const source = pickSignIn(orbit, null);
        if (!isTransferable(source) || linkAttemptError(t, source, transferId)) {
          enrollment?.expire();
          return null;
        }
      }
      const stale = !transferring && linkAttemptError(t, orbit.signUp ?? orbit.client?.signUp, owner.current);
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
        if (transferring && toAuthError(caught).code === "client_state_invalid") enrollment?.expire();
        else setError(errorMessage(t, caught));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [orbit, t, stopPolling, enrollment, transferId],
  );

  const linkUrl = formUrl(props.routing, props.path ?? "/sign-up");
  const prepareVerification = useCallback(
    async (strategy: "email_code" | "email_link" | "phone_code", replace = false) => {
      const next = await run(() => signUpPrepareVerification(orbit, strategy, strategy === "email_link" ? linkUrl : undefined));
      if (next) {
        setSignUp(next);
        go(
          strategy === "email_code"
            ? "verify-email-code"
            : strategy === "email_link"
              ? "verify-email-link"
              : "verify-phone-code",
          replace,
        );
      }
      return next;
    },
    [orbit, run, go, linkUrl],
  );

  const route = useCallback(
    async (next: SignUpResource, options: { prepare?: boolean; replace?: boolean } = {}) => {
      setSignUp(next);
      if (next.status === "complete") {
        await finish(next);
        return;
      }
      const unverified = next.unverified_fields ?? [];
      const emailVerification = next.verifications?.email_address ?? null;
      const phoneVerification = next.verifications?.phone_number ?? null;

      if (
        unverified.includes("email_address") ||
        (environment.attributes.email_address.enabled &&
          verificationStatus(emailVerification) === "unverified" &&
          next.email_address)
      ) {
        if (options.prepare !== false) {
          const strategy = preferredEmailStrategy(environment.attributes.email_address.verifications, next);
          await prepareVerification(strategy);
        } else {
          go(
            preferredEmailStrategy(environment.attributes.email_address.verifications, next) === "email_link"
              ? "verify-email-link"
              : "verify-email-code",
            options.replace,
          );
        }
        return;
      }
      if (
        unverified.includes("phone_number") ||
        (environment.attributes.phone_number.enabled &&
          verificationStatus(phoneVerification) === "unverified" &&
          next.phone_number)
      ) {
        // Entering the emailed code may be what made this the next step, so nothing was sent to the phone yet. Show the
        // step even if sending fails: it can send again.
        const sends = options.prepare !== false || !isSent(phoneVerification);
        if (!sends || !(await prepareVerification("phone_code", options.replace))) go("verify-phone-code", options.replace);
        return;
      }
      go("continue", options.replace);
    },
    [environment, finish, prepareVerification, go],
  );

  // Continue the step this form opened on. Back from a provider that did not vouch for the address, nobody has sent a
  // code yet; on a reload, the sign-up the step belongs to may be gone.
  const previous = useRef<SignUpStep | null>(null);
  useEffect(() => {
    if (previous.current === step) return;
    const initial = previous.current === null;
    previous.current = step;
    if (!signUp) {
      if (initial && !runtime.session && (step === "continue" || step.startsWith("verify-"))) go("start");
      return;
    }
    const { email_address: email, phone_number: phone } = signUp.verifications ?? {};
    const shown = step.startsWith("verify-email") ? email : step === "verify-phone-code" ? phone : null;
    if (verificationStatus(shown) === "verified") {
      // Back can name a completed verification. Never advance a replaced attempt or reactivate a finished one.
      if (signUp.status === "missing_requirements" && !linkAttemptError(t, runtime.signUp, owner.current)) {
        void route(signUp, { prepare: false, replace: true });
      }
      return;
    }
    if (!initial) return;
    if (step.startsWith("verify-email") && !isSent(email) && !error) {
      void prepareVerification(preferredEmailStrategy(environment.attributes.email_address.verifications, null));
    } else if (step === "verify-phone-code" && !isSent(phone)) {
      void prepareVerification("phone_code");
    }
  }, [step]);

  // The SDK targets the client's current attempt, which may have changed in another tab.
  const canEditTransfer = useCallback((id: string) => {
    const current = orbit.signUp ?? orbit.client?.signUp;
    if (
      id && current?.id === id && current.status === "missing_requirements" &&
      (current.abandonAt == null || current.abandonAt > Date.now())
    ) return true;
    setError(errorMessage(t, { code: "client_state_invalid" }));
    return false;
  }, [orbit, t]);

  const create = useCallback(
    async (params: Record<string, unknown>) => {
      owner.current = undefined;
      if (!transferId) forgetCallback();
      const merged = {
        ...params,
        ...(ticket ? { ticket } : {}),
        ...(transferId ? { transfer: true, transferSignInId: transferId } : {}),
        ...(props.unsafeMetadata ? { unsafeMetadata: props.unsafeMetadata } : {}),
      };
      // `@orbitid/js` does not forward captcha tokens yet: submit the wire request directly so the
      // server can verify `captcha_token`, then reload the client it returns via cookie.
      const next = await run(async () => {
        if (captchaToken) {
          const created = await apiRequest<SignUpResource>(orbit, "/v1/client/sign_ups", {
            method: "POST",
            json: signUpWireParams(merged, captchaToken),
          });
          await reloadOrbit(orbit);
          // The refresh may have found a different attempt. Only the response identifies the one we created.
          return created;
        }
        return signUpCreate(orbit, { ...merged, ...(captchaToken ? { captchaToken } : {}) });
      });
      if (next) {
        owner.current = next.id;
        if (transferId) {
          replaceAttempt(next.id);
          setTransferredId(next.id);
          if (next.status !== "complete" && !canEditTransfer(next.id)) return null;
        }
        await route(next);
      }
      return next;
    },
    [orbit, run, route, captchaToken, ticket, transferId, props.unsafeMetadata, canEditTransfer],
  );

  const update = useCallback(
    async (params: Record<string, unknown>) => {
      if (transferredId !== null && !canEditTransfer(transferredId)) return null;
      const next = await run(() => signUpUpdate(orbit, params));
      if (next) await route(next);
      return next;
    },
    [orbit, run, route, transferredId, canEditTransfer],
  );

  const attemptVerification = useCallback(
    async (strategy: "email_code" | "email_link" | "phone_code", code: string) => {
      const next = await run(() => signUpAttemptVerification(orbit, strategy, code));
      if (next) await route(next, { prepare: false });
      return next;
    },
    [orbit, run, route],
  );

  const authenticateWithRedirect = useCallback(
    async (strategy: string, legalAccepted?: boolean) => {
      const redirectUrl = returnUrl();
      // This leaves for the provider. Going to a step as well would call that navigation off.
      await run(() =>
        signUpAuthenticateWithRedirect(orbit, {
          strategy,
          redirectUrl,
          redirectUrlComplete: redirectTarget,
          ...(ticket ? { ticket } : {}),
          ...(legalAccepted ? { legalAccepted } : {}),
        }),
      );
    },
    [orbit, run, redirectTarget, ticket],
  );

  const completeSetup = useCallback(() => {
    setPendingSessionId(null);
    setSetupCompleted(true);
    if (redirectTarget) runtime.navigate(redirectTarget, { replace: true });
    else setStep("success", undefined, { replace: true });
  }, [runtime, redirectTarget, setStep]);

  return {
    signUp,
    error,
    setError,
    busy,
    step,
    go,
    redirectTarget,
    ticket,
    transfer: !!transferId && transferredId === null,
    captchaToken,
    setCaptchaToken,
    initialForm,
    create: transferredId === null ? create : update,
    update,
    prepareVerification,
    attemptVerification,
    pollCompletion,
    retryActivation,
    finish,
    pendingSessionId,
    completeSetup,
    setupCompleted,
    authenticateWithRedirect,
  };
}
