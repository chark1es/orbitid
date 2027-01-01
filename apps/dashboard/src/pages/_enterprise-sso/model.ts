import type { EnterpriseConnectionJSON } from "@orbitid/shared";
import { formatJson } from "../_config/settings";

export type Protocol = "saml" | "oidc";

export interface SsoForm {
  name: string;
  protocol: Protocol;
  domains: string[];
  idpEntityId: string;
  idpSsoUrl: string;
  idpCertificate: string;
  /** Optional import: a metadata URL, or the XML itself pasted/uploaded. */
  idpMetadataUrl: string;
  idpMetadataXml: string;
  attributeMappingText: string;
  discoveryUrl: string;
  clientId: string;
  clientSecret: string;
  allowSubdomains: boolean;
  allowIdpInitiated: boolean;
  syncUserAttributes: boolean;
  disableAdditionalIdentifications: boolean;
}

export const EMPTY_FORM: SsoForm = {
  name: "",
  protocol: "saml",
  domains: [""],
  idpEntityId: "",
  idpSsoUrl: "",
  idpCertificate: "",
  idpMetadataUrl: "",
  idpMetadataXml: "",
  attributeMappingText: formatJson({
    email: "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress",
    first_name: "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname",
    last_name: "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname",
  }),
  discoveryUrl: "",
  clientId: "",
  clientSecret: "",
  allowSubdomains: false,
  allowIdpInitiated: false,
  syncUserAttributes: true,
  disableAdditionalIdentifications: false,
};

export function samlSpDetails(connection: Pick<EnterpriseConnectionJSON, "id" | "saml">, apiUrl: string, hosted: boolean) {
  // The API advertises the public SP. Ask explicitly for the hosted SP when a proxy is configured.
  const saml = hosted ? undefined : connection.saml;
  const path = `/v1/saml/${connection.id}`;
  const metadataPath = `${path}/metadata${hosted ? "?auth_base=canonical" : ""}`;
  return {
    acsUrl: saml?.acs_url || `${apiUrl}${path}/acs`,
    entityId: saml?.sp_entity_id || apiUrl + path,
    metadataUrl: saml?.sp_metadata_url || apiUrl + metadataPath,
    metadataPath,
  };
}
