import type { RequestAuthState } from "./auth-state";
import { getServerEnv, type ResolvedServerEnv } from "./env";
import { resolveRequestAuthState } from "./resolve";

interface RequestContext {
  state: Promise<RequestAuthState>;
  env: ResolvedServerEnv;
}

// Start keeps the same Request in its async context throughout SSR, routes and RPC.
// Never derive this state from internal headers or client-supplied function context.
const requests = new WeakMap<Request, RequestContext>();

/** Where a sign-in returns to. An RPC URL can hold serialized arguments and is no page, so it becomes the app's root. */
export function returnUrl(
  request: Request,
  isServerFn = request.headers.has("x-tsr-serverfn") || new URL(request.url).pathname.includes("/_serverFn/"),
): string {
  return isServerFn ? new URL("/", request.url).href : request.url;
}

export function rememberRequest(request: Request, state: RequestAuthState, env: ResolvedServerEnv): void {
  requests.set(request, { state: Promise.resolve(state), env });
}

export function requestEnv(request: Request): ResolvedServerEnv {
  return requests.get(request)?.env ?? getServerEnv();
}

export function requestContext(request: Request): RequestContext {
  const existing = requests.get(request);
  if (existing) return existing;
  const env = getServerEnv();
  const context = { env, state: resolveRequestAuthState(request.headers, returnUrl(request), env) };
  requests.set(request, context);
  return context;
}
