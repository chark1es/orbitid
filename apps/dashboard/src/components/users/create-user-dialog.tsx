import { useRecordForm } from "../../lib/form";
import { useEffect, useState } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Switch,
} from "@orbitid/ui";
import { OVERLAY_WIDTH } from "../shared/overlay-sizes";
import { Loader2 } from "lucide-react";
import { useApiMutation } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { parseJsonObject } from "../../lib/format";
import { useInstance } from "../../lib/instance";
import {
  REQUIRED_FIELD_LABELS,
  buildCreateUserPayload,
  emptyCreateUserForm,
  missingRequiredFields,
  requiredUserFields,
  type CreateUserForm,
  type RequiredUserField,
} from "../../lib/users";
import { JsonEditor } from "../shared/json-editor";

export function CreateUserDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [error, setError] = useState<string | null>(null);
  const mutation = useApiMutation("POST", "/users", { invalidate: [["users"], ["stats"]] });
  const instance = useInstance();
  const required = requiredUserFields(instance.data);
  const editor = useRecordForm({
    defaultValues: emptyCreateUserForm(),
    validate,
    onInvalid: setError,
    onSubmit: async (value) => {
      setError(null);
      try {
        await mutation.mutateAsync(buildCreateUserPayload(value));
        close(false);
      } catch (cause) {
        setError(errorMessage(cause));
      }
    },
  });
  const { values: form, attempted, reset } = editor;
  useEffect(() => {
    if (open) {
      reset();
      setError(null);
    }
  }, [open, reset]);
  const missing = missingRequiredFields(form, required);
  const isMissing = (field: RequiredUserField) => attempted && missing.includes(field);
  const requiredMark = (field: RequiredUserField) =>
    required.has(field) ? <span className="text-muted-foreground"> (required)</span> : null;
  const missingProps = (field: RequiredUserField) => ({
    "aria-required": required.has(field) || undefined,
    "aria-invalid": isMissing(field) || undefined,
  });

  const metadataInvalid = [form.publicMetadata, form.privateMetadata, form.unsafeMetadata].some(
    (text) => text.trim() !== "" && !parseJsonObject(text).ok,
  );

  function close(next: boolean) {
    if (!next) {
      reset();
      setError(null);
    }
    onOpenChange(next);
  }

  function validate(value: CreateUserForm) {
    if (!instance.data) return "Load the instance settings before creating a user.";
    const missing = missingRequiredFields(value, required);
    if (missing.length > 0) {
      return `${missing.map((field) => REQUIRED_FIELD_LABELS[field]).join(", ")} ${missing.length === 1 ? "is" : "are"} required by this instance's settings.`;
    }
    if (!value.email.trim() && !value.phone.trim() && !value.username.trim()) {
      return "Provide at least one identifier: email, phone number or username.";
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className={`max-h-[90vh] overflow-y-auto ${OVERLAY_WIDTH.sheet}`}>
        <DialogHeader>
          <DialogTitle>Create user</DialogTitle>
          <DialogDescription>
            Adds an account directly, without an invitation. Share the password with the user yourself; no email is sent.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => { event.preventDefault(); void editor.submit(); }} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="create-email">Email address{requiredMark("email")}</Label>
              <Input
                id="create-email"
                type="email"
                value={form.email}
                onChange={(event) => editor.setFieldValue("email", event.target.value)}
                placeholder="ada@example.com"
                autoComplete="off"
                {...missingProps("email")}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="create-phone">Phone number{requiredMark("phone")}</Label>
              <Input
                id="create-phone"
                value={form.phone}
                onChange={(event) => editor.setFieldValue("phone", event.target.value)}
                placeholder="+15551234567"
                autoComplete="off"
                {...missingProps("phone")}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="create-username">Username{requiredMark("username")}</Label>
              <Input
                id="create-username"
                value={form.username}
                onChange={(event) => editor.setFieldValue("username", event.target.value)}
                autoComplete="off"
                {...missingProps("username")}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="create-password">Password</Label>
              <Input
                id="create-password"
                type="password"
                value={form.password}
                onChange={(event) => editor.setFieldValue("password", event.target.value)}
                autoComplete="new-password"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="create-first-name">First name{requiredMark("firstName")}</Label>
              <Input id="create-first-name" value={form.firstName} onChange={(event) => editor.setFieldValue("firstName", event.target.value)} {...missingProps("firstName")} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="create-last-name">Last name{requiredMark("lastName")}</Label>
              <Input id="create-last-name" value={form.lastName} onChange={(event) => editor.setFieldValue("lastName", event.target.value)} {...missingProps("lastName")} />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="create-external-id">External ID</Label>
              <Input
                id="create-external-id"
                value={form.externalId}
                onChange={(event) => editor.setFieldValue("externalId", event.target.value)}
                placeholder="Your system's user id"
                autoComplete="off"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-[4px] border border-border p-3">
            <div className="space-y-0.5">
              <Label htmlFor="create-require-reset">Require a new password at first sign-in</Label>
              <p id="create-require-reset-hint" className="text-xs text-muted-foreground">
                {!form.password
                  ? "Applies when you set a password above."
                  : form.requirePasswordReset
                    ? "The password above is temporary. The user replaces it at their first sign-in, unless they use enterprise SSO or passwords are turned off."
                    : "The user keeps the password above."}
              </p>
            </div>
            <Switch
              id="create-require-reset"
              aria-describedby="create-require-reset-hint"
              checked={form.password !== "" && form.requirePasswordReset}
              disabled={!form.password}
              onCheckedChange={(value) => editor.setFieldValue("requirePasswordReset", value)}
            />
          </div>

          <div className="flex items-center justify-between gap-3 rounded-[4px] border border-border p-3">
            <div className="space-y-0.5">
              <Label htmlFor="create-skip-checks">Skip password checks</Label>
              <p className="text-xs text-muted-foreground">Bypass length, complexity and pwned-password validation.</p>
            </div>
            <Switch id="create-skip-checks" checked={form.skipPasswordChecks} onCheckedChange={(value) => editor.setFieldValue("skipPasswordChecks", value)} />
          </div>

          <div className="border-t border-border" />

          <div className="space-y-4">
            <JsonEditor
              id="create-public-metadata"
              label="Public metadata"
              description="Readable from the Frontend API and included in the session token."
              value={form.publicMetadata}
              onChange={(value) => editor.setFieldValue("publicMetadata", value)}
              rows={4}
            />
            <JsonEditor
              id="create-private-metadata"
              label="Private metadata"
              description="Backend API only."
              value={form.privateMetadata}
              onChange={(value) => editor.setFieldValue("privateMetadata", value)}
              rows={4}
            />
            <JsonEditor
              id="create-unsafe-metadata"
              label="Unsafe metadata"
              description="Writable by the user from the client SDK."
              value={form.unsafeMetadata}
              onChange={(value) => editor.setFieldValue("unsafeMetadata", value)}
              rows={4}
            />
          </div>

          {instance.error ? <p role="alert" className="text-sm text-signal">Required field settings could not be loaded. <Button type="button" variant="outline" size="sm" onClick={() => void instance.refetch()}>Retry</Button></p> : null}
          {error ? (
            <p role="alert" className="rounded-[4px] border border-signal/40 bg-signal/5 px-3 py-2 text-sm text-signal">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)} disabled={mutation.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={!instance.data || mutation.isPending || metadataInvalid}>
              {mutation.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Create user
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
