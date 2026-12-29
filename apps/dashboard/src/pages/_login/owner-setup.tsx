import { useEffect, useRef, useState } from "react";
import { useForm } from "@tanstack/react-form";
import { Button, Input, Label } from "@orbitid/ui";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { useAuth } from "../../lib/auth";
import { errorMessage } from "../../lib/errors";
import { FormError } from "./form-error";

/** First run: the person who finishes this form owns the instance. */
export function OwnerSetup({ onDone }: { onDone: () => void }) {
  const { setupOwner } = useAuth();
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const element = useRef<HTMLFormElement>(null);
  const form = useForm({
    defaultValues: { firstName: "", lastName: "", email: "", password: "" },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      if (!value.email.trim()) {
        setError("Enter the email address you will sign in with.");
        return;
      }
      if (!value.password) {
        setError("Choose a password for the owner account.");
        return;
      }
      try {
        await setupOwner({
          first_name: value.firstName.trim() || undefined,
          last_name: value.lastName.trim() || undefined,
          email_address: value.email.trim(),
          password: value.password,
        });
        formApi.setFieldValue("password", "");
        onDone();
      } catch (cause) {
        setError(errorMessage(cause, "The instance did not answer. Check that the server is running, then try again."));
      }
    },
  });

  useEffect(() => {
    const node = element.current;
    if (!node) return;
    // Password managers can fill silently before hydration or just before submit.
    const sync = () => {
      const data = new FormData(node);
      for (const name of ["firstName", "lastName", "email", "password"] as const) {
        const value = data.get(name);
        if (typeof value === "string" && value !== form.getFieldValue(name)) form.setFieldValue(name, value);
      }
    };
    sync();
    node.addEventListener("submit", sync);
    return () => node.removeEventListener("submit", sync);
  }, [form]);

  return (
    <>
      <h1 id="sign-in-heading" className="text-[1.75rem] leading-tight">
        Create the owner account
      </h1>
      <p className="mt-2 max-w-[60ch] text-sm text-muted-foreground">
        This instance has no accounts yet. The account you create here becomes its owner and opens the admin console;
        no secret key needed.
      </p>

      <form
        ref={element}
        method="post"
        className="mt-8 space-y-5"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!form.state.isSubmitting) void form.handleSubmit();
        }}
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="owner-first-name">First name</Label>
            <form.Field name="firstName">
              {(field) => (
                <Input
                  id="owner-first-name"
                  name={field.name}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  autoComplete="given-name"
                />
              )}
            </form.Field>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="owner-last-name">Last name</Label>
            <form.Field name="lastName">
              {(field) => (
                <Input
                  id="owner-last-name"
                  name={field.name}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  autoComplete="family-name"
                />
              )}
            </form.Field>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="owner-email">Email address</Label>
          <form.Field name="email">
            {(field) => (
              <Input
                id="owner-email"
                type="email"
                name={field.name}
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                autoComplete="email"
                spellCheck={false}
                required
                aria-invalid={!!error}
                aria-describedby={error ? "setup-error" : undefined}
              />
            )}
          </form.Field>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="owner-password">Password</Label>
          <div className="relative">
            <form.Field name="password">
              {(field) => (
                <Input
                  id="owner-password"
                  type={showPassword ? "text" : "password"}
                  name={field.name}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  autoComplete="new-password"
                  className="pr-9"
                  required
                />
              )}
            </form.Field>
            <button
              type="button"
              className="absolute inset-y-0 right-0 grid w-9 place-items-center rounded-r-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((current) => !current)}
            >
              {showPassword ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
            </button>
          </div>
          <p className="text-xs text-muted-foreground">
            You sign in with this email and password from now on. The instance's password rules apply.
          </p>
        </div>

        {error ? <FormError id="setup-error" title="Could not create the owner" message={error} /> : null}

        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(pending) => (
            <Button type="submit" className="w-full" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {pending ? "Creating the owner" : "Create owner and open the console"}
            </Button>
          )}
        </form.Subscribe>
      </form>
    </>
  );
}

export function OwnerSetupHelp() {
  return (
    <>
      <h2 id="help-heading" className="text-[0.9375rem] font-heading tracking-[-0.01em]">
        What the owner can do
      </h2>
      <dl className="mt-4 space-y-4 text-sm">
        <div>
          <dt className="font-medium">Run the console</dt>
          <dd className="mt-0.5 text-muted-foreground">
            The owner opens this dashboard by signing in, the same way your users sign in to your apps.
          </dd>
        </div>
        <div>
          <dt className="font-medium">Bring in other admins</dt>
          <dd className="mt-0.5 text-muted-foreground">
            Give any user the <span className="text-foreground">Administrator</span> role from their page, under Roles.
          </dd>
        </div>
        <div>
          <dt className="font-medium">Keep the secret key as a fallback</dt>
          <dd className="mt-0.5 text-muted-foreground">
            <code className="font-data text-foreground">orbitid keys</code> still prints a key that signs in here, for
            when no account can.
          </dd>
        </div>
      </dl>
    </>
  );
}
