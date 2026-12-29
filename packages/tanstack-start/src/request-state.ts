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
  const context = { env, state: resolveRequestAuthState(request.headers, request.url, env) };
  requests.set(request, context);
  return context;
}
