import { describe, expect, it, vi } from "vitest";
import { getRouter } from "./router";
import { Route } from "./routes/__root";

describe("playground router", () => {
  it("matches paths case-sensitively, like the pages' active links and guards", () => {
    const router = getRouter();
    expect(router.getMatchedRoutes("/sign-in")[2]).toBeDefined();
    expect(router.getMatchedRoutes("/SIGN-IN")[2]).toBeUndefined();
  });

  it("loads the sign-in document when a signed-out visitor opens a protected page in the browser", async () => {
    vi.stubGlobal("window", { location: { origin: "http://localhost:3300" } });
    vi.stubEnv("SSR", false);
    try {
      const loader = Route.options.loader as (args: unknown) => Promise<void>;
      const load = (pathname: string) => loader({
        context: { queryClient: { query: async () => ({ initialState: { userId: null } }) } },
        location: { pathname, href: pathname },
      }).catch((thrown: unknown) => thrown);
      expect(await load("/inspector")).toMatchObject({
        options: { href: "/sign-in?redirect_url=http%3A%2F%2Flocalhost%3A3300%2Finspector", reloadDocument: true },
      });
      expect(await load("/guest")).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});
