import { useEffect, useRef, useState } from "react";
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@orbitid/ui";
import {
  DetailSheet,
  EndpointRow,
  Field,
  JsonEditor,
  StringListEditor,
  SwitchRow,
  ValidationSummary,
} from "../_config/ui";
import type { EnterpriseSsoController } from "./use-enterprise-sso";
import { type Protocol, samlSpDetails } from "./model";

export function SsoWizard({ ctl }: { ctl: EnterpriseSsoController }) {
  const {
    wizardOpen,
    setWizardOpen,
    step,
    setStep,
    editor,
    bases,
    domains,
    mapping,
    step0Errors,
    step1Errors,
    allErrors,
  } = ctl;
  const { values: form, setFieldValue, pending: saving, submit: createConnection } = editor;
  const errorRef = useRef<HTMLDivElement>(null);
  const [attemptedSteps, setAttemptedSteps] = useState<number[]>([]);
  useEffect(() => { if (!wizardOpen) setAttemptedSteps([]); }, [wizardOpen]);
  const stepErrors = step === 0 ? step0Errors : step1Errors;
  /** A fresh step is not an error state: only a Next attempt on it reveals its validation list. */
  const showStepErrors = attemptedSteps.includes(step);
  const next = () => {
    setAttemptedSteps((current) => (current.includes(step) ? current : [...current, step]));
    if (stepErrors.length > 0) {
      // The footer is sticky, so a message at the end of a long step can sit underneath it. Bring the
      // first problem into view instead of leaving Next looking like it did nothing.
      errorRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      return;
    }
    setStep((current) => current + 1);
  };

  return (
    <DetailSheet
      open={wizardOpen}
      onOpenChange={setWizardOpen}
      size="lg"
      title="Connect enterprise SSO"
      description={`Step ${step + 1} of 3: ${step === 0 ? "name and domains" : step === 1 ? "identity provider" : "review"}`}
      footer={
        <>
          <Button variant="outline" onClick={() => setWizardOpen(false)} disabled={saving}>
            Cancel
          </Button>
          {step > 0 ? (
            <Button variant="outline" onClick={() => setStep((current) => current - 1)} disabled={saving}>
              Back
            </Button>
          ) : null}
          {step < 2 ? (
            <Button onClick={next} disabled={saving}>
              Next
            </Button>
          ) : (
            <Button onClick={() => void createConnection()} disabled={saving || allErrors.length > 0}>
              {saving ? "Creating…" : "Create connection"}
            </Button>
          )}
        </>
      }
    >
      <div className="mb-4 flex gap-1" aria-hidden>
        {[0, 1, 2].map((index) => (
          <span key={index} className={`h-0.5 flex-1 ${index <= step ? "bg-foreground" : "bg-border"}`} />
        ))}
      </div>
      {step === 0 ? (
        <div className="space-y-4">
          <editor.AppField name="name">{(field) => (
            <field.TextField label="Connection name" id="sso-name" required placeholder="Corporate identity provider" />
          )}</editor.AppField>
          <Field label="Protocol" htmlFor="sso-protocol">
            <Select value={form.protocol} onValueChange={(protocol) => setFieldValue("protocol", protocol as Protocol)}>
              <SelectTrigger id="sso-protocol" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="saml">SAML 2.0</SelectItem>
                <SelectItem value="oidc">OpenID Connect</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Email domains" required description="Sign-ins with these email domains route to this connection.">
            <StringListEditor
              values={form.domains}
              onChange={(nextDomains) => setFieldValue("domains", nextDomains)}
              placeholder="example.com"
              addLabel="Add domain"
              inputType="text"
            />
          </Field>
          <div ref={errorRef}>
            <ValidationSummary errors={showStepErrors ? step0Errors : []} title="Fix these to continue" />
          </div>
        </div>
      ) : step === 1 ? (
        <div className="space-y-4">
          {form.protocol === "saml" ? (
            <>
              <Field
                label="Metadata URL"
                htmlFor="sso-idp-metadata-url"
                description="Optional: fetch entity ID, SSO URL and signing certificate from the IdP's metadata. Explicit fields below override it."
              >
                <Input
                  id="sso-idp-metadata-url"
                  value={form.idpMetadataUrl}
                  onChange={(event) => setFieldValue("idpMetadataUrl", event.target.value)}
                  placeholder="https://idp.example.com/metadata"
                  className="font-data text-xs"
                />
              </Field>
              <Field label="Or upload metadata XML" htmlFor="sso-idp-metadata-file" description="A file from the IdP, or paste the XML in the box below.">
                <Input
                  id="sso-idp-metadata-file"
                  type="file"
                  accept=".xml,application/xml,text/xml"
                  className="h-[34px] py-0 text-xs file:h-[34px] file:rounded-sm file:border-0 file:bg-muted file:px-2.5 file:text-xs file:font-medium file:text-foreground"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    void file.text().then((xml) => setFieldValue("idpMetadataXml", xml));
                  }}
                />
              </Field>
              {form.idpMetadataXml.trim() ? (
                <Field label="Metadata XML" htmlFor="sso-idp-metadata-xml">
                  <Textarea
                    id="sso-idp-metadata-xml"
                    rows={4}
                    value={form.idpMetadataXml}
                    onChange={(event) => setFieldValue("idpMetadataXml", event.target.value)}
                    className="font-data text-xs"
                  />
                </Field>
              ) : null}
              <editor.AppField name="idpEntityId">{(field) => (
                <field.TextField label="IdP entity ID" id="sso-idp-entity" required={!form.idpMetadataUrl.trim() && !form.idpMetadataXml.trim()} placeholder="https://idp.example.com/entity" className="font-data text-xs" />
              )}</editor.AppField>
              <editor.AppField name="idpSsoUrl">{(field) => (
                <field.TextField label="IdP SSO URL" id="sso-idp-sso" required={!form.idpMetadataUrl.trim() && !form.idpMetadataXml.trim()} placeholder="https://idp.example.com/app/sso/saml" className="font-data text-xs" />
              )}</editor.AppField>
              <Field label="IdP signing certificate" htmlFor="sso-idp-cert" required={!form.idpMetadataUrl.trim() && !form.idpMetadataXml.trim()} description="PEM or Base64 X.509 certificate.">
                <Textarea
                  id="sso-idp-cert"
                  rows={5}
                  value={form.idpCertificate}
                  onChange={(event) => setFieldValue("idpCertificate", event.target.value)}
                  className="font-data text-xs"
                  placeholder="-----BEGIN CERTIFICATE-----"
                />
              </Field>
              <Field label="Attribute mapping (JSON)" error={mapping.error}>
                <JsonEditor
                  value={form.attributeMappingText}
                  onChange={(attributeMappingText) => setFieldValue("attributeMappingText", attributeMappingText)}
                  rows={6}
                  error={mapping.error}
                  aria-label="Attribute mapping"
                />
              </Field>
            </>
          ) : (
            <>
              <editor.AppField name="discoveryUrl">{(field) => (
                <field.TextField label="Discovery URL" id="sso-oidc-discovery" required placeholder="https://auth.example.com/.well-known/openid-configuration" className="font-data text-xs" />
              )}</editor.AppField>
              <div className="grid gap-4 sm:grid-cols-2">
                <editor.AppField name="clientId">{(field) => (
                  <field.TextField label="Client ID" id="sso-oidc-client-id" required className="font-data text-xs" />
                )}</editor.AppField>
                <editor.AppField name="clientSecret">{(field) => (
                  <field.TextField label="Client secret" id="sso-oidc-client-secret" required type="password" autoComplete="new-password" />
                )}</editor.AppField>
              </div>
            </>
          )}
          <div ref={errorRef}>
            <ValidationSummary errors={showStepErrors ? step1Errors : []} title="Fix these to continue" />
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <dl className="divide-y divide-border border-y border-border">
            <div className="flex items-baseline justify-between gap-4 py-2">
              <dt className="text-xs text-muted-foreground">Name</dt>
              <dd className="text-sm font-medium">{form.name || "Not set"}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-2">
              <dt className="text-xs text-muted-foreground">Protocol</dt>
              <dd className="font-data text-xs uppercase">{form.protocol}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-2">
              <dt className="text-xs text-muted-foreground">Domains</dt>
              <dd className="text-sm font-medium">{domains.join(", ") || "Not set"}</dd>
            </div>
          </dl>
          {form.protocol === "saml" ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">Service provider details</p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                The connection is created inactive. Your IdP needs these values, but the connection ID is assigned on creation. Open the
                connection afterward to copy the final values.
              </p>
              {bases.map(({ url, label, hosted }) => {
                const sp = samlSpDetails({ id: "pending" }, url, hosted);
                return (
                  <div key={url}>
                    {label && <p className="text-sm font-medium">{label}</p>}
                    <EndpointRow label="ACS URL" url={sp.acsUrl} />
                    <EndpointRow label="SP entity ID" url={sp.entityId} />
                    <EndpointRow label="Metadata URL" url={sp.metadataUrl} />
                  </div>
                );
              })}
            </div>
          ) : null}
          <SwitchRow
            label="Allow subdomains"
            description="Match users in subdomains of the configured domains."
            checked={form.allowSubdomains}
            onCheckedChange={(allowSubdomains) => setFieldValue("allowSubdomains", allowSubdomains)}
          />
          <SwitchRow
            label="Allow IdP-initiated sign-in"
            description="Accept unsolicited SAML responses from the identity provider."
            checked={form.allowIdpInitiated}
            onCheckedChange={(allowIdpInitiated) => setFieldValue("allowIdpInitiated", allowIdpInitiated)}
          />
          <SwitchRow
            label="Sync user attributes"
            description="Update first name, last name, and image from IdP claims on each sign-in."
            checked={form.syncUserAttributes}
            onCheckedChange={(syncUserAttributes) => setFieldValue("syncUserAttributes", syncUserAttributes)}
          />
          <ValidationSummary errors={allErrors} title="Fix these before creating the connection" />
        </div>
      )}
    </DetailSheet>
  );
}
