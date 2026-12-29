import { createRouter, useHydrated, type RouterHistory } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { QueryClient } from "@tanstack/react-query";
import { AuthProvider, CheckingSession, createSession, useAuth } from "./lib/auth";
import { PageSkeleton } from "./components/shared/page-skeleton";
import { ApiError } from "./lib/api";
import { parseSearch, stringifySearch } from "./lib/search";
import { routeTree } from "./routeTree.gen";

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }

  interface HistoryState {
    from?: string;
  }
}

function RoutePending() {
  const { checking, authenticated } = useAuth();
  // A completed inline check can already be in memory while the browser hydrates the blank shell.
  if (!useHydrated() || checking) return <CheckingSession />;
  if (authenticated) return <PageSkeleton rows={2} label="Loading page" />;
  return (
    <div className="min-h-svh bg-background">
      <div className="mx-auto w-full max-w-[1280px] px-6 py-10">
        <PageSkeleton rows={2} label="Loading dashboard" />
      </div>
    </div>
  );
}

function RouteError() {
  return (
    <div role="alert" className="flex flex-col items-center gap-2 py-24 text-center">
      <p className="text-sm font-medium">This page could not be loaded.</p>
      <button className="text-sm underline" onClick={() => window.location.reload()}>Reload</button>
    </div>
  );
}

export function getRouter(history?: RouterHistory) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failureCount, error) => !(error instanceof ApiError && error.status < 500) && failureCount < 2,
        refetchOnWindowFocus: false,
        staleTime: 15_000,
      },
    },
  });
  const session = createSession(queryClient);
  const router = createRouter({
    routeTree,
    history,
    context: { queryClient, session },
    parseSearch,
    stringifySearch,
    caseSensitive: false,
    trailingSlash: "preserve",
    defaultPreloadStaleTime: 0,
    defaultPendingMinMs: 0,
    defaultPendingComponent: RoutePending,
    defaultErrorComponent: RouteError,
    Wrap: ({ children }) => <AuthProvider session={session}>{children}</AuthProvider>,
  });
  setupRouterSsrQueryIntegration({ router, queryClient });

  // Warm only the matched code while status is pending. Loaders run behind the console guard.
  if (!router.isServer) {
    const [routes] = router.getMatchedRoutes(router.history.location.pathname);
    for (const route of routes) void router.loadRouteChunk(route)?.catch(() => undefined);
  }
  return router;
}
