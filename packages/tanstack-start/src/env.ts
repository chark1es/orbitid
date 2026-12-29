import { frontendApiFromPublishableKey, getPublicEnv, stripTrailingSlash } from "./public-env";
import type { JwtKey } from "./token";

const JWKS_PATH = "/.well-known/jwks.json";

function readEnv(name: string): string | undefined {
  return typeof process !== "undefined" ? process.env[name]?.trim() || undefined : undefined;
}

export function getWebhookSecret(): string | undefined {
  return readEnv("ORBITID_WEBHOOK_SECRET");
}

export function resolveJwksUrl(apiUrl: string): string {
  if (apiUrl.endsWith(JWKS_PATH)) return apiUrl;
  return `${stripTrailingSlash(apiUrl)}${JWKS_PATH}`;
}

/** `ORBITID_AUTHORIZED_PARTIES` is a comma-separated list of allowed origins. */
export function parseAuthorizedParties(value: string | string[] | undefined): string[] | undefined {
  if (!value) return undefined;
  const list = Array.isArray(value) ? value : value.split(",");
  const parties = list.map((p) => stripTrailingSlash(p.trim())).filter(Boolean);
  return parties.length > 0 ? parties : undefined;
}

export interface ServerEnvOverrides {
  publishableKey?: string;
  secretKey?: string;
  jwtKey?: JwtKey;
  apiUrl?: string;
  jwksUrl?: string;
  authorizedParties?: string[] | string;
  /** Expected `iss` of session tokens. Defaults to the Frontend API URL encoded in the publishable key. */
  issuer?: string;
  signInUrl?: string;
  signUpUrl?: string;
  afterSignInUrl?: string;
  afterSignUpUrl?: string;
  clockSkewInMs?: number;
  /** Expiry skew (`exp`) in milliseconds. Defaults to 10 s; bounds the real revocation window. */
  expClockSkewInMs?: number;
}

export interface ResolvedServerEnv {
  publishableKey: string | undefined;
  secretKey: string | undefined;
  jwtKey: JwtKey | undefined;
  apiUrl: string;
  frontendApiUrl: string;
  jwksUrl: string;
  authorizedParties: string[] | undefined;
  /** Expected token issuer (the server's public URL): the publishable key's URL, else the API URL. */
  issuer: string;
  signInUrl: string;
  signUpUrl: string;
  afterSignInUrl: string;
  afterSignUpUrl: string;
  clockSkewInMs: number | undefined;
  expClockSkewInMs: number | undefined;
}

/** Merge explicit options with environment variables. Used by middleware, `auth()` and helpers. */
export function getServerEnv(overrides: ServerEnvOverrides = {}): ResolvedServerEnv {
  const publicEnv = getPublicEnv(overrides);
  const { publishableKey } = publicEnv;
  const apiUrl = stripTrailingSlash(overrides.apiUrl ?? readEnv("ORBITID_API_URL") ?? publicEnv.apiUrl);
  return {
    ...publicEnv,
    secretKey: overrides.secretKey ?? readEnv("ORBITID_SECRET_KEY"),
    jwtKey: overrides.jwtKey ?? readEnv("ORBITID_JWT_KEY"),
    apiUrl,
    frontendApiUrl: publicEnv.apiUrl,
    jwksUrl: overrides.jwksUrl ?? resolveJwksUrl(apiUrl),
    authorizedParties: parseAuthorizedParties(overrides.authorizedParties ?? readEnv("ORBITID_AUTHORIZED_PARTIES")),
    issuer: overrides.issuer ? stripTrailingSlash(overrides.issuer) : frontendApiFromPublishableKey(publishableKey) ?? apiUrl,
    clockSkewInMs: overrides.clockSkewInMs,
    expClockSkewInMs: overrides.expClockSkewInMs,
  };
}

/** C0 control characters and DEL, which browsers drop or truncate in a URL and so change what it means. */
const UNSAFE_URL_CHARS = /[\u0000-\u001f\u007f]/;

/** Resolve a (possibly relative) app URL against the current origin. */
export function toAbsoluteUrl(url: string, origin: string): string {
  const base = new URL(origin);
  const fallback = new URL("/", base).toString();
  // An absolute URL is a configured value (sign-in page on another host), so it is used as given — but only
  // over http(s): `javascript:`, `data:` and friends must never be handed to a redirect, and a
  // URL carrying credentials must not become the redirect target.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fallback;
      if (parsed.username || parsed.password) return fallback;
      return url;
    } catch {
      return fallback;
    }
  }
  // Control characters are dropped or reinterpreted by the URL parser (`\t`, `\n`) and `\` is read as `/`,
  // so `/\evil.test` and `/<TAB>/evil.test` become protocol-relative. Resolve first, then insist the result
  // is still this origin — a string-prefix check cannot see that.
  if (UNSAFE_URL_CHARS.test(url)) return fallback;
  try {
    const resolved = new URL(url, base);
    if (resolved.origin !== base.origin) return fallback;
    return resolved.toString();
  } catch {
    return fallback;
  }
}
