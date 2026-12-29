import type { RequestAuthState } from "./auth-state";
import { getServerEnv, type ResolvedServerEnv } from "./env";
import { resolveRequestAuthState } from "./resolve";

interface VerifiedRequest {
  state: RequestAuthState;
  env: ResolvedServerEnv;
}

// Start keeps the same Request in its async context throughout SSR, routes and RPC.
// Never derive this state from request headers or a client-provided sendContext.
const requests = new WeakMap<Request, Promise<VerifiedRequest>>();

export function rememberRequest(request: Request, verified: VerifiedRequest): void {
  requests.set(request, Promise.resolve(verified));
}

export function requestState(request: Request): Promise<VerifiedRequest> {
  const existing = requests.get(request);
  if (existing) return existing;
  const env = getServerEnv();
  const pending = resolveRequestAuthState(request.headers, request.url, env).then((state) => ({ state, env }));
  requests.set(request, pending);
  return pending;
}
