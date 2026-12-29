import { useState } from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  Label,
  cn,
} from "@orbitid/ui";
import { Loader2Icon } from "lucide-react";
import { useAuthRuntime } from "../../_shared/w6";
import { useComponentElements } from "../../_shared/appearance";
import { CaptchaWidget } from "../../_shared/captcha";
import { AuthForm } from "../../_shared/auth-form";
import { useAuthForm } from "../../_shared/field";
import { FormError } from "../../_shared/form-error";
import { PasswordField, passwordMeetsPolicy } from "../../_shared/password-field";
import { PhoneInput } from "../../_shared/phone-input";
import { SocialButtons } from "../../_shared/social-buttons";
import { type SignUpStepProps, type StartFormValues, Divider, LegalConsent } from "./shared";

export function SignUpStartStep({ flow, props }: SignUpStepProps) {
  const runtime = useAuthRuntime();
  const { t, environment, navigate } = runtime;
  const { ep, appearance } = useComponentElements();
  const { attributes } = environment;
  // The transfer and initial values seed each step once, even if the host rerenders it.
  const [defaultValues] = useState<StartFormValues & { password: string }>({
    ...flow.initialForm,
    legalAccepted: false,
  });

  const socialAtTop = appearance.layout?.socialButtonsPlacement !== "bottom";
  // `layout.showOptionalFields: false` hides optional name fields, and an optional username when another identifier
  // is collected; required fields always show.
  const showOptional = appearance.layout?.showOptionalFields !== false;
  const hasOtherIdentifier = attributes.email_address.enabled || attributes.phone_number.enabled;
  const showFirstName = attributes.first_name.enabled && (attributes.first_name.required || showOptional);
  const showLastName = attributes.last_name.enabled && (attributes.last_name.required || showOptional);
  const showUsername =
    attributes.username.enabled && (attributes.username.required || showOptional || !hasOtherIdentifier);
  const social =
    environment.social.length > 0 ? (
      <SocialButtons
        providers={environment.social}
        disabled={flow.busy}
        onSelect={(provider) => void flow.authenticateWithRedirect(provider.strategy)}
      />
    ) : null;

  const form = useAuthForm({
    defaultValues,
    onSubmit: async ({ value: values }) => {
      const payload: Record<string, unknown> = {};
      for (const [name, attribute] of [
        ["emailAddress", attributes.email_address],
        ["phoneNumber", attributes.phone_number],
        ["username", attributes.username],
        ["firstName", attributes.first_name],
        ["lastName", attributes.last_name],
      ] as const) {
        const text = values[name].trim();
        // An inconsistent environment can require a field it does not render.
        if (attribute.required && !text) return;
        if (attribute.enabled && text) payload[name] = text;
      }
      if (attributes.password.enabled && values.password) payload.password = values.password;
      if (environment.signUp.legalConsentRequired) payload.legalAccepted = values.legalAccepted;
      await flow.create(payload);
    },
  });

  const needsConsent = () => environment.signUp.legalConsentRequired && !form.getFieldValue("legalAccepted");
  const validateText = (required: boolean) => ({
    onSubmit: ({ value }: { value: string }) =>
      required && !needsConsent() && !value.trim() ? t("formFieldError__required") : undefined,
  });
  const validatePassword = ({ value }: { value: string }) => {
    // Withdrawing consent skips password validation without dismissing an existing warning.
    if (needsConsent()) {
      const previous = form.getFieldMeta("password")?.errorMap.onSubmit;
      return typeof previous === "string" ? previous : undefined;
    }
    if (!attributes.password.required && !value) return;
    if (!passwordMeetsPolicy(value, environment.password)) {
      return t("formFieldError__passwordLength", {
        min: environment.password.minLength,
        max: environment.password.maxLength,
      });
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <FormError message={flow.error} />
      {flow.transfer ? (
        <Alert>
          <AlertTitle>{t("signIn.transfer.title")}</AlertTitle>
          <AlertDescription>{t("signIn.transfer.message", { identifier: flow.initialForm.emailAddress })}</AlertDescription>
        </Alert>
      ) : null}
      {flow.ticket ? (
        <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {t("signUp.ticket.label")}: <span className="font-mono">{flow.ticket}</span>
        </p>
      ) : null}
      {social && socialAtTop ? (
        <>
          {social}
          <Divider />
        </>
      ) : null}
      <AuthForm onSubmit={form.handleSubmit} busy={flow.busy} onError={flow.setError} {...ep("form", "flex flex-col gap-5")}>
        {showFirstName || showLastName ? (
          <div className={cn("grid gap-3", showFirstName && showLastName && "grid-cols-2")}>
            {showFirstName ? (
              <form.AppField name="firstName" validators={validateText(attributes.first_name.required)}>
                {(field) => (
                  <field.TextField
                    label={t("formFieldLabel__firstName")}
                    required={attributes.first_name.required}
                    autoComplete="given-name"
                    placeholder={t("formFieldPlaceholder__firstName")}
                    disabled={flow.busy}
                    {...ep("formFieldInput")}
                  />
                )}
              </form.AppField>
            ) : null}
            {showLastName ? (
              <form.AppField name="lastName" validators={validateText(attributes.last_name.required)}>
                {(field) => (
                  <field.TextField
                    label={t("formFieldLabel__lastName")}
                    required={attributes.last_name.required}
                    autoComplete="family-name"
                    placeholder={t("formFieldPlaceholder__lastName")}
                    disabled={flow.busy}
                    {...ep("formFieldInput")}
                  />
                )}
              </form.AppField>
            ) : null}
          </div>
        ) : null}
        {showUsername ? (
          <form.AppField name="username" validators={validateText(attributes.username.required)}>
            {(field) => (
              <field.TextField
                label={t("formFieldLabel__username")}
                required={attributes.username.required}
                description={t("formFieldHint__username", {
                  min: environment.username.minLength,
                  max: environment.username.maxLength,
                })}
                autoComplete="username"
                placeholder={t("formFieldPlaceholder__username")}
                disabled={flow.busy}
                {...ep("formFieldInput")}
              />
            )}
          </form.AppField>
        ) : null}
        {attributes.email_address.enabled ? (
          <form.AppField name="emailAddress" validators={validateText(attributes.email_address.required)}>
            {(field) => (
              <field.TextField
                label={t("formFieldLabel__emailAddress")}
                required={attributes.email_address.required}
                type="email"
                autoComplete="email"
                placeholder={t("formFieldPlaceholder__emailAddress")}
                disabled={flow.busy}
                {...ep("formFieldInput")}
              />
            )}
          </form.AppField>
        ) : null}
        {attributes.phone_number.enabled ? (
          <form.AppField name="phoneNumber" validators={validateText(attributes.phone_number.required)}>
            {(field) => (
              <field.TextField label={t("formFieldLabel__phoneNumber")} required={attributes.phone_number.required}>
                {(input) => <PhoneInput {...input} disabled={flow.busy} />}
              </field.TextField>
            )}
          </form.AppField>
        ) : null}
        {attributes.password.enabled ? (
          <form.Field name="password" validators={{ onSubmit: validatePassword }}>
            {(field) => (
              <PasswordField
                label={t("formFieldLabel__password")}
                value={field.state.value}
                onChange={field.handleChange}
                autoComplete="new-password"
                required={attributes.password.required}
                disabled={flow.busy}
                showStrength
                showRequirements
                settings={environment.password}
                error={field.state.meta.errors[0]}
              />
            )}
          </form.Field>
        ) : null}
        {environment.signUp.legalConsentRequired ? (
          <form.Field
            name="legalAccepted"
            validators={{ onSubmit: ({ value }) => value ? undefined : t("formFieldError__required") }}
          >
            {(field) => {
              const legalError = field.state.meta.errors[0];
              return (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-start gap-2">
                    <Checkbox
                      id="legal-accepted"
                      checked={field.state.value}
                      onCheckedChange={(checked) => field.handleChange(checked === true)}
                      aria-invalid={legalError ? true : undefined}
                      aria-describedby={legalError ? "legal-error" : undefined}
                      className="mt-0.5"
                    />
                    <Label htmlFor="legal-accepted" className="font-normal leading-snug">
                      <LegalConsent />
                    </Label>
                  </div>
                  {legalError ? (
                    <p id="legal-error" role="alert" className="text-xs text-destructive">
                      {legalError}
                    </p>
                  ) : null}
                </div>
              );
            }}
          </form.Field>
        ) : null}
        {environment.captcha.enabled ? (
          <CaptchaWidget onToken={flow.setCaptchaToken} />
        ) : null}
        <Button
          type="submit"
          disabled={flow.busy}
          {...ep("formButtonPrimary", "w-full")}
        >
          {flow.busy ? <Loader2Icon className="size-4 animate-spin" aria-hidden="true" /> : null}
          {t("signUp.start.action")}
        </Button>
      </AuthForm>
      {social && !socialAtTop ? (
        <>
          <Divider />
          {social}
        </>
      ) : null}
      <p className="flex items-center justify-center gap-1 text-sm">
        <span className="text-muted-foreground">{t("signUp.start.haveAccount")}</span>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto min-h-6 px-0 py-1 font-medium"
          onClick={() => navigate(props.signInUrl ?? (typeof runtime.orbit.buildSignInUrl === "function" ? runtime.orbit.buildSignInUrl() : "/sign-in"))}
        >
          {t("signUp.start.signInAction")}
        </Button>
      </p>
    </div>
  );
}
