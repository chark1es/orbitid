import { createRouteMatcher, orbitIdMiddleware } from "@orbitid/tanstack-start/server";
import { createCsrfMiddleware, createIsomorphicFn, createMiddleware, createStart } from "@tanstack/react-start";
import { protectedPaths } from "./lib/protected-paths";

const requestMiddleware = createIsomorphicFn().server(() => {
  // This site exposes Backend API operations without a login, including direct RPC calls.
  const localOnly = createMiddleware().server(({ request, next }) => {
    const host = request.headers.get("host")?.replace(/:\d+$/, "").toLowerCase();
    if (
      process.env.ORBITID_PLAYGROUND_ALLOW_REMOTE === "true" ||
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      host?.endsWith(".localhost")
    ) {
      return next();
    }
    return new Response(
      "The OrbitID playground is a local test site and only answers on localhost. Set ORBITID_PLAYGROUND_ALLOW_REMOTE=true to override.",
      { status: 403, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } },
    );
  });

  const isProtected = createRouteMatcher(protectedPaths);
  return [
    localOnly,
    createCsrfMiddleware({ filter: ({ handlerType }) => handlerType === "serverFn" }),
    orbitIdMiddleware(async (auth, request) => {
      if (isProtected(request)) await auth.protect();
    }),
  ] as const;
});

export const startInstance = createStart(() => ({ requestMiddleware: requestMiddleware() }));
