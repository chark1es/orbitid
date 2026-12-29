import { createCsrfMiddleware, createIsomorphicFn, createStart } from "@tanstack/react-start";
import { createRouteMatcher, orbitIdMiddleware } from "@orbitid/tanstack-start/server";

const requestMiddleware = createIsomorphicFn().server(() => {
  const guarded = createRouteMatcher("/private(.*)");
  return [
    createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === "serverFn" }),
    orbitIdMiddleware(async (auth, request) => {
      if (guarded(request)) await auth.protect();
    }),
  ];
});

export const startInstance = createStart(() => ({ requestMiddleware: requestMiddleware() }));
