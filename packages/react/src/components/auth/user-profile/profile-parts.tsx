import { useRef, useState } from "react";
import { Avatar, AvatarFallback, AvatarImage, Button } from "@orbitid/ui";
import { CameraIcon } from "lucide-react";
import { errorMessage, initials, primaryIdentifier } from "../_shared/api";
import type { TranslateFn } from "../_shared/w6";
import { useAuthRuntime, type OrbitUser } from "../_shared/w6";
import { AuthForm } from "../_shared/auth-form";
import { requiredText, useAuthForm } from "../_shared/field";

export function emailVerificationStatus(resource: { verification?: unknown }): string | null {
  if (typeof resource.verification !== "object" || resource.verification === null) return null;
  const status = Reflect.get(resource.verification, "status");
  return typeof status === "string" ? status : null;
}

export function providerDisplayName(provider: string): string {
  return provider.replace(/^oauth_/, "").replace(/[_-]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function messageFor(t: TranslateFn, caught: unknown): string {
  return errorMessage(t, caught);
}

export function ProfileImageEditor({
  user,
  onChanged,
  onError,
}: {
  user: OrbitUser;
  onChanged: () => Promise<void>;
  onError: (caught: unknown) => void;
}) {
  const runtime = useAuthRuntime();
  const { t } = runtime;
  const input = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);

  const upload = async (file: File | null) => {
    setBusy(true);
    try {
      if (file) await user.setProfileImage?.({ file });
      else if (user.deleteProfileImage) await user.deleteProfileImage();
      else await user.removeProfileImage?.();
      await onChanged();
    } catch (caught) {
      onError(caught);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-4">
      <Avatar className="size-16 border">
        {user.image_url ? <AvatarImage src={user.image_url} alt="" /> : null}
        <AvatarFallback className="text-lg font-semibold">{initials(user)}</AvatarFallback>
      </Avatar>
      <div className="flex flex-wrap gap-2">
        <input
          ref={input}
          type="file"
          accept="image/*"
          className="sr-only"
          aria-label={t("userProfile.profile.upload")}
          onChange={(event) => {
            const file = event.target.files?.[0] ?? null;
            void upload(file);
            event.target.value = "";
          }}
        />
        <Button type="button" variant="outline" size="sm" className="gap-1.5" disabled={busy} onClick={() => input.current?.click()}>
          <CameraIcon className="size-4" aria-hidden="true" />
          {t("userProfile.profile.upload")}
        </Button>
        {user.has_image ? (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void upload(null)}>
            {t("userProfile.profile.removeImage")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function ProfileForm({
  user,
  onSaved,
  onError,
}: {
  user: OrbitUser;
  onSaved: () => void;
  onError: (caught: unknown) => void;
}) {
  const runtime = useAuthRuntime();
  const { t, environment: { attributes } } = runtime;
  const required = requiredText(t("formFieldError__required"));
  const [defaultValues] = useState({
    firstName: user.first_name ?? "",
    lastName: user.last_name ?? "",
    username: user.username ?? "",
  });
  const [saving, setSaving] = useState(false);

  const form = useAuthForm({
    defaultValues,
    onSubmit: async ({ value: values }) => {
      setSaving(true);
      try {
        const payload: Record<string, unknown> = {};
        if (attributes.first_name.enabled) payload.firstName = values.firstName.trim() || null;
        if (attributes.last_name.enabled) payload.lastName = values.lastName.trim() || null;
        if (attributes.username.enabled && values.username.trim() && values.username.trim() !== user.username) {
          payload.username = values.username.trim();
        }
        if (user.update) await user.update(payload);
        onSaved();
      } catch (caught) {
        onError(caught);
      } finally {
        setSaving(false);
      }
    },
  });

  return (
    <AuthForm onSubmit={form.handleSubmit} busy={saving} onError={onError} className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {attributes.first_name.enabled ? (
          <form.AppField name="firstName" validators={attributes.first_name.required ? required : undefined}>
            {(field) => (
              <field.TextField
                label={t("formFieldLabel__firstName")}
                required={attributes.first_name.required}
                autoComplete="given-name"
              />
            )}
          </form.AppField>
        ) : null}
        {attributes.last_name.enabled ? (
          <form.AppField name="lastName" validators={attributes.last_name.required ? required : undefined}>
            {(field) => (
              <field.TextField
                label={t("formFieldLabel__lastName")}
                required={attributes.last_name.required}
                autoComplete="family-name"
              />
            )}
          </form.AppField>
        ) : null}
      </div>
      {attributes.username.enabled ? (
        <form.AppField name="username" validators={attributes.username.required ? required : undefined}>
          {(field) => (
            <field.TextField
              label={t("formFieldLabel__username")}
              required={attributes.username.required}
              autoComplete="username"
            />
          )}
        </form.AppField>
      ) : null}
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? t("common.saving") : t("userProfile.profile.save")}
        </Button>
        <span className="text-xs text-muted-foreground">{primaryIdentifier(user)}</span>
      </div>
    </AuthForm>
  );
}
