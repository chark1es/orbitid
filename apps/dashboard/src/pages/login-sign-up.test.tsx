import { TestRouter } from "../test/router";
import { useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
        <button type="button" onClick={() => sdk.routerPush?.(`${signUpUrl ?? "/sign-up"}?transfer=1&identifier=ada%40example.com&redirect_url=%2Fx`)}>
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

function mockServer() {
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
    expect(here).toEqual({ pathname: "/login", search: "", state: { from: "/users" } });
    expect(screen.getByRole("main", { name: "Create your account" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Create your account" }).className).toContain("sr-only");
    expect(document.title).toBe("Create your account · OrbitID");

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByTestId("sdk-sign-in")).toBeTruthy();
    expect(screen.queryByTestId("sdk-sign-up")).toBeNull();
    expect(here.pathname).toBe("/login");
    expect(screen.getByRole("main", { name: "Sign in" })).toBeTruthy();
    expect(document.title).toBe("Sign in · OrbitID");
  });

  it("hands the sign-up form the identifier and external account to adopt, and nothing else", async () => {
    mockServer();
    renderLogin({ browser: true });
    fireEvent.click(await screen.findByRole("button", { name: "Create an account from this Google account" }));

    expect(await screen.findByTestId("sdk-sign-up")).toBeTruthy();
    // What the SDK reads when the form mounts, in the address bar the browser actually shows.
    expect(sdk.signUpSawSearch[0]).toBe("?transfer=1&identifier=ada%40example.com");
    expect(here).toEqual({ pathname: "/login", search: "?transfer=1&identifier=ada%40example.com", state: { from: "/users" } });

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
    expect(window.location.search).toBe("?transfer=1&identifier=ada%40example.com");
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

describe("an invitation link to /sign-up on the instance", () => {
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

    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByRole("button", { name: /Sign out/ })).toBeTruthy();
    expect(window.location.search).toBe("");
  });
});

describe("formLink", () => {
  it("recognizes the links between the forms", () => {
    expect(formLink("/sign-up")).toEqual({ form: "sign-up", search: "" });
    expect(formLink("/sign-in")).toEqual({ form: "sign-in", search: "" });
    expect(formLink("/login")).toEqual({ form: "sign-in", search: "" });
    expect(formLink(`${window.location.origin}/sign-up?identifier=ada`)).toEqual({ form: "sign-up", search: "?identifier=ada" });
  });

  it("leaves every other URL to the router", () => {
    expect(formLink("/")).toBeNull();
    expect(formLink("/users")).toBeNull();
    expect(formLink("https://elsewhere.example/sign-up")).toBeNull();
  });
});
