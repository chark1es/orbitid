import { COOKIES } from "@orbitid/shared";
import { redirect } from "@tanstack/react-router";
import { createMiddleware, type RequestMiddlewareAfterServer } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { denied, satisfiesProtectChecks, type AuthObject, type ProtectParams } from "./auth-state";
import { buildAuthUrl } from "./public-env";
import { getServerEnv, toAbsoluteUrl, type ServerEnvOverrides } from "./env";
import { rememberRequest, returnUrl } from "./request-state";
import { getAuth } from "./server-auth";
import { resolveRequestAuthState } from "./resolve";
import {
  HANDSHAKE_API_TRANSIENT,
  completeHandshake,
  handshakeUnavailableFor,
  hasHandshakeMarker,
  hasHandshakeRetryMarker,
  isNavigationRequest,
  redirectToHandshake,
  redirectResponse,
  resetHandshakeRetries,
  type HandshakeOptions,
} from "./handshake";

export interface ContentSecurityPolicyOptions {
  directives?: Record<string, string[]> | string[];
  reportOnly?: boolean;
  reportUri?: string;
  nonce?: string;
}

export type ContentSecurityPolicy = string | ContentSecurityPolicyOptions;

export interface OrbitIdMiddlewareOptions extends ServerEnvOverrides {
  debug?: boolean;
  contentSecurityPolicy?: ContentSecurityPolicy;
  /**
   * Server-side handshake for hard navigations. Enabled by default; set `{ enabled: false }` to keep
   * forwarding `handshake` state and let the browser SDK refresh the token instead.
   */
  handshake?: HandshakeOptions;
}

export interface MiddlewareAuthObject extends Omit<AuthObject, "protect" | "redirectToSignIn" | "redirectToSignUp"> {
  protect: (params?: ProtectParams) => Promise<MiddlewareAuthObject>;
  redirectToSignIn: (opts?: { returnBackUrl?: string }) => Response;
  redirectToSignUp: (opts?: { returnBackUrl?: string }) => Response;
}

export type MiddlewareHandler = (
  auth: MiddlewareAuthObject,
  request: Request,
) => Response | void | Promise<Response | void>;

export type MiddlewareResult = RequestMiddlewareAfterServer<{}, undefined, { auth: AuthObject }>;

/** Internal control-flow signal so handlers can throw a ready-made middleware response. */
class MiddlewareResponseError extends Error {
  constructor(readonly response: Response) {
    super("OrbitID middleware response");
    this.name = "MiddlewareResponseError";
  }
}

function normalizeArgs(
  handlerOrOptions?: MiddlewareHandler | OrbitIdMiddlewareOptions,
  maybeOptions?: OrbitIdMiddlewareOptions,
): { handler?: MiddlewareHandler; options: OrbitIdMiddlewareOptions } {
  if (typeof handlerOrOptions === "function") {
    return { handler: handlerOrOptions, options: maybeOptions ?? {} };
  }
  return { handler: undefined, options: handlerOrOptions ?? maybeOptions ?? {} };
}

function unauthorizedResponse(
  req: Request,
  params: ProtectParams,
  isServerFn: boolean,
  redirectTo: (url: string) => Response,
): Response {
  if (params.unauthorizedUrl) {
    return redirectTo(toAbsoluteUrl(params.unauthorizedUrl, req.url));
  }
  if (params.unauthorized === "redirect") {
    return redirectTo(toAbsoluteUrl(params.redirectUrl ?? "/", req.url));
  }
  if (params.unauthorized === "throw") {
    throw new Error("Not authorized");
  }
  // Start hands a thrown not-found to the RPC's caller. A document request is outside the router's boundary here.
  if (isServerFn) throw denied();
  return new Response("Not Found", { status: 404, statusText: "Not Found" });
}

function serializeCsp(csp: ContentSecurityPolicyOptions): string {
  const parts: string[] = [];
  if (Array.isArray(csp.directives)) {
    parts.push(...csp.directives);
  } else if (csp.directives) {
    for (const [directive, values] of Object.entries(csp.directives)) {
      parts.push(`${directive} ${values.join(" ")}`.trim());
    }
  }
  // A nonce is generated per request; it has to replace or add the `'nonce-…'` token of `script-src`.
  // Substituting in place only worked when the directive already listed a placeholder, so a policy configured
  // without one silently shipped no nonce and the page's inline bootstrap was blocked.
  if (csp.nonce) {
    // A nonce is base64-ish by definition; anything else (quotes, spaces, `;`) would let a configured value
    // inject or corrupt the header, so an unusable one is dropped rather than serialized verbatim.
    const safeNonce = /^[A-Za-z0-9+/_-]+=*$/.test(csp.nonce) ? csp.nonce : null;
    if (safeNonce) {
      const nonceToken = `'nonce-${safeNonce}'`;
      const target = "script-src";
      let scriptSrcSeen = false;
      let scriptSrcNonced = false;
      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i]!;
        // Every directive that already carries a placeholder gets the fresh nonce, so a policy written for
        // the old nonce never ships a stale one. Only `script-src` is where a missing one is added: it is the
        // one directive the policy server owns for the page's own bootstrap. Synthesising `script-src-elem`,
        // `style-src` or `style-src-elem` would silently narrow or broaden what the operator allow-listed.
        const [name] = part.trim().split(/\s+/, 1);
        const isTarget = name === target;
        if (isTarget) scriptSrcSeen = true;
        if (!/'nonce-[^']*'/.test(part)) continue;
        if (isTarget) scriptSrcNonced = true;
        parts[i] = part.replace(/\s*'nonce-[^']*'/g, ` ${nonceToken}`).replace(/\s+/g, " ").trim();
      }
      if (scriptSrcSeen && !scriptSrcNonced) {
        // A configured `script-src` without a placeholder still needs this request's nonce appended.
        for (let i = 0; i < parts.length; i += 1) {
          if (parts[i]!.trim().split(/\s+/, 1)[0] === target) {
            parts[i] = `${parts[i]} ${nonceToken}`.trim();
            scriptSrcNonced = true;
            break;
          }
        }
      }
      if (!scriptSrcSeen && parts.some((part) => part.trim().split(/\s+/, 1)[0] === "default-src")) {
        parts.push(`script-src 'self' ${nonceToken}`);
      }
    }
  }
  if (csp.reportUri) parts.push(`report-uri ${csp.reportUri}`);
  return parts.join("; ");
}

function responseHeaders(csp?: ContentSecurityPolicy) {
  // Use Start's response helpers so immutable redirects, streamed SSR and RPC errors are covered too.
  setResponseHeader("cache-control", "no-store");
  if (csp) {
    const value = typeof csp === "string" ? csp : serializeCsp(csp);
    const reportOnly = typeof csp === "object" && csp.reportOnly;
    setResponseHeader(reportOnly ? "content-security-policy-report-only" : "content-security-policy", value);
  }
}

export function orbitIdMiddleware(options?: OrbitIdMiddlewareOptions): MiddlewareResult;
export function orbitIdMiddleware(handler: MiddlewareHandler, options?: OrbitIdMiddlewareOptions): MiddlewareResult;
export function orbitIdMiddleware(
  handlerOrOptions?: MiddlewareHandler | OrbitIdMiddlewareOptions,
  maybeOptions?: OrbitIdMiddlewareOptions,
): MiddlewareResult {
  const { handler, options } = normalizeArgs(handlerOrOptions, maybeOptions);
  return createMiddleware().server<{ auth: AuthObject }>(async ({ request, pathname, handlerType, next }) => {
    const env = getServerEnv(options);
    const handshake = options.handshake ?? {};
    const cookieAuth = !request.headers.has("authorization");
    const canHandshake = handlerType === "router" && cookieAuth && handshake.enabled !== false;
    const navigation = canHandshake && isNavigationRequest(request);
    try {
      if (navigation) {
        const reset = resetHandshakeRetries(request, handshake);
        if (reset) return reset;
        const completed = await completeHandshake(request, env, handshake);
        if (completed) return completed.response;
      } else if (canHandshake && request.method === "GET" && hasHandshakeMarker(request)
        && new URL(request.url).searchParams.get(COOKIES.handshake) === HANDSHAKE_API_TRANSIENT) {
        // Preserve the JSON outage response without accepting tokens or issuing redirects on fetches.
        return handshakeUnavailableFor(request, request.url);
      }

      const defaultReturnUrl = returnUrl(request, handlerType === "serverFn");
      let state = await resolveRequestAuthState(request.headers, defaultReturnUrl, env);
      if (options.debug) {
        console.debug(`[orbitid] ${request.method} ${pathname} → ${state.status}`, state.reason ?? "");
      }
      if (canHandshake && state.status === "handshake") {
        if (navigation) {
          if (!hasHandshakeMarker(request) || hasHandshakeRetryMarker(request)) {
            return redirectToHandshake(request, env, handshake);
          }
          state = { ...state, status: "signed-out", token: null };
        } else if (hasHandshakeRetryMarker(request)) {
          return handshakeUnavailableFor(request, request.url);
        }
      }

      rememberRequest(request, state, env);
      const auth = await getAuth(request);
      if (handler) {
        // A browser's RPC call only navigates on a Router redirect. It would follow a plain one and fail on the HTML.
        const redirectTo = (url: string): Response =>
          handlerType === "serverFn" ? redirect({ href: url }) : redirectResponse(url);
        const location = (target: string, back = defaultReturnUrl) =>
          redirectTo(buildAuthUrl(toAbsoluteUrl(target, request.url), back));
        const middlewareAuth: MiddlewareAuthObject = {
          ...auth,
          getToken: async (opts) => opts?.template ? null : state.token,
          redirectToSignIn: (opts) => location(env.signInUrl, opts?.returnBackUrl),
          redirectToSignUp: (opts) => location(env.signUpUrl, opts?.returnBackUrl),
          async protect(params = {}) {
            if (auth.isAuthenticated && satisfiesProtectChecks(middlewareAuth, params)) return middlewareAuth;
            if (!auth.isAuthenticated) {
              if (params.unauthenticated === "throw") {
                throw new Error(`Not authenticated: ${state.reason ?? "no-session"}`);
              }
              throw new MiddlewareResponseError(params.redirectUrl !== undefined
                ? redirectTo(toAbsoluteUrl(params.redirectUrl, request.url))
                : middlewareAuth.redirectToSignIn(params));
            }
            throw new MiddlewareResponseError(unauthorizedResponse(request, params, handlerType === "serverFn", redirectTo));
          },
        };
        const result = await handler(middlewareAuth, request);
        if (result) return result;
      }
      return await next({ context: { auth } });
    } catch (error) {
      if (error instanceof MiddlewareResponseError) return error.response;
      throw error;
    } finally {
      responseHeaders(options.contentSecurityPolicy);
    }
  });
}
