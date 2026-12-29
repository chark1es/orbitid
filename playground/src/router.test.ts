import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshSession } from "./lib/refresh-session";
import { getRouter } from "./router";
import { Route } from "./routes/__root";

vi.mock("./lib/refresh-session", () => ({ refreshSession: vi.fn() }));

it("matches paths case-sensitively, like the pages' active links and guards", () => {
  const router = getRouter();
  expect(router.getMatchedRoutes("/sign-in")[2]).toBeDefined();
  expect(router.getMatchedRoutes("/SIGN-IN")[2]).toBeUndefined();
});

it("keeps repeated search parameters and their order", () => {
  const { parseSearch, stringifySearch } = getRouter().options;
  for (const search of ["?tag=a&tag=b&page=1&empty=", "?scope=user&tab=demo&scope=org", "?__proto__=x&q=a%20b", ""]) {
    expect(stringifySearch(parseSearch(search))).toBe(search);
  }
  expect(stringifySearch({ ...parseSearch("?b=2&a=1&b=3"), a: "4" })).toBe("?b=2&b=3&a=4");
  expect({ ...parseSearch("?query=123&flag=true") }).toEqual({ query: "123", flag: "true" });
});

describe("opening a page in the browser", () => {
  const signIn = {
    options: { href: "/sign-in?redirect_url=http%3A%2F%2Flocalhost%3A3300%2Finspector%3Ftab%3Ddemo", reloadDocument: true },
  };
  const signedOut = { userId: null, status: "signed-out" };
  const expired = { userId: null, status: "handshake" };
  const signedIn = { userId: "user_1", status: "signed-in" };

  beforeEach(() => {
    vi.stubGlobal("window", { location: { origin: "http://localhost:3300" } });
    vi.stubEnv("SSR", false);
    vi.stubEnv("VITE_ORBITID_SIGN_IN_URL", "/sign-in");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.mocked(refreshSession).mockReset();
  });

  /** Runs the root guard. Each read of the session state takes the next answer. */
  function open(pathname: string, ...answers: object[]) {
    const query = vi.fn(async () => ({ initialState: answers.shift() }));
    const guard = Route.options.beforeLoad as (args: unknown) => Promise<void>;
    return guard({ context: { queryClient: { query, cancelQueries: async () => {} } }, location: { pathname, href: `${pathname}?tab=demo` } })
      .catch((thrown: unknown) => thrown);
  }

  it("loads the sign-in document for a signed-out visitor on a protected page only", async () => {
    expect(await open("/inspector", signedOut)).toMatchObject(signIn);
    expect(await open("/guest", signedOut)).toBeUndefined();
    expect(await open("/guest", expired)).toBeUndefined();
    expect(refreshSession).not.toHaveBeenCalled();
  });

  it("stays on the page when an expired token can be renewed", async () => {
    vi.mocked(refreshSession).mockResolvedValue(true);
    expect(await open("/inspector", expired, signedIn)).toBeUndefined();
  });

  it("goes to sign-in when the session behind an expired token has ended", async () => {
    vi.mocked(refreshSession).mockResolvedValue(false);
    expect(await open("/inspector", expired)).toMatchObject(signIn);
    vi.mocked(refreshSession).mockResolvedValue(true);
    expect(await open("/inspector", expired, signedOut)).toMatchObject(signIn);
  });
});
