import { useEffect, useRef, useState } from "react";
import { Button } from "@orbitid/ui";
import { AuthAppearanceScope } from "../_shared/appearance";
import { ActivationRetry } from "../_shared/use-activation";
import { AuthCard } from "../_shared/auth-card";
import { useAuthRuntime, type TranslateFn } from "../_shared/w6";
import { pickSignUp } from "../_shared/api";
import type { SignUpProps } from "../_shared/types";
import { clearEnrollment, useEnrollmentStep, useStep } from "../_shared/use-step";
import { SignUpStartStep, VerifyCodeStep, VerifyEmailLinkStep, ContinueStep, SignUpSuccessStep } from "./steps";
import { SIGN_UP_STEPS, signUpSlug, useSignUpFlow, type SignUpStep } from "./flow";
import { Waitlist } from "../waitlist";
import { TwoFactorSetup } from "../setup-two-factor";
import { callbackStatus, handoffUrl, isTransfer, param } from "../_shared/callback";
import { AfterLoad, AuthLoadingScreen } from "../_shared/loading";

/** The invitation that admits this sign-up, the address it is for, and where to go afterwards. */
const KEPT_PARAMS = ["__orbit_ticket", "identifier", "redirect_url", "__orbit_attempt"];

function SignUpInner({ resume, finished, ...props }: SignUpProps & { resume: boolean; finished: boolean }) {
  const runtime = useAuthRuntime();
  const { t, environment, navigate } = runtime;
  const [owed] = useState(() => {
    const status = callbackStatus();
    return status?.startsWith("needs_") ? { status, id: param("__orbit_attempt") } : null;
  });
  const initialStep = finished ? "success" : resume ? initialSignUpStep(pickSignUp(runtime.orbit, null)) : "start";
  const route = useStep<SignUpStep>({
    routing: props.routing ?? "path",
    path: props.path ?? "/sign-up",
    steps: SIGN_UP_STEPS,
    initialStep,
    callbackStep: owed || isTransfer() || (callbackStatus() && initialStep !== "start") ? initialStep : null,
    slugFor: signUpSlug,
    keepParams: KEPT_PARAMS,
  });
  const flow = useSignUpFlow(props, route, resume || (route.step !== "start" && route.step !== "success"));
  const { step, sessionId } = useEnrollmentStep(route, flow.pendingSessionId);

  // The router can change the URL (and hence redirectTarget) before unmounting the form.
  const { redirectTarget } = flow;
  const navigated = useRef(false);
  useEffect(() => {
    if (navigated.current) return;
    let target = finished ? redirectTarget : undefined;
    if (owed) {
      const { orbit } = runtime;
      const signIn = props.signInUrl ?? orbit.buildSignInUrl?.({ redirectUrl: redirectTarget }) ?? "/sign-in";
      target = handoffUrl(signIn, { redirect_url: redirectTarget, __orbit_status: owed.status, __orbit_attempt: owed.id });
    }
    if (!target) return;
    navigated.current = true;
    navigate(target, { replace: true });
  }, [finished, owed, redirectTarget, props.signInUrl, runtime, navigate]);
  if (owed) return <AuthLoadingScreen />;

  // An invitation admits its holder whatever the mode; the server checks the ticket. A sign-up already under way was
  // let in by one, even if the page it returned through did not keep the ticket, and so was an account it has created.
  const underWay = step !== "start" && (flow.signUp !== null || Boolean(runtime.session));
  const invited = flow.ticket !== null || flow.pendingSessionId || step === "setup-mfa" || flow.setupCompleted || underWay;

  if (environment.signUp.mode === "waitlist" && !invited) {
    return <Waitlist afterJoinWaitlistUrl={props.fallbackRedirectUrl} signInUrl={props.signInUrl} />;
  }

  if (environment.signUp.mode === "restricted" && !invited) {
    return (
      <div className="flex w-full items-center justify-center px-4 py-6">
        <AuthCard title={t("signUp.restricted.title")} subtitle={environment.app.name}>
          <p className="text-center text-sm text-muted-foreground">
            {t("signUp.restricted.message", { applicationName: environment.app.name })}
          </p>
          <Button type="button" variant="link" className="mx-auto h-auto min-h-6 px-0 py-1" onClick={() => navigate(props.signInUrl ?? "/sign-in")}>
            {t("signUp.start.signInAction")}
          </Button>
        </AuthCard>
      </div>
    );
  }

  if (flow.retryActivation) {
    return <ActivationRetry error={flow.error} busy={flow.busy} retry={flow.retryActivation} />;
  }
  if (step === "setup-mfa" && flow.setupCompleted) return null;
  const copy = signUpCopy(step, t, environment.app.name);

  return (
    <div className="flex w-full items-center justify-center px-4 py-6">
      <AuthCard title={copy.title} subtitle={copy.subtitle}>
        {step === "start" ? <SignUpStartStep flow={flow} props={props} /> : null}
        {step === "verify-email-code" ? <VerifyCodeStep flow={flow} props={props} strategy="email_code" /> : null}
        {step === "verify-email-link" ? <VerifyEmailLinkStep flow={flow} props={props} /> : null}
        {step === "verify-phone-code" ? <VerifyCodeStep flow={flow} props={props} strategy="phone_code" /> : null}
        {step === "continue" ? <ContinueStep flow={flow} props={props} /> : null}
        {step === "setup-mfa" ? (
          <TwoFactorSetup
            key={sessionId}
            sessionId={sessionId ?? null}
            onComplete={() => {
              clearEnrollment(sessionId);
              flow.completeSetup();
            }}
          />
        ) : null}
        {step === "success" ? <SignUpSuccessStep /> : null}
      </AuthCard>
    </div>
  );
}

function initialSignUpStep(signUp: ReturnType<typeof pickSignUp>): SignUpStep {
  if (!signUp) return "start";
  if (signUp.status === "complete") return "success";
  if ((signUp.missing_fields ?? []).length > 0) return "continue";
  const unverified = signUp.unverified_fields ?? [];
  if (unverified.includes("email_address")) {
    return signUp.verifications?.email_address?.strategy === "email_link" ? "verify-email-link" : "verify-email-code";
  }
  if (unverified.includes("phone_number")) return "verify-phone-code";
  return "start";
}

function signUpCopy(
  step: SignUpStep,
  t: TranslateFn,
  applicationName: string,
): { title: string; subtitle?: string } {
  switch (step) {
    case "start":
      return { title: t("signUp.start.title"), subtitle: t("signUp.start.subtitle") };
    case "verify-email-code":
      return { title: t("signUp.verifyEmailCode.title") };
    case "verify-email-link":
      return { title: t("signUp.verifyEmailLink.title") };
    case "verify-phone-code":
      return { title: t("signUp.verifyPhoneCode.title") };
    case "continue":
      return { title: t("signUp.continue.title"), subtitle: t("signUp.continue.subtitle") };
    case "setup-mfa":
      return {
        title: t("signIn.setupTwoFactor.title"),
        subtitle: t("signIn.setupTwoFactor.subtitle"),
      };
    case "success":
      return { title: t("signUp.success.title", { applicationName }) };
  }
}

export function SignUp(props: SignUpProps) {
  return (
    <AuthAppearanceScope appearance={props.appearance}>
      <AfterLoad form="sign_up" routing={props.routing} path={props.path ?? "/sign-up"} keepParams={KEPT_PARAMS}>
        {(resume, finished) => <SignUpInner {...props} resume={resume} finished={finished} />}
      </AfterLoad>
    </AuthAppearanceScope>
  );
}
