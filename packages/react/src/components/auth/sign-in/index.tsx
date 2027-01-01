import { AuthAppearanceScope } from "../_shared/appearance";
import { ActivationRetry } from "../_shared/use-activation";
import { AuthCard } from "../_shared/auth-card";
import { useAuthRuntime } from "../_shared/w6";
import type { TranslateFn } from "../_shared/w6";
import { pickSignIn } from "../_shared/api";
import type { SignInProps, SignInResource } from "../_shared/types";
import { clearEnrollment, useEnrollmentStep, useStep } from "../_shared/use-step";
import { callbackStatus, param } from "../_shared/callback";
import { AfterLoad } from "../_shared/loading";
import { resetPasswordSubtitleKey, SIGN_IN_STEPS, signInSlug, signInStepFromStatus, useSignInFlow, type SignInStep } from "./flow";
import { TwoFactorSetup } from "../setup-two-factor";
import {
  ChooseStrategyStep,
  EmailCodeStep,
  EmailLinkStep,
  EnterpriseSsoStep,
  ForgotPasswordStep,
  PasswordStep,
  PhoneCodeStep,
  ResetPasswordCodeStep,
  ResetPasswordStep,
  SecondFactorStep,
  SsoCallbackStep,
  StartStep,
  SuccessStep,
  TransferStep,
} from "./steps";

/** Where to go afterwards, for example back to the invitation being accepted. */
const KEPT_PARAMS = ["redirect_url", "__orbit_attempt"];

function SignInInner({ resume, finished, ...props }: SignInProps & { resume: boolean; finished: boolean }) {
  const runtime = useAuthRuntime();
  const { t, environment } = runtime;
  const initialStep = finished ? "success" : resume ? signInStepFromStatus(pickSignIn(runtime.orbit, null)) : "start";
  const route = useStep<SignInStep>({
    routing: props.routing ?? "path",
    path: props.path ?? "/sign-in",
    steps: SIGN_IN_STEPS,
    initialStep,
    callbackStep: param("__orbit_error")
      ? "start"
      : callbackStatus() && initialStep !== "start"
        ? initialStep
        : null,
    slugFor: signInSlug,
    keepParams: KEPT_PARAMS,
  });
  // The chooser also opens before identification. A loaded SDK alone cannot tell us whose attempt it holds.
  const resumeStep = route.step === "choose-strategy"
    ? resume && Boolean(route.transitionAttemptId || param("__orbit_attempt"))
    : resume || (route.step !== "start" && route.step !== "success");
  const flow = useSignInFlow(props, route, resumeStep);
  const { step, sessionId } = useEnrollmentStep(route, flow.pendingSessionId);

  if (flow.retryActivation) {
    return <ActivationRetry error={flow.error} busy={flow.busy} retry={flow.retryActivation} />;
  }
  if (step === "setup-mfa" && flow.setupCompleted) return null;
  const copy = stepCopy(step, t, environment.app.name, flow.signIn);

  return (
    <div className="flex w-full items-center justify-center px-4 py-6">
      <AuthCard title={copy.title} subtitle={copy.subtitle}>
        {step === "start" ? <StartStep flow={flow} props={props} /> : null}
        {step === "password" ? <PasswordStep flow={flow} props={props} /> : null}
        {step === "email-code" ? <EmailCodeStep flow={flow} props={props} /> : null}
        {step === "email-link" ? <EmailLinkStep flow={flow} props={props} /> : null}
        {step === "phone-code" ? <PhoneCodeStep flow={flow} props={props} /> : null}
        {step === "forgot-password" ? <ForgotPasswordStep flow={flow} props={props} /> : null}
        {step === "reset-password-code" ? <ResetPasswordCodeStep flow={flow} props={props} /> : null}
        {step === "reset-password" ? <ResetPasswordStep flow={flow} props={props} /> : null}
        {step === "choose-strategy" ? <ChooseStrategyStep flow={flow} props={props} /> : null}
        {step === "second-factor" ? <SecondFactorStep flow={flow} props={props} /> : null}
        {step === "enterprise-sso" ? <EnterpriseSsoStep flow={flow} props={props} /> : null}
        {step === "transfer" ? <TransferStep flow={flow} props={props} /> : null}
        {step === "sso-callback" ? <SsoCallbackStep flow={flow} props={props} /> : null}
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
        {step === "success" ? <SuccessStep flow={flow} props={props} /> : null}
      </AuthCard>
    </div>
  );
}

function stepCopy(
  step: SignInStep,
  t: TranslateFn,
  applicationName: string,
  signIn: SignInResource | null,
): { title: string; subtitle?: string } {
  switch (step) {
    case "start":
      return {
        title: t("signIn.start.title", { applicationName }),
        subtitle: t("signIn.start.subtitle"),
      };
    case "password":
      return { title: t("signIn.password.title") };
    case "email-code":
      return { title: t("signIn.emailCode.title") };
    case "email-link":
      return { title: t("signIn.emailLink.title") };
    case "phone-code":
      return { title: t("signIn.phoneCode.title") };
    case "forgot-password":
      return {
        title: t("signIn.forgotPassword.title"),
        subtitle: t("signIn.forgotPassword.subtitle"),
      };
    case "reset-password-code":
      return { title: t("signIn.emailCode.title") };
    case "reset-password":
      return {
        title: t("signIn.resetPassword.title"),
        subtitle: t(resetPasswordSubtitleKey(signIn)),
      };
    case "choose-strategy":
      return {
        title: t("signIn.chooseStrategy.title"),
        subtitle: t("signIn.chooseStrategy.subtitle"),
      };
    case "second-factor":
      return {
        title: t("signIn.secondFactor.title"),
        subtitle: t("signIn.secondFactor.subtitle"),
      };
    case "enterprise-sso":
      return {
        title: t("signIn.enterpriseSso.title"),
        subtitle: t("signIn.enterpriseSso.subtitle"),
      };
    case "transfer":
      return { title: t("signIn.transfer.title") };
    case "sso-callback":
      return { title: t("signIn.ssoCallback.processing") };
    case "setup-mfa":
      return {
        title: t("signIn.setupTwoFactor.title"),
        subtitle: t("signIn.setupTwoFactor.subtitle"),
      };
    case "success":
      return { title: t("signIn.success.title") };
  }
}

export function SignIn(props: SignInProps) {
  return (
    <AuthAppearanceScope appearance={props.appearance}>
      <AfterLoad form="sign_in" routing={props.routing} path={props.path ?? "/sign-in"} keepParams={KEPT_PARAMS}>
        {(resume, finished) => <SignInInner {...props} resume={resume} finished={finished} />}
      </AfterLoad>
    </AuthAppearanceScope>
  );
}
