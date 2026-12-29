import { useEffect } from "react";
import { useForm, useSelector } from "@tanstack/react-form";
import type { SocialProviderConfig } from "@orbitid/shared";
import { Button, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@orbitid/ui";
import { textToList } from "../_config/settings";
import { CheckboxRow, CopyButton, DetailSheet, Field, ValidationSummary } from "../_config/ui";
import { customKeyErrors, customKeyValue, type ProviderProtocol } from "./model";

const EMPTY = {
  name: "",
  key: "",
  protocol: "oidc" as ProviderProtocol,
  source: "discovery" as "discovery" | "manual",
  discoveryUrl: "",
  authorizationUrl: "",
  tokenUrl: "",
  userinfoUrl: "",
  jwksUrl: "",
  issuer: "",
  clientId: "",
  clientSecret: "",
  scopes: "openid, email, profile",
  pkce: true,
  trustEmailVerified: false,
};

type ProviderDraft = typeof EMPTY;
type TextField = Exclude<keyof ProviderDraft, "pkce" | "trustEmailVerified" | "protocol" | "source">;

function providerIssues(form: ProviderDraft, existingKeys: string[]) {
  const issues: { field: TextField; message: string }[] = [];
  if (!form.name.trim()) issues.push({ field: "name", message: "Display name is required." });
  for (const message of customKeyErrors(form.key, existingKeys)) issues.push({ field: "key", message });
  if (!form.clientId.trim()) issues.push({ field: "clientId", message: "Client ID is required." });
  if (!form.clientSecret.trim() && !form.pkce) {
    issues.push({ field: "clientSecret", message: "Client secret is required when PKCE is off." });
  }
  const manual = form.source === "manual";
  if (manual) {
    if (!form.authorizationUrl.trim()) issues.push({ field: "authorizationUrl", message: "Authorization URL is required." });
    else if (!/^https?:\/\//i.test(form.authorizationUrl.trim())) issues.push({ field: "authorizationUrl", message: "Authorization URL must be an http(s) URL." });
    if (!form.tokenUrl.trim()) issues.push({ field: "tokenUrl", message: "Token URL is required." });
    else if (!/^https?:\/\//i.test(form.tokenUrl.trim())) issues.push({ field: "tokenUrl", message: "Token URL must be an http(s) URL." });
    if (form.protocol === "oidc") {
      if (!form.issuer.trim()) issues.push({ field: "issuer", message: "OpenID Connect needs an issuer." });
      else if (!/^https?:\/\//i.test(form.issuer.trim())) issues.push({ field: "issuer", message: "Issuer must be an http(s) URL." });
      if (!form.jwksUrl.trim()) issues.push({ field: "jwksUrl", message: "OpenID Connect needs a JWKS URL." });
      else if (!/^https?:\/\//i.test(form.jwksUrl.trim())) issues.push({ field: "jwksUrl", message: "JWKS URL must be an http(s) URL." });
    }
    if (form.protocol === "oauth2") {
      if (!form.userinfoUrl.trim()) issues.push({ field: "userinfoUrl", message: "OAuth 2.0 needs a userinfo URL." });
      else if (!/^https?:\/\//i.test(form.userinfoUrl.trim())) issues.push({ field: "userinfoUrl", message: "Userinfo URL must be an http(s) URL." });
    }
  } else if (!form.discoveryUrl.trim()) {
    issues.push({ field: "discoveryUrl", message: "Discovery URL is required." });
  } else if (!/^https?:\/\//i.test(form.discoveryUrl.trim())) {
    issues.push({ field: "discoveryUrl", message: "Discovery URL must be an http(s) URL." });
  }
  return issues;
}

function providerConfig(form: ProviderDraft): SocialProviderConfig {
  return {
    enabled: true,
    name: form.name.trim(),
    clientId: form.clientId.trim(),
    clientSecret: form.clientSecret,
    scopes: textToList(form.scopes),
    authenticatableAtSignIn: true,
    protocol: form.protocol,
    clientAuthMethod: "client_secret_basic",
    pkce: form.pkce,
    trustEmailVerified: form.trustEmailVerified,
    claimMapping: { sub: "", email: "", emailVerified: "", name: "", firstName: "", lastName: "", username: "", picture: "" },
    ...(form.source === "manual"
      ? {
          authorizationUrl: form.authorizationUrl.trim(),
          tokenUrl: form.tokenUrl.trim(),
          userinfoUrl: form.userinfoUrl.trim() || undefined,
          jwksUrl: form.jwksUrl.trim() || undefined,
          issuer: form.issuer.trim() || undefined,
          discoveryUrl: "",
        }
      : { discoveryUrl: form.discoveryUrl.trim(), scopes: textToList(form.scopes || (form.protocol === "oauth2" ? "" : "openid, email, profile")) }),
  };
}

export function AddProviderSheet({
  open,
  onOpenChange,
  apiUrl,
  existingKeys,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  apiUrl: string;
  existingKeys: string[];
  onAdd: (key: string, config: SocialProviderConfig) => void;
}) {
  const form = useForm({
    defaultValues: EMPTY,
    validators: {
      onSubmit: ({ value }) => providerIssues(value, existingKeys)[0]?.message,
    },
    onSubmit: ({ value }) => {
      onAdd(`custom_${customKeyValue(value.key)}`, providerConfig(value));
    },
  });
  const protocol = useSelector(form.store, (state) => state.values.protocol);
  const source = useSelector(form.store, (state) => state.values.source);
  const key = useSelector(form.store, (state) => customKeyValue(state.values.key));

  useEffect(() => {
    if (!open) form.reset();
  }, [form, open]);

  const textField = (name: TextField, props: {
    label: string;
    id: string;
    required?: boolean;
    description?: string;
    placeholder?: string;
  }) => (
    <form.Field name={name}>
      {(field) => (
        <Field label={props.label} htmlFor={props.id} required={props.required} description={props.description}>
          <Input
            id={props.id}
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
            onBlur={field.handleBlur}
            placeholder={props.placeholder}
            type={name === "clientSecret" ? "password" : undefined}
            autoComplete={name === "clientSecret" ? "new-password" : undefined}
            className={name === "name" || name === "clientSecret" ? undefined : "font-data text-xs"}
          />
        </Field>
      )}
    </form.Field>
  );

  return (
    <DetailSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Add custom provider"
      description="Connect any OpenID Connect or OAuth 2.0 provider. Use a discovery document when it publishes one."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => { if (!form.state.isSubmitting) void form.handleSubmit(); }}>
            Add provider
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          {textField("name", { id: "custom-name", label: "Display name", required: true, placeholder: "Acme ID" })}
          {textField("key", {
            id: "custom-key", label: "Provider key", required: true, placeholder: "acme",
            description: "Stored as custom_<key>; it appears in strategies and in the callback URL.",
          })}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Protocol" htmlFor="custom-protocol">
            <Select value={protocol} onValueChange={(value) => form.setFieldValue("protocol", value as ProviderProtocol)}>
              <SelectTrigger id="custom-protocol" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="oidc">OpenID Connect</SelectItem>
                <SelectItem value="oauth2">OAuth 2.0</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Endpoints" htmlFor="custom-source">
            <Select value={source} onValueChange={(value) => form.setFieldValue("source", value as ProviderDraft["source"])}>
              <SelectTrigger id="custom-source" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="discovery">Discovery document</SelectItem>
                <SelectItem value="manual">Manual endpoints</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </div>
        {source === "manual" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            {textField("authorizationUrl", {
              id: "custom-auth-url", label: "Authorization URL", required: true, placeholder: "https://provider.example/oauth/authorize",
            })}
            {textField("tokenUrl", {
              id: "custom-token-url", label: "Token URL", required: true, placeholder: "https://provider.example/oauth/token",
            })}
            {textField("userinfoUrl", {
              id: "custom-userinfo-url", label: "Userinfo URL", required: protocol === "oauth2", placeholder: "https://provider.example/oauth/userinfo",
            })}
            {textField("jwksUrl", {
              id: "custom-jwks-url", label: "JWKS URL", required: protocol === "oidc", placeholder: "https://provider.example/.well-known/jwks.json",
            })}
            {textField("issuer", {
              id: "custom-issuer", label: "Issuer", required: protocol === "oidc",
              description: "Expected `iss` claim.", placeholder: "https://provider.example",
            })}
          </div>
        ) : (
          textField("discoveryUrl", {
            id: "custom-discovery", label: "Discovery URL", required: true, placeholder: "https://auth.acme.com/.well-known/openid-configuration",
          })
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          {textField("clientId", { id: "custom-client-id", label: "Client ID", required: true })}
          {textField("clientSecret", {
            id: "custom-client-secret", label: "Client secret", description: "Optional for a public client that uses PKCE.",
          })}
        </div>
        {textField("scopes", { id: "custom-scopes", label: "Scopes" })}
        <div className="grid gap-4 sm:grid-cols-2">
          <form.Field name="pkce">
            {(field) => (
              <CheckboxRow label="Use PKCE (S256)" description="Recommended for every provider." checked={field.state.value} onCheckedChange={field.handleChange} />
            )}
          </form.Field>
          <form.Field name="trustEmailVerified">
            {(field) => (
              <CheckboxRow label="Trust email as verified" description="Only when the provider checks addresses but sends no email_verified claim." checked={field.state.value} onCheckedChange={field.handleChange} />
            )}
          </form.Field>
        </div>
        {key ? (
          <div className="flex items-center justify-between gap-4 border-y border-border py-2">
            <div className="min-w-0">
              <p className="text-[0.8125rem] font-medium">Callback URL</p>
              <code className="block truncate font-data text-xs text-muted-foreground">{`${apiUrl.replace(/\/+$/, "")}/v1/oauth_callback/custom_${key}`}</code>
            </div>
            <CopyButton value={`${apiUrl.replace(/\/+$/, "")}/v1/oauth_callback/custom_${key}`} size="sm" variant="outline" label="Copy" />
          </div>
        ) : null}
        <p className="text-xs leading-relaxed text-muted-foreground">
          After adding, open the provider to test the endpoints, map claims and edit the scopes.
        </p>
        <form.Subscribe selector={({ values, fieldMeta, submissionAttempts }) =>
          providerIssues(values, existingKeys)
            .filter(({ field }) => submissionAttempts > 0 || fieldMeta[field]?.isBlurred)
            .map(({ message }) => message)
        }>
          {(errors) => <ValidationSummary errors={errors} title="Fill the required fields" />}
        </form.Subscribe>
      </div>
    </DetailSheet>
  );
}
