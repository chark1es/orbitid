import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import ErrorPage from "./components/error";
import { parseSearch, stringifySearch } from "./lib/search";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  const queryClient = new QueryClient({
    // Loaders await a fresh read on each visit. Hydration reuses that read.
    defaultOptions: { queries: { staleTime: 0, refetchOnMount: false } },
  });
  const router = createRouter({
    routeTree,
    caseSensitive: true,
    context: { queryClient },
    defaultStaleReloadMode: "blocking",
    defaultPreloadStaleTime: 0,
    defaultErrorComponent: ErrorPage,
    parseSearch,
    stringifySearch,
    scrollRestoration: true,
  });
  setupRouterSsrQueryIntegration({ router, queryClient });
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
