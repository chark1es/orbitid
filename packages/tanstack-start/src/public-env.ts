/// <reference types="vite/client" />
import { decodePublishableKey, isPublishableKey } from "@orbitid/shared";

export const ENV_KEYS = {
  publishableKey: "VITE_ORBITID_PUBLISHABLE_KEY",
  signInUrl: "VITE_ORBITID_SIGN_IN_URL",
  signUpUrl: "VITE_ORBITID_SIGN_UP_URL",
  afterSignInUrl: "VITE_ORBITID_AFTER_SIGN_IN_URL",
  afterSignUpUrl: "VITE_ORBITID_AFTER_SIGN_UP_URL",
  apiUrl: "VITE_ORBITID_API_URL",
} as const;

export const DEFAULT_SIGN_IN_URL = "/sign-in";
export const DEFAULT_SIGN_UP_URL = "/sign-up";
export const DEFAULT_AFTER_SIGN_IN_URL = "/";
export const DEFAULT_AFTER_SIGN_UP_URL = "/";
export const DEFAULT_API_URL = "http://localhost:4000";

// Vite replaces literal reads when compiling the consuming app. SSR also supports runtime configuration.
function readPublicEnvLiteral(): Record<string, string | undefined> {
  return {
    [ENV_KEYS.publishableKey]: import.meta.env?.VITE_ORBITID_PUBLISHABLE_KEY,
    [ENV_KEYS.signInUrl]: import.meta.env?.VITE_ORBITID_SIGN_IN_URL,
    [ENV_KEYS.signUpUrl]: import.meta.env?.VITE_ORBITID_SIGN_UP_URL,
    [ENV_KEYS.afterSignInUrl]: import.meta.env?.VITE_ORBITID_AFTER_SIGN_IN_URL,
    [ENV_KEYS.afterSignUpUrl]: import.meta.env?.VITE_ORBITID_AFTER_SIGN_UP_URL,
    [ENV_KEYS.apiUrl]: import.meta.env?.VITE_ORBITID_API_URL,
  };
}

/** Read through `globalThis` so apps that compile this source do not need Node's types. */
export function readRuntimeEnv(name: string): string | undefined {
  const { process } = globalThis as { process?: { env?: Record<string, string | undefined> } };
  return process?.env?.[name]?.trim() || undefined;
}

export function readPublicEnv(name: (typeof ENV_KEYS)[keyof typeof ENV_KEYS]): string | undefined {
  const runtime = typeof window === "undefined" ? readRuntimeEnv(name) : undefined;
  return runtime || readPublicEnvLiteral()[name]?.trim() || undefined;
}

export function stripTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

/** Frontend API URL encoded in a `pk_test_…` publishable key. `null` for malformed keys. */
export function frontendApiFromPublishableKey(publishableKey: string | undefined): string | null {
  if (!publishableKey || !isPublishableKey(publishableKey)) return null;
  try {
    return stripTrailingSlash(decodePublishableKey(publishableKey).frontendApi);
  } catch {
    return null;
  }
}

export function getPublishableKey(): string | undefined {
  return readPublicEnv(ENV_KEYS.publishableKey);
}

/** Resolve the Backend/Frontend API base URL: explicit env, then the publishable key, then localhost. */
export function resolveApiUrl(opts: { publishableKey?: string; apiUrl?: string } = {}): string {
  const publishableKey = opts.publishableKey ?? getPublishableKey();
  const explicit = opts.apiUrl ?? readPublicEnv(ENV_KEYS.apiUrl);
  if (explicit) return stripTrailingSlash(explicit);
  const derived = frontendApiFromPublishableKey(publishableKey);
  return derived ?? DEFAULT_API_URL;
}

export interface PublicEnv {
  publishableKey: string | undefined;
  signInUrl: string;
  signUpUrl: string;
  afterSignInUrl: string;
  afterSignUpUrl: string;
  apiUrl: string;
}

/** Environment consumed by the client provider (all `VITE_*`). */
export function getPublicEnv(overrides: Partial<PublicEnv> = {}): PublicEnv {
  const publishableKey = overrides.publishableKey ?? getPublishableKey();
  return {
    publishableKey,
    signInUrl: overrides.signInUrl ?? readPublicEnv(ENV_KEYS.signInUrl) ?? DEFAULT_SIGN_IN_URL,
    signUpUrl: overrides.signUpUrl ?? readPublicEnv(ENV_KEYS.signUpUrl) ?? DEFAULT_SIGN_UP_URL,
    afterSignInUrl: overrides.afterSignInUrl ?? readPublicEnv(ENV_KEYS.afterSignInUrl) ?? DEFAULT_AFTER_SIGN_IN_URL,
    afterSignUpUrl: overrides.afterSignUpUrl ?? readPublicEnv(ENV_KEYS.afterSignUpUrl) ?? DEFAULT_AFTER_SIGN_UP_URL,
    apiUrl: resolveApiUrl({ publishableKey, apiUrl: overrides.apiUrl }),
  };
}

/** Build a sign-in/sign-up URL carrying `redirect_url`, the parameter the sign-in page reads. */
export function buildAuthUrl(baseUrl: string, returnBackUrl?: string | null): string {
  if (!returnBackUrl) return baseUrl;
  const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(baseUrl);
  const hashIndex = baseUrl.indexOf("#");
  const hash = hashIndex === -1 ? "" : baseUrl.slice(hashIndex);
  const withoutHash = hashIndex === -1 ? baseUrl : baseUrl.slice(0, hashIndex);
  const url = new URL(withoutHash, "http://placeholder.invalid");
  url.searchParams.set("redirect_url", returnBackUrl);
  const path = `${url.pathname}${url.search}${hash}`;
  return absolute ? `${url.origin}${path}` : path;
}
