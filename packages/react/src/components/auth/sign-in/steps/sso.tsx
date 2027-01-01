import { Component, useContext, useEffect, useState, type ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle, Button } from "@orbitid/ui";
import { CheckCircle2Icon, Loader2Icon } from "lucide-react";
import { AuthenticateWithRedirectCallback } from "../../../../control";
import { OrbitIDOptionsContext } from "../../../../provider";
import { invitationLinkFromLocation, safeRedirectUrlFromLocation } from "../../../../lib/redirects";
import { signUpUrlFor } from "../flow";
import { invitationApi } from "../../_shared/api";
import { useAuthRuntime } from "../../_shared/w6";
import { useComponentElements } from "../../_shared/appearance";
import { callbackError, carriesInvitation, param } from "../../_shared/callback";
import { FormError } from "../../_shared/form-error";
import { AuthForm } from "../../_shared/auth-form";
import { requiredText, useAuthForm } from "../../_shared/field";
import { LinkButton, type StepProps } from "./shared";

export function EnterpriseSsoStep({ flow }: StepProps) {
  const { t } = useAuthRuntime();
  const { ep } = useComponentElements();
  const [defaultValues] = useState({ email: flow.identifierDraft });

  const form = useAuthForm({
    defaultValues,
    onSubmit: async ({ value: values }) => {
      const email = values.email.trim();
      flow.setIdentifierDraft(email);
      await flow.authenticateWithRedirect("enterprise_sso", { identifier: email });
    },
  });

  return (
    <div className="flex flex-col gap-4">
      <FormError message={flow.error} />
      <AuthForm onSubmit={form.handleSubmit} busy={flow.busy} onError={flow.setError} {...ep("form", "flex flex-col gap-4")}>
        <form.AppField name="email" validators={requiredText(t("formFieldError__required"))}>
          {(field) => (
            <field.TextField
              label={t("formFieldLabel__emailAddress")}
              required
              type="email"
              autoComplete="email"
              placeholder={t("formFieldPlaceholder__emailAddress")}
              autoFocus
              disabled={flow.busy}
              {...ep("formFieldInput")}
            />
          )}
        </form.AppField>
        <Button type="submit" disabled={flow.busy} {...ep("formButtonPrimary", "w-full")}>
          {t("signIn.enterpriseSso.action")}
        </Button>
      </AuthForm>
      <div className="flex justify-center">
        <LinkButton label={t("common.back")} onClick={() => flow.go("start")} />
      </div>
    </div>
  );
}

export function TransferStep({ flow, props }: StepProps) {
  const runtime = useAuthRuntime();
  const { t, navigate } = runtime;

  return (
    <div className="flex flex-col gap-4">
      <FormError message={flow.error} />
      <Alert>
        <AlertTitle>{t("signIn.transfer.title")}</AlertTitle>
        <AlertDescription>
          {flow.identifier
            ? t("signIn.transfer.message", { identifier: flow.identifier })
            : t("signIn.transfer.messageNoIdentifier")}
        </AlertDescription>
      </Alert>
      <Button
        type="button"
        className="w-full"
        onClick={() => {
          const redirectUrl = param("redirect_url") ? flow.redirectTarget : undefined;
          navigate(signUpUrlFor(props, {
            identifier: flow.signIn?.identifier ?? flow.identifierDraft,
            attemptId: flow.signIn?.id,
            ticket: param("__orbit_ticket"),
            redirectUrl,
          }, runtime.orbit.buildSignUpUrl?.({ redirectUrl })));
        }}
      >
        {t("signIn.transfer.action")}
      </Button>
      <div className="flex justify-center">
        <LinkButton label={t("common.back")} onClick={() => flow.go("start")} />
      </div>
    </div>
  );
}

class RedirectErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return <FormError message={errorText(this.state.error)} />;
    }
    return this.props.children;
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "We couldn't complete the sign in. Please try again.";
}

export function SsoCallbackStep({ flow, props }: StepProps) {
  const runtime = useAuthRuntime();
  const options = useContext(OrbitIDOptionsContext);
  const { t } = runtime;
  // The SDK routes email links and invited refusals to the form that owns them.
  const [error, setError] = useState<string | null>(() => (param("__orbit_error") && !carriesInvitation() ? callbackError(t) : null));

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const errorCode = params.get("error");
    if (errorCode) setError(params.get("error_description") || t("signIn.ssoCallback.error"));
  }, [t]);

  if (error) {
    return (
      <div className="flex flex-col gap-3">
        <FormError message={error} />
        <Button type="button" variant="outline" onClick={() => flow.go("start")}>
          {t("common.back")}
        </Button>
      </div>
    );
  }

  // Carry the app's invitation policy across the handoff, without promoting a sign-in fallback.
  const invitationTarget = carriesInvitation()
    ? props.forceRedirectUrl ?? options.signInForceRedirectUrl ?? invitationLinkFromLocation(invitationApi(runtime.orbit)) ??
      safeRedirectUrlFromLocation({ allowedRedirectOrigins: options.allowedRedirectOrigins })
    : undefined;
  return (
    <RedirectErrorBoundary>
      <AuthenticateWithRedirectCallback
        signInForceRedirectUrl={flow.redirectTarget}
        signInFallbackRedirectUrl={flow.redirectTarget}
        signUpForceRedirectUrl={options.signUpForceRedirectUrl ?? invitationTarget}
      >
        <div className="flex flex-col items-center gap-3 py-4 text-sm text-muted-foreground">
          <Loader2Icon className="size-6 animate-spin" aria-hidden="true" />
          <p aria-live="polite">{t("signIn.ssoCallback.processing")}</p>
        </div>
      </AuthenticateWithRedirectCallback>
    </RedirectErrorBoundary>
  );
}

export function SuccessStep({ flow }: StepProps) {
  const runtime = useAuthRuntime();
  const { t, environment, navigate } = runtime;
  return (
    <div className="flex flex-col items-center gap-3 py-2 text-center">
      <CheckCircle2Icon className="size-10 text-go" aria-hidden="true" />
      <p className="text-sm font-medium">{t("signIn.success.title")}</p>
      <p className="text-sm text-muted-foreground">
        {t("signIn.success.message", { applicationName: environment.app.name })}
      </p>
      <Button
        type="button"
        className="w-full"
        onClick={() => navigate(flow.redirectTarget ?? environment.app.homeUrl)}
      >
        {t("signIn.success.action")}
      </Button>
    </div>
  );
}
