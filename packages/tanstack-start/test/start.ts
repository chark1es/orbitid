import { createServerEntry, getResponseHeaders } from "@tanstack/react-start/server";
import type { RequestServerNextFn } from "@tanstack/react-start";
import {
  orbitIdMiddleware,
  type MiddlewareHandler,
  type MiddlewareResult,
  type OrbitIdMiddlewareOptions,
} from "../src/middleware";
import { initialAuthState, type AuthObject, type InitialAuthState } from "../src/server-auth";

// Use Start's own async request context, including for tests that overlap across awaits.
export async function inRequest<T>(request: Request, action: () => Promise<T>): Promise<T> {
  let result: Promise<T> | undefined;
  const entry = createServerEntry({
    async fetch() {
      result = action();
      await result.catch(() => undefined);
      return new Response();
    },
  });
  await entry.fetch(request);
  if (!result) throw new Error("Start did not run the request");
  return result;
}

interface Forwarded extends InitialAuthState {
  token: string | null;
  auth: AuthObject;
}

const snapshots = new WeakMap<Response, Forwarded>();

export function forwarded(response: Response): Forwarded {
  const snapshot = snapshots.get(response);
  if (!snapshot) throw new Error("Middleware did not call next with an auth context");
  return snapshot;
}

export function runMiddleware(middleware: MiddlewareResult, request: Request, handlerType: "router" | "serverFn" = "router") {
  return inRequest(request, async () => {
    const pathname = new URL(request.url).pathname;
    // Stand in for the downstream router, consuming only the context this middleware supplies.
    const next = (async ({ context }: { context: { auth: AuthObject } }) => {
      const response = new Response();
      const auth = context.auth;
      snapshots.set(response, { ...await initialAuthState(), token: await auth.getToken(), auth });
      return { request, pathname, context, response };
    }) as RequestServerNextFn<{}, undefined>;
    const result = await middleware.options.server!({ request, handlerType, pathname, next, context: undefined });
    const response = result instanceof Response ? result : result.response;
    getResponseHeaders().forEach((value, name) => response.headers.set(name, value));
    return response;
  });
}

export function testMiddleware(options?: OrbitIdMiddlewareOptions): (request: Request) => Promise<Response>;
export function testMiddleware(handler: MiddlewareHandler, options?: OrbitIdMiddlewareOptions): (request: Request) => Promise<Response>;
export function testMiddleware(handler?: MiddlewareHandler | OrbitIdMiddlewareOptions, options?: OrbitIdMiddlewareOptions) {
  const middleware = typeof handler === "function" ? orbitIdMiddleware(handler, options) : orbitIdMiddleware(handler);
  return (request: Request) => runMiddleware(middleware, request);
}
