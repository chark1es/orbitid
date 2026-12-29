import {
  DEFAULT_OIDC_ACCESS_TOKEN_LIFETIME_SECONDS,
  DEFAULT_OAUTH_APPLICATION_SCOPES,
  DEFAULT_OAUTH_GROUPS_CLAIM,
  type OAuthApplicationJSON,
} from "@orbitid/shared";

export type GroupsClaimMode = OAuthApplicationJSON["groups_claim"];

export interface AppForm {
  id?: string;
  name: string;
  redirectUris: string[];
  postLogoutRedirectUris: string[];
  originalRedirectUris: string[];
  originalPostLogoutRedirectUris: string[];
  scopes: string;
  publicClient: boolean;
  applicationType?: "web" | "native";
  requireOpenid: boolean;
  legacyUserInfo?: boolean;
  pkceRequired: boolean;
  consentScreenEnabled: boolean;
  accessTokenLifetimeSeconds: number;
  refreshTokenLifetimeSeconds: number;
  idTokenLifetimeSeconds: number;
  groupsClaim: GroupsClaimMode;
  /** Owning organization id; empty for an instance-wide application. */
  organizationId: string;
  /** The owner when the sheet opened, so the form can warn before access narrows. */
  originalOrganizationId: string;
  /** External billing portal shown to the application's users; empty for none. */
  billingPortalUrl: string;
  /** The billing portal when the sheet opened; the save sends the field only when it changed. */
  originalBillingPortalUrl: string;
}

/** Select value standing for "no owning organization" (Radix Select items cannot use an empty value). */
export const INSTANCE_WIDE = "__instance__";

export const EMPTY_FORM: AppForm = {
  name: "",
  redirectUris: [""],
  postLogoutRedirectUris: [""],
  originalRedirectUris: [],
  originalPostLogoutRedirectUris: [],
  scopes: DEFAULT_OAUTH_APPLICATION_SCOPES,
  // Most self-hosted integrations (Tinyauth, Authentik, Grafana, oauth2-proxy…) are confidential clients.
  publicClient: false,
  applicationType: "web",
  requireOpenid: true,
  pkceRequired: true,
  consentScreenEnabled: true,
  accessTokenLifetimeSeconds: DEFAULT_OIDC_ACCESS_TOKEN_LIFETIME_SECONDS,
  refreshTokenLifetimeSeconds: 2_592_000,
  idTokenLifetimeSeconds: 3600,
  groupsClaim: DEFAULT_OAUTH_GROUPS_CLAIM,
  organizationId: "",
  originalOrganizationId: "",
  billingPortalUrl: "",
  originalBillingPortalUrl: "",
};

export function numberFrom(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Space-separated scope lists in seeded apps may repeat a scope; keep the first position of each. */
export function uniqueScopes(scopes: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const scope of scopes.split(/\s+/)) {
    if (!scope || seen.has(scope)) continue;
    seen.add(scope);
    result.push(scope);
  }
  return result;
}

/** Schemes that run or read content in the browser instead of reaching an app; the server refuses them too. */
const UNSAFE_REDIRECT_SCHEMES = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:", "about:"]);

/**
 * A redirect URI is any absolute URL: http(s), or a custom scheme such as `com.example.app:/callback` for native apps
 * (RFC 8252 §7.1). It must not carry a fragment (RFC 6749 §3.1.2).
 */
export function isRedirectUri(value: string, applicationType?: "web" | "native", original: readonly string[] = []): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password || value.includes("#") || UNSAFE_REDIRECT_SCHEMES.has(url.protocol)) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!applicationType) return original.includes(value);
  if (applicationType !== "native" || !/^[^:]+:\/(?!\/)/.test(value)) return false;
  const labels = url.protocol.slice(0, -1).split(".");
  return labels.length > 1 && labels.every((label) =>
    /^[a-z0-9-]{1,63}$/i.test(label) && !label.startsWith("-") && !label.endsWith("-")
  );
}

export const LIFETIME_LIMITS = {
  access: { min: 60, max: 86_400 },
  refresh: { min: 60, max: 31_536_000 },
  id: { min: 60, max: 86_400 },
} as const;

export const GROUPS_CLAIM_OPTIONS: { value: GroupsClaimMode; label: string; description: string }[] = [
  { value: "all", label: "Slugs and role keys", description: "Organization slugs, organization roles and instance roles. Works for Grafana, Tinyauth and Authentik mappings." },
  { value: "organizations", label: "Organization slugs only", description: "One entry per organization, for example acme." },
  { value: "roles", label: "Role keys only", description: "Organization and instance role keys, for example org:admin or admin." },
  { value: "none", label: "No groups claim", description: "Omit the claim entirely." },
];
