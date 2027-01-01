// @vitest-environment-options {"url":"https://auth.example.com"}
import hostedInvitations from "../test/hosted-invitations.json";
import { setApiUrl } from "../lib/api";
import { TestRouter } from "../test/router";
import { useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getRouter } from "../router";
import { formLink } from "./_login/account-sign-in";

// The real `AccountSignIn` runs; only the SDK under it is stubbed. Each stub form follows its link to the other the way
// the SDK does: through the client's `routerPush`. The stub sign-up form can also finish, which signs the account in.
const sdk = vi.hoisted(() => ({
  routerPush: null as ((to: string) => void) | null,
  /** `window.location.search` as the sign-up form saw it when it mounted. */
  signUpSawSearch: [] as string[],
  signedIn: false,
  listeners: new Set<() => void>(),
  onSignedUp: () => {},
}));

vi.mock("@orbitid/js", () => ({
  OrbitID: class {
    constructor(_key: string, options: { routerPush: (to: string) => void }) {
      sdk.routerPush = options.routerPush;
    }
    load() {
      return Promise.resolve();
    }
  },
}));
vi.mock("@orbitid/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@orbitid/react")>();
  const { useState, useSyncExternalStore } = await import("react");
  return {
    ...actual,
    OrbitIDProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
    useAuth: () => {
      const isSignedIn = useSyncExternalStore(
        (onChange) => {
          sdk.listeners.add(onChange);
          return () => sdk.listeners.delete(onChange);
        },
        () => sdk.signedIn,
      );
      return { isLoaded: true, isSignedIn };
    },
    SignIn: ({ signUpUrl }: { signUpUrl?: string }) => (
      <div data-testid="sdk-sign-in">
        <button type="button" onClick={() => sdk.routerPush?.(signUpUrl ?? "/sign-up")}>
          Sign up
        </button>
        <button type="button" onClick={() => sdk.routerPush?.(`${signUpUrl ?? "/sign-up"}?transfer=1&identifier=ada%40example.com&__orbit_attempt=sia_1&redirect_url=%2Fx`)}>
          Create an account from this Google account
        </button>
      </div>
    ),
    SignUp: ({ signInUrl }: { signInUrl?: string }) => {
      useState(() => sdk.signUpSawSearch.push(window.location.search));
      return (
        <div data-testid="sdk-sign-up">
          <button type="button" onClick={() => sdk.routerPush?.(signInUrl ?? "/sign-in")}>
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              sdk.onSignedUp();
              sdk.signedIn = true;
              sdk.listeners.forEach((notify) => notify());
            }}
          >
            Create account
          </button>
        </div>
      );
    },
  };
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** A new account with no console access, as the server reports it once the sign-up finishes. */
const NEW_ACCOUNT = {
  id: "user_new",
  first_name: "Ada",
  last_name: null,
  username: null,
  email_address: "ada@example.com",
  image_url: null,
  console_access: false,
};

function mockServer(createdSessionId = "sess_1", failOnce = false) {
  let account: typeof NEW_ACCOUNT | null = null;
  sdk.onSignedUp = () => {
    account = NEW_ACCOUNT;
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.includes("/v1/operator_sessions/current") && init?.method === "DELETE") {
      account = null;
      sdk.signedIn = false;
      return json({ object: "operator_session", deleted: true });
    }
    if (url.includes("/v1/operator_sessions/status")) {
      return json({ object: "operator_status", operator_session: null, user: account, setup_required: false, console_unclaimed: false });
    }
    if (url.endsWith("/v1/client/sign_ups/sua_1")) {
      if (failOnce) {
        failOnce = false;
        return json({}, 503);
      }
      return json({
        response: { id: "sua_1", status: "complete", created_session_id: createdSessionId },
        client: { last_active_session_id: "sess_1", sessions: [{ id: "sess_1", status: "active", user: account }] },
      });
    }
    if (url.endsWith("/health")) return json({ status: "ok", publishable_key: "pk_test_demo" });
    return json({ data: [], total_count: 0 });
  });
}

let here = { pathname: "", search: "", state: null as unknown };
function LocationProbe() {
  const location = useLocation();
  here = { pathname: location.pathname, search: location.searchStr, state: { from: location.state.from } };
  return null;
}

function renderLogin({ browser = false } = {}) {
  return render(
    <TestRouter dashboard={getRouter} initialEntries={["/login"]} browser={browser} from="/users">
      <LocationProbe />
    </TestRouter>,
  );
}

afterEach(() => {
  sdk.signedIn = false;
  sdk.signUpSawSearch = [];
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("creating an account from the sign-in screen", () => {
  beforeAll(async () => {
    await import("./_login/account-sign-in");
  }, 30_000);

  it("swaps to the sign-up form in place and back again", async () => {
    mockServer();
    renderLogin();
    fireEvent.click(await screen.findByRole("button", { name: "Sign up" }));

    expect(await screen.findByTestId("sdk-sign-up")).toBeTruthy();
    expect(screen.queryByTestId("sdk-sign-in")).toBeNull();
    expect(here).toEqual({ pathname: "/login", search: "?form=sign-up", state: { from: "/users" } });
    expect(screen.getByRole("main", { name: "Create your account" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Create your account" }).className).toContain("sr-only");
    expect(document.title).toBe("Create your account · OrbitID");

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByTestId("sdk-sign-in")).toBeTruthy();
    expect(screen.queryByTestId("sdk-sign-up")).toBeNull();
    expect(here.pathname).toBe("/login");
    expect(here.search).toBe("");
    expect(screen.getByRole("main", { name: "Sign in" })).toBeTruthy();
    expect(document.title).toBe("Sign in · OrbitID");
  });

  it("returns an unfinished email verification to the sign-up form on /login", async () => {
    mockServer();
    renderLogin({ browser: true });
    fireEvent.click(await screen.findByRole("button", { name: "Sign up" }));
    await screen.findByTestId("sdk-sign-up");
    const callback = new URL(window.location.href);
    callback.searchParams.set("__orbit_status", "verified");
    callback.searchParams.set("__orbit_attempt", "sua_1");
    cleanup();
    window.history.replaceState(null, "", callback);
    render(<TestRouter dashboard={getRouter} browser />);
    expect(await screen.findByTestId("sdk-sign-up")).toBeTruthy();
    expect(sdk.signUpSawSearch.at(-1)).toBe(callback.search);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByTestId("sdk-sign-in");
    expect(window.location.search).toBe("");
  });

  it("hands the sign-up form the identifier and external account to adopt, and nothing else", async () => {
    mockServer();
    renderLogin({ browser: true });
    fireEvent.click(await screen.findByRole("button", { name: "Create an account from this Google account" }));

    expect(await screen.findByTestId("sdk-sign-up")).toBeTruthy();
    // What the SDK reads when the form mounts, in the address bar the browser actually shows.
    expect(sdk.signUpSawSearch[0]).toBe("?transfer=1&identifier=ada%40example.com&__orbit_attempt=sia_1&form=sign-up");
    expect(here).toEqual({ pathname: "/login", search: "?transfer=1&identifier=ada%40example.com&__orbit_attempt=sia_1&form=sign-up", state: { from: "/users" } });

    // Back on the sign-in form, the carried-over values are gone.
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByTestId("sdk-sign-in")).toBeTruthy();
    expect(window.location.search).toBe("");
  });

  it("drops the carried identifier from the address bar once the account exists", async () => {
    mockServer();
    renderLogin({ browser: true });
    fireEvent.click(await screen.findByRole("button", { name: "Create an account from this Google account" }));
    expect(await screen.findByTestId("sdk-sign-up")).toBeTruthy();
    expect(window.location.search).toBe("?transfer=1&identifier=ada%40example.com&__orbit_attempt=sia_1&form=sign-up");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByRole("button", { name: /Sign out/ })).toBeTruthy();
    expect(window.location.pathname).toBe("/login");
    expect(window.location.search).toBe("");
    expect(here.state).toEqual({ from: "/users" });
  });

  it("starts over on the sign-in form after signing out of an account created here", async () => {
    mockServer();
    renderLogin();
    fireEvent.click(await screen.findByRole("button", { name: "Sign up" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create account" }));

    // No console access: the account screen, with its own way out.
    fireEvent.click(await screen.findByRole("button", { name: /Sign out/ }));

    expect(await screen.findByTestId("sdk-sign-in")).toBeTruthy();
    expect(screen.getByRole("main", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Sign in" })).toBeTruthy();
    expect(document.title).toBe("Sign in · OrbitID");
  });
});

// The account API integration test verifies these URLs against its signed-out redirects.
it.each(["sign-in", "sign-up"] as const)("routes a prefixed issuer's invitation to the hosted %s form", async (page) => {
  mockServer();
  setApiUrl("https://auth.example.com/issuer");
  window.history.replaceState(null, "", hostedInvitations[page]);
  render(<TestRouter dashboard={getRouter} browser />);
  expect(await screen.findByTestId(`sdk-${page}`)).toBeTruthy();
  expect(window.location.href).toBe(hostedInvitations[page]);
});

describe("an invitation link to /sign-up on the instance", () => {
  it.each([
    ["verified", "/welcome?team=one", false],
    ["verified", "/welcome?team=one", true],
    ["complete", `${window.location.origin}/v1/client/organization_invitations/accept?ticket=tkt_1`, false],
  ] as const)("follows the cold %s callback to %s (retry %s)", async (status, destination, retry) => {
    mockServer("sess_1", retry);
    sdk.onSignedUp();
    const search = new URLSearchParams({ __orbit_ticket: "tkt_1", __orbit_status: status, redirect_url: destination });
    if (status === "verified") search.set("__orbit_attempt", "sua_1");
    const navigate = vi.fn(async () => {});
    const dashboard: typeof getRouter = (history) => {
      const router = getRouter(history);
      vi.spyOn(router, "navigate").mockImplementation(navigate);
      return router;
    };
    render(<TestRouter dashboard={dashboard} initialEntries={[`/sign-up?${search}`]} />);
    if (retry) {
      const button = await screen.findByRole("button", { name: "Try again" });
      expect(navigate).not.toHaveBeenCalled();
      fireEvent.click(button);
    }
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ href: destination, replace: true, reloadDocument: true }));
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(sdk.signUpSawSearch).toEqual([]);
  });

  it("cleans up a spent link without following its destination under another session", async () => {
    mockServer("sess_previous");
    sdk.onSignedUp();
    const link = "/sign-up?__orbit_ticket=tkt_1&__orbit_status=verified&__orbit_attempt=sua_1&redirect_url=%2Fold&keep=1";
    render(<TestRouter dashboard={getRouter} initialEntries={[link]}><LocationProbe /></TestRouter>);
    await screen.findByRole("button", { name: /Sign out/ });
    await waitFor(() => expect(here.pathname).toBe("/login"));
    expect(here.search).toBe("?keep=1");
    expect(sdk.signUpSawSearch).toEqual([]);
  });

  it.each([
    ["verified", "/welcome"],
    ["verified", "https://elsewhere.example/welcome"],
    ["verified", "//elsewhere.example/welcome"],
    ["expired", "/welcome"],
    ["", "/welcome"],
  ])("keeps the account screen for status '%s' and destination '%s'", async (status, destination) => {
    mockServer();
    sdk.onSignedUp();
    const search = new URLSearchParams({ __orbit_ticket: "tkt_1", redirect_url: destination });
    if (status) search.set("__orbit_status", status);
    if (status === "expired") search.set("__orbit_attempt", "sua_old");
    render(<TestRouter dashboard={getRouter} initialEntries={[`/sign-up?${search}`]}><LocationProbe /></TestRouter>);
    await screen.findByRole("button", { name: /Sign out/ });
    await waitFor(() => expect(here.pathname).toBe("/login"));
    expect(here.search).not.toContain("__orbit_attempt");
  });

  it.each(["", "&__orbit_status=complete&__orbit_ticket=tkt_1"])("drops a pending redirect under an active account (%s)", async (callback) => {
    mockServer();
    sdk.onSignedUp();
    const link = `/sign-up?__orbit_session=sess_old&redirect_url=%2Fold&keep=1${callback}`;
    render(<TestRouter dashboard={getRouter} initialEntries={[link]}><LocationProbe /></TestRouter>);
    await screen.findByRole("button", { name: /Sign out/ });
    await waitFor(() => expect(here.pathname).toBe("/login"));
    expect(here.search).toBe("?keep=1");
  });

  it("opens the sign-up form with the invitation, and drops it once the account exists", async () => {
    mockServer();
    const link = "/sign-up?__orbit_ticket=tkt_1&identifier=ada%40example.com";
    window.history.replaceState(null, "", link);
    render(
      <TestRouter dashboard={getRouter} browser>
        <LocationProbe />
      </TestRouter>,
    );
    expect(await screen.findByTestId("sdk-sign-up")).toBeTruthy();
    expect(sdk.signUpSawSearch[0]).toBe("?__orbit_ticket=tkt_1&identifier=ada%40example.com");
    expect(document.title).toBe("Create your account · OrbitID");

    // A look at the sign-in form does not lose what admits this sign-up, and a provider login started there, which
    // leaves and returns to this URL, comes back to that form with it.
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByTestId("sdk-sign-in")).toBeTruthy();
    const left = window.location.pathname + window.location.search;
    expect(new URLSearchParams(window.location.search).has("__orbit_ticket")).toBe(false);
    cleanup();
    window.history.replaceState(null, "", `${left}&__orbit_status=transferable&__orbit_attempt=sia_1`);
    render(
      <TestRouter dashboard={getRouter} browser>
        <LocationProbe />
      </TestRouter>,
    );
    expect(await screen.findByTestId("sdk-sign-in")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Back to your invitation" }));
    expect(await screen.findByTestId("sdk-sign-up")).toBeTruthy();
    expect(sdk.signUpSawSearch.at(-1)).toBe("?__orbit_ticket=tkt_1&identifier=ada%40example.com");

    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByRole("button", { name: /Sign out/ })).toBeTruthy();
    expect(window.location.search).toBe("");
  });
});

describe("a provider sign-up on the instance that turned into a sign-in", () => {
  it("keeps the step, the destination and the invitation in the URL of the sign-in form", async () => {
    mockServer();
    window.history.replaceState(null, "", "/sign-up?__orbit_ticket=tkt_1&redirect_url=%2Fx&__orbit_status=needs_new_password&__orbit_attempt=sia_1");
    render(
      <TestRouter dashboard={getRouter} browser>
        <LocationProbe />
      </TestRouter>,
    );
    expect(await screen.findByTestId("sdk-sign-up")).toBeTruthy();
    act(() => sdk.routerPush?.("/sign-in?redirect_url=%2Fx&__orbit_status=needs_new_password&__orbit_attempt=sia_1"));
    expect(await screen.findByTestId("sdk-sign-in")).toBeTruthy();
    const search = new URLSearchParams(window.location.search);
    expect(Object.fromEntries(search)).toEqual({
      redirect_url: "/x",
      __orbit_status: "needs_new_password",
      __orbit_attempt: "sia_1",
      form: "sign-in",
      invitation: "__orbit_ticket=tkt_1&redirect_url=%2Fx",
    });
  });
});

describe("formLink", () => {
  it.each(["sign-in", "sign-up"] as const)("keeps the pending session on the %s form", (form) => {
    const search = "?redirect_url=%2Fx&__orbit_status=complete&__orbit_session=sess_1" + (form === "sign-up" ? "&__orbit_ticket=inv" : "");
    expect(formLink(`/${form}${search}`)).toEqual({ form, search });
  });

  it("keeps the invited sign-up attempt through the callback route", () => {
    const search = "?redirect_url=%2Fx&__orbit_status=missing_requirements&__orbit_attempt=sua_1&__orbit_ticket=inv";
    expect(formLink(`/sign-up${search}`)).toEqual({ form: "sign-up", search });
  });

  it("recognizes the links between the forms", () => {
    expect(formLink("/sign-up")).toEqual({ form: "sign-up", search: "" });
    expect(formLink("/sign-in")).toEqual({ form: "sign-in", search: "" });
    expect(formLink("/login")).toEqual({ form: "sign-in", search: "" });
    // A provider sign-up that left a sign-in to finish hands over the step and the destination.
    expect(formLink("/sign-in?redirect_url=%2Fx&__orbit_status=needs_second_factor&other=1")).toEqual({
      form: "sign-in",
      search: "?redirect_url=%2Fx&__orbit_status=needs_second_factor",
    });
    expect(formLink(`${window.location.origin}/sign-up?identifier=ada`)).toEqual({ form: "sign-up", search: "?identifier=ada" });
  });

  it("leaves every other URL to the router", () => {
    expect(formLink("/")).toBeNull();
    expect(formLink("/users")).toBeNull();
    expect(formLink("https://elsewhere.example/sign-up")).toBeNull();
  });
});
