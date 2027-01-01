import { decodePublishableKey } from "./keys";

const ACCEPT = "/v1/client/organization_invitations/accept";
const UNSAFE = /[\u0000-\u001f\u007f\\]/;

export interface InvitationLinkOptions {
  frontendApi?: string;
  domain?: string;
  publishableKey?: string;
  proxyUrl?: string;
  /** The app's origin for root-relative links and proxies. */
  origin?: string;
}

/** Resolve the same proxy base for API requests and browser navigation. */
export function resolveProxyUrl(proxy: string, origin = typeof window === "undefined" ? undefined : window.location.origin): string {
  if (UNSAFE.test(proxy) || /[?#]/.test(proxy) || proxy.startsWith("//")) throw new Error("Invalid proxy URL");
  if (proxy.startsWith("/") && !origin) return proxy;
  const absolute = proxy.includes("://") || proxy.startsWith("/") ? proxy : `https://${proxy}`;
  const url = new URL(absolute, origin);
  if (url.username || url.password || !/^https?:$/.test(url.protocol)) throw new Error("Invalid proxy URL");
  return url.href.replace(/\/+$/, "");
}

/** The API named by the SDK configuration, independently of the request proxy. */
export function resolveFrontendApi({ domain, frontendApi, publishableKey }: InvitationLinkOptions): string | undefined {
  if (domain) return resolveProxyUrl(domain);
  try {
    const url = frontendApi || (publishableKey && decodePublishableKey(publishableKey).frontendApi);
    return url?.replace(/\/+$/, "");
  } catch {
    // A proxy can be configured without a decodable key.
    return;
  }
}

function parseLink(value: string | null, api?: string | InvitationLinkOptions): URL | undefined {
  if (!value || UNSAFE.test(value) || value.startsWith("//")) return;
  if (value.startsWith("/")) {
    const configured = typeof api === "object" ? api.origin : undefined;
    const origin = configured ?? (typeof window === "undefined" ? undefined : window.location.origin);
    if (!origin) return;
    value = origin + value;
  }
  // Compare the literal path too, before URL parsing can remove dot segments.
  const match = /^https?:\/\/[^/?#@]+(\/[^?#]*)/i.exec(value);
  if (!match) return;
  try {
    const url = new URL(value);
    if (url.pathname === match[1]) return url;
  } catch {
    return;
  }
}

/** Identifies an invitation on any server. Only invitationRedirectUrl authorizes navigating to it. */
export function invitationLinkOrigin(value: string | null, api?: string | InvitationLinkOptions): string | undefined {
  const url = parseLink(value, api);
  if (url && (url.pathname === ACCEPT || (api && resolveInvitation(url, api)))) return url.origin;
}

/** Accept checks its own redirect_url. Send the browser through the same base that received the client cookie. */
export function invitationRedirectUrl(value: string | null, api: string | InvitationLinkOptions): string | undefined {
  const url = parseLink(value, api);
  return url && resolveInvitation(url, api);
}

function resolveInvitation(url: URL, api: string | InvitationLinkOptions): string | undefined {
  const options = typeof api === "string" ? { frontendApi: api } : api;
  try {
    const proxy = options.proxyUrl && resolveProxyUrl(options.proxyUrl, options.origin);
    if (proxy?.startsWith("/")) return;
    if (proxy && url.origin + url.pathname === proxy + ACCEPT) return proxy + ACCEPT + url.search;
    const canonical = resolveFrontendApi(options);
    if (!canonical || !/^https?:\/\//i.test(canonical) || UNSAFE.test(canonical)) return;
    const server = resolveProxyUrl(canonical);
    if (url.origin + url.pathname !== server + ACCEPT) return;
    return (proxy || server) + ACCEPT + url.search;
  } catch {
    return;
  }
}
