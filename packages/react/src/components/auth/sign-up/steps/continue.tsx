import { useState } from "react";
import { Button } from "@orbitid/ui";
import { ArrowLeftIcon, CheckCircle2Icon, Loader2Icon } from "lucide-react";
import { useAuthRuntime } from "../../_shared/w6";
import type { TranslationKey } from "../../../../localization";
import { useComponentElements } from "../../_shared/appearance";
import { AuthForm } from "../../_shared/auth-form";
import { useAuthForm } from "../../_shared/field";
import { FormError } from "../../_shared/form-error";
import { passwordMeetsPolicy } from "../../_shared/password-field";
import { PhoneInput } from "../../_shared/phone-input";
import { LegalConsentField, type SignUpStepProps } from "./shared";

const FIELD_LABELS = {
  email_address: "formFieldLabel__emailAddress",
  phone_number: "formFieldLabel__phoneNumber",
  username: "formFieldLabel__username",
  first_name: "formFieldLabel__firstName",
  last_name: "formFieldLabel__lastName",
  password: "formFieldLabel__password",
} satisfies Record<string, TranslationKey>;

export function ContinueStep({ flow }: SignUpStepProps) {
  const runtime = useAuthRuntime();
  const { t, environment } = runtime;
  const { ep } = useComponentElements();
  const missing = flow.signUp?.missing_fields ?? [];
  const fields = missing.filter((name): name is keyof typeof FIELD_LABELS => Object.hasOwn(FIELD_LABELS, name));
  const needsConsent = missing.includes("legal_accepted");
  const [defaultValues] = useState({
    email_address: flow.signUp?.email_address ?? flow.initialForm.emailAddress,
    phone_number: flow.signUp?.phone_number ?? flow.initialForm.phoneNumber,
    username: flow.signUp?.username ?? flow.initialForm.username,
    first_name: flow.signUp?.first_name ?? flow.initialForm.firstName,
    last_name: flow.signUp?.last_name ?? flow.initialForm.lastName,
    password: "",
    legalAccepted: false,
  });
  const form = useAuthForm({
    defaultValues,
    onSubmit: async ({ value: values }) => {
      const payload: Record<string, unknown> = needsConsent ? { legalAccepted: values.legalAccepted } : {};
      for (const field of fields) {
        const value = values[field].trim();
        if (!value) continue;
        if (field === "email_address") payload.emailAddress = value;
        else if (field === "phone_number") payload.phoneNumber = value;
        else if (field === "username") payload.username = value;
        else if (field === "first_name") payload.firstName = value;
        else if (field === "last_name") payload.lastName = value;
        else if (field === "password") payload.password = value;
      }
      await flow.update(payload);
    },
  });

  const validatePassword = ({ value }: { value: string }) => {
    const password = value.trim();
    if (!password || passwordMeetsPolicy(password, environment.password)) return;
    return t("formFieldError__passwordLength", {
      min: environment.password.minLength,
      max: environment.password.maxLength,
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <FormError message={flow.error} />
      <AuthForm onSubmit={form.handleSubmit} busy={flow.busy} onError={flow.setError} {...ep("form", "flex flex-col gap-4")}>
        {fields.map((name) => (
          <form.AppField
            key={name}
            name={name}
            validators={name === "password" ? { onSubmit: validatePassword } : undefined}
          >
            {(field) => name === "phone_number" ? (
              <field.TextField label={t(FIELD_LABELS[name])} required>
                {(input) => <PhoneInput {...input} disabled={flow.busy} />}
              </field.TextField>
            ) : (
              <field.TextField
                label={t(FIELD_LABELS[name])}
                required
                type={name === "password" ? "password" : name === "email_address" ? "email" : "text"}
                autoComplete={name === "password" ? "new-password" : undefined}
                disabled={flow.busy}
                {...ep("formFieldInput")}
              />
            )}
          </form.AppField>
        ))}
        {needsConsent ? (
          <form.Field
            name="legalAccepted"
            validators={{ onSubmit: ({ value }) => (value ? undefined : t("formFieldError__required")) }}
          >
            {(field) => (
              <LegalConsentField value={field.state.value} onChange={field.handleChange} error={field.state.meta.errors[0]} />
            )}
          </form.Field>
        ) : null}
        {fields.length === 0 && !needsConsent ? (
          <p className="text-sm text-muted-foreground">{t("signUp.continue.subtitle")}</p>
        ) : null}
        <Button type="submit" disabled={flow.busy} {...ep("formButtonPrimary", "w-full")}>
          {flow.busy ? <Loader2Icon className="size-4 animate-spin" aria-hidden="true" /> : null}
          {t("signUp.continue.action")}
        </Button>
      </AuthForm>
      <div className="flex justify-center">
        <Button type="button" variant="ghost" size="sm" className="gap-1.5" onClick={() => flow.go("start")}>
          <ArrowLeftIcon className="size-4" aria-hidden="true" />
          {t("common.back")}
        </Button>
      </div>
    </div>
  );
}

export function SignUpSuccessStep() {
  const runtime = useAuthRuntime();
  const { t, environment, navigate } = runtime;
  return (
    <div className="flex flex-col items-center gap-3 py-2 text-center">
      <CheckCircle2Icon className="size-10 text-go" aria-hidden="true" />
      <p className="text-sm font-medium">{t("signUp.success.title", { applicationName: environment.app.name })}</p>
      <p className="text-sm text-muted-foreground">{t("signUp.success.message")}</p>
      <Button type="button" className="w-full" onClick={() => navigate(environment.app.homeUrl)}>
        {t("signUp.success.action")}
      </Button>
    </div>
  );
}
