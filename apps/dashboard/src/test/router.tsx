import { useEffect, useState, type ReactNode } from "react";
import {
  HeadContent, type RootRouteOptions, createBrowserHistory, createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider,
} from "@tanstack/react-router";
import { vi } from "vitest";
import { parseSearch, stringifySearch } from "../lib/search";
import type { getRouter } from "../router";

/** Mount an isolated page without console loaders, or pass the real router factory for auth and navigation tests. */
export function TestRouter({
  children, initialEntries = ["/"], browser, from, dashboard, detail,
}: {
  children?: ReactNode;
  initialEntries?: string[];
  browser?: boolean;
  detail?: boolean;
  from?: string;
  dashboard?: typeof getRouter;
}) {
  const [router] = useState(() => {
    const history = browser ? createBrowserHistory() : createMemoryHistory({ initialEntries });
    if (from) {
      history.replace(initialEntries[0], { from });
      history.flush();
    }
    if (dashboard) {
      const app = dashboard(history);
      // Testing Library owns the document. Keep the actual matches, providers and guard under its container.
      const options: typeof app.routeTree.options & Pick<RootRouteOptions, "shellComponent"> = app.routeTree.options;
      vi.spyOn(options, "shellComponent").mockImplementation(({ children }) => <><HeadContent />{children}</>);
      app.options.InnerWrap = ({ children: matches }) => <>{matches}{children}</>;
      return app;
    }

    const root = createRootRoute();
    const layout = createRoute({ getParentRoute: () => root, id: "_console" });
    const component = () => detail ? <>{children}</> : null;
    const routeTree = root.addChildren([layout.addChildren([
      createRoute({ getParentRoute: () => layout, path: "/users/$id", component }),
      createRoute({ getParentRoute: () => layout, path: "/organizations/$id", component }),
      createRoute({ getParentRoute: () => layout, path: "$", component: () => null }),
      createRoute({ getParentRoute: () => layout, path: "/", component: () => null }),
    ])]);
    return createRouter({
      history, routeTree, parseSearch, stringifySearch,
      InnerWrap: ({ children: matches }) => <>{matches}{detail ? null : children}</>,
    });
  });

  useEffect(() => () => {
    router.history.flush();
    router.history.destroy();
  }, [router]);
  return <RouterProvider router={router} />;
}
