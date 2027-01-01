import { invitationLinkOrigin, invitationRedirectUrl, type InvitationLinkOptions } from "@orbitid/shared";
import { inBrowser } from "./browser";

export interface RedirectValidationOptions {
  /** Extra origins considered safe (e.g. `settings.application.allowedRedirectOrigins`). */
  allowedOrigins?: string[];
  /** Origin of the current app; defaults to `window.location.origin` when in a browser. */
  origin?: string;
}

function currentOrigin(origin?: string): string | null {
  if (origin) return origin;
  if (inBrowser) return window.location.origin;
  return null;
}

export function isAbsoluteUrl(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(url) || url.startsWith("//");
}

/** C0 control characters and DEL, which browsers drop or truncate in a URL and so change what it means. */
export const UNSAFE_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * True when `url` is same-origin with the current app (or an explicitly allowed origin).
 *
 * Every candidate — relative or absolute — is resolved with `new URL` before it is judged, exactly the way
 * the browser (and `router.push`) will interpret it. Checking the string prefix is not enough: browsers read
 * `\` as `/` and drop tabs, so `/\evil.test/x` and `/<TAB>/evil.test` are protocol-relative URLs that leave
 * the app, while `//evil.test` and `javascript:` are obvious. Anything that resolves off the allowed origins
 * is refused.
 */
export function isSafeRedirectUrl(url: string, options: RedirectValidationOptions = {}): boolean {
  if (!url) return false;
  if (UNSAFE_CHARS.test(url)) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (!isAbsoluteUrl(trimmed) && !trimmed.startsWith("/")) return false;

  const base = currentOrigin(options.origin) ?? "http://localhost";
  let parsed: URL;
  let baseUrl: URL;
  try {
    baseUrl = new URL(base);
    parsed = new URL(trimmed, baseUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  // `https://user:pass@host` is never a redirect target we want to follow.
  if (parsed.username || parsed.password) return false;

  const allowed = new Set<string>([baseUrl.origin]);
  for (const extra of options.allowedOrigins ?? []) {
    try {
      allowed.add(new URL(extra).origin);
    } catch {
      /* ignore malformed configured origins */
    }
  }
  return allowed.has(parsed.origin);
}

/**
 * Returns the redirect target only when it stays on the app's origin (or an allowed origin), otherwise the
 * fallback. The result is always a path on this origin, so `router.push` never leaves the app — even for an
 * input the browser would re-read differently (`/\evil.test`, tab-prefixed paths).
 */
export function getSafeRedirectUrl(url: string | null | undefined, fallback = "/", options: RedirectValidationOptions = {}): string {
  if (!url || !isSafeRedirectUrl(url, options)) return fallback;
  try {
    const parsed = new URL(url.trim(), currentOrigin(options.origin) ?? "http://localhost");
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

export function validateRedirectUrl(url: string | null | undefined, options: RedirectValidationOptions = {}): string | null {
  if (!url || !isSafeRedirectUrl(url, options)) return null;
  return url.trim();
}

export function appendQuery(url: string, params: Record<string, string | undefined | null>): string {
  const [path, hash = ""] = url.split("#", 2) as [string, string?];
  const separator = path.includes("?") ? "&" : "?";
  const query = Object.entries(params)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  const base = query ? `${path}${separator}${query}` : path;
  return hash ? `${base}#${hash}` : base;
}

export const MAX_REDIRECT_LENGTH = 2048;
const MAX_COMPLETE_REDIRECT_LENGTH = 8192;

function sameOriginUrl(value: string | null | undefined, origin: string) {
  return value && isSafeRedirectUrl(value, { origin }) ? new URL(value, origin).href : null;
}

function keepRedirectParams(url: URL, ...keys: string[]) {
  for (const key of [...url.searchParams.keys()]) {
    if (key !== "redirect_url" && !keys.includes(key)) url.searchParams.delete(key);
  }
  url.hash = "";
}

/** Fit the form callback within 2048 characters. The separate completion URL can carry up to 8192. */
export function fitInvitationRedirect(value?: string, complete?: string, api?: InvitationLinkOptions): string | undefined {
  if (complete && complete.length > MAX_COMPLETE_REDIRECT_LENGTH) throw new RangeError("Invitation redirect URL is too long");
  if (!value || value.length <= MAX_REDIRECT_LENGTH) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  const target = url.searchParams.get("redirect_url");
  const targetOrigin = invitationLinkOrigin(target, api);
  const accept = invitationLinkOrigin(value, api) ? url
    : target && targetOrigin ? new URL(target, targetOrigin) : null;
  const destination = sameOriginUrl(target, url.origin);
  const duplicate = target === complete || (destination !== null && destination === sameOriginUrl(complete, url.origin)) ||
    (api?.proxyUrl && complete && invitationRedirectUrl(target, api) === complete);
  // Keep the form's routing parameters and hash when the completion URL already carries the destination.
  if (target && duplicate) {
    url.searchParams.delete("redirect_url");
    if (url.href.length <= MAX_REDIRECT_LENGTH) return url.href;
  } else if (!accept && !url.searchParams.has("__orbit_ticket") && !destination) return value;

  // An identifier or other form parameters can be the only reason the destination doesn't fit.
  url.searchParams.delete("identifier");
  if (url.href.length <= MAX_REDIRECT_LENGTH) return url.href;
  if (accept !== url) keepRedirectParams(url, "__orbit_ticket");
  if (url.href.length <= MAX_REDIRECT_LENGTH) return url.href;
  if (accept !== url && duplicate) return undefined;
  if (accept?.searchParams.get("ticket")) {
    keepRedirectParams(accept, "ticket", "signed_in");
    if (accept !== url) url.searchParams.set("redirect_url", accept.href);
    if (url.href.length <= MAX_REDIRECT_LENGTH) return url.href;
    accept.searchParams.delete("redirect_url");
    if (accept !== url) url.searchParams.set("redirect_url", accept.href);
  } else if (target) {
    // Same-origin destinations can travel as paths, provided they cannot become protocol-relative.
    const path = target.startsWith(url.origin + "/") ? target.slice(url.origin.length) : null;
    if (path && !/^[\/\\]{2}/.test(path) && !UNSAFE_CHARS.test(path)) {
      url.searchParams.set("redirect_url", path);
      if (url.href.length <= MAX_REDIRECT_LENGTH) return url.href;
    }
    if (!duplicate) throw new RangeError("Invitation redirect URL is too long");
    url.searchParams.delete("redirect_url");
  }
  return url.href.length <= MAX_REDIRECT_LENGTH ? url.href : undefined;
}

/** Appends `redirect_url` to a sign-in/sign-up/profile URL. */
export function buildRedirectUrl(baseUrl: string, redirectUrl?: string | null): string {
  return appendQuery(baseUrl, { redirect_url: redirectUrl ?? undefined });
}

export function toAbsoluteUrl(url: string, base?: string): string {
  const origin = currentOrigin(base);
  let baseUrl: URL;
  try {
    baseUrl = new URL(origin ?? "http://localhost");
  } catch {
    return url;
  }
  const root = new URL("/", baseUrl).toString();
  if (isAbsoluteUrl(url)) {
    // An absolute URL is a configured value (a sign-in page on another host), so it is used as given —
    // but only over http(s), and never with credentials embedded in it.
    try {
      const parsed = new URL(url, baseUrl);
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) return root;
      return url;
    } catch {
      return root;
    }
  }
  // Without an origin (SSR) a relative path cannot be resolved; only an unambiguous same-app path passes.
  if (!origin) return url.startsWith("/") && !url.startsWith("//") && !UNSAFE_CHARS.test(url) && !url.includes("\\") ? url : root;
  // Resolve before judging: `/\evil.test` and `/<TAB>/evil.test` are read as protocol-relative by browsers,
  // so a string prefix check cannot see that they leave the app.
  try {
    const resolved = new URL(url, baseUrl);
    if (resolved.origin !== baseUrl.origin) return root;
    return resolved.toString();
  } catch {
    return root;
  }
}
