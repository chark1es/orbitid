import { StrictMode, useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import AccountSignIn, { FreshSession, routerPath } from "./account-sign-in";

interface FakeAuth {
  isLoaded: boolean;
  isSignedIn: boolean;
  sessionId: string | null;
  signOut: (options?: { sessionId?: string }) => Promise<void>;
}

// Whatever the browser's sessions look like: each test sets them.
let auth: FakeAuth;
let rerender: () => void = () => {};
let authOptions: unknown;
vi.mock("@orbitid/react", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAuth: (options: unknown) => {
    authOptions = options;
    return auth;
  },
  // The SDK's own tests cover these; here they only show where the form is.
  OrbitIDProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  SignIn: () => <p>Sign-in form</p>,
}));
vi.mock("@orbitid/js", () => ({
  OrbitID: class {
    load() {
      return Promise.resolve();
    }
  },
}));

/** A browser with these sessions, active first; `signOut` ends the active one and the next takes over. */
function browserWith(sessions: string[], options: { stuck?: boolean } = {}) {
  const remaining = [...sessions];
  const signOut = vi.fn(async ({ sessionId }: { sessionId?: string } = {}) => {
    if (!options.stuck) remaining.splice(remaining.indexOf(sessionId!), 1);
    update();
  });
  const update = () => {
    auth = { isLoaded: true, isSignedIn: remaining.length > 0, sessionId: remaining[0] ?? null, signOut };
    rerender();
  };
  update();
  return signOut;
}

function Harness() {
  const [, setTick] = useState(0);
  rerender = () => setTick((tick) => tick + 1);
  return (
    <FreshSession>
      <p>Sign-in form</p>
    </FreshSession>
  );
}

describe("FreshSession", () => {
  it("shows the form at once when nobody is signed in", async () => {
    const signOut = browserWith([]);
    render(<Harness />);
    expect(await screen.findByText("Sign-in form")).toBeTruthy();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("asks before ending a session, so a link alone never signs anyone out", async () => {
    const signOut = browserWith(["sess_a"]);
    render(<Harness />);
    expect(await screen.findByRole("button", { name: "Sign in again" })).toBeTruthy();
    expect(screen.queryByText("Sign-in form")).toBeNull();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("ends every active session on request, so the form cannot skip back with an old one", async () => {
    const signOut = browserWith(["sess_a", "sess_b"]);
    render(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in again" }));
    expect(await screen.findByText("Sign-in form")).toBeTruthy();
    expect(signOut.mock.calls.map(([options]) => options?.sessionId)).toEqual(["sess_a", "sess_b"]);
  });

  it("counts a session paused at MFA enrolment as signed in", async () => {
    browserWith(["sess_pending"]);
    render(<Harness />);
    await screen.findByRole("button", { name: "Sign in again" });
    expect(authOptions).toEqual({ treatPendingAsSignedOut: false });
  });

  it("never signs out the session the form itself creates", async () => {
    const signOut = browserWith([]);
    render(<Harness />);
    await screen.findByText("Sign-in form");
    act(() => {
      auth = { ...auth, isSignedIn: true, sessionId: "sess_new" };
      rerender();
    });
    expect(signOut).not.toHaveBeenCalled();
    expect(screen.getByText("Sign-in form")).toBeTruthy();
  });

  it("says so instead of showing the form when a session will not end", async () => {
    browserWith(["sess_a"], { stuck: true });
    render(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in again" }));
    expect(await screen.findByText("Could not start a fresh sign-in")).toBeTruthy();
    expect(screen.queryByText("Sign-in form")).toBeNull();
  });

  it("behaves the same under StrictMode's double effects", async () => {
    const signOut = browserWith(["sess_a"]);
    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sign in again" }));
    expect(await screen.findByText("Sign-in form")).toBeTruthy();
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});

describe("AccountSignIn", () => {
  const AUTHORIZE = "https://orbit.example/oauth/authorize?client_id=oa";
  function renderForm(fresh: boolean) {
    function Form() {
      const [, setTick] = useState(0);
      rerender = () => setTick((tick) => tick + 1);
      return <AccountSignIn publishableKey="pk_test_demo" redirectUrl={AUTHORIZE} fresh={fresh} />;
    }
    return render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>,
    );
  }

  it("lets a sign-in paused at MFA enrolment finish when the server did not ask for a fresh one", async () => {
    // A social sign-in comes back with its session paused at enrolment; the form resumes it.
    const signOut = browserWith(["sess_paused"]);
    renderForm(false);
    expect(await screen.findByText("Sign-in form")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("asks to end the session first when the server asked for a fresh sign-in", async () => {
    const signOut = browserWith(["sess_old"]);
    renderForm(true);
    expect(await screen.findByRole("button", { name: "Sign in again" })).toBeTruthy();
    expect(screen.queryByText("Sign-in form")).toBeNull();
    expect(signOut).not.toHaveBeenCalled();
  });
});

describe("routerPath", () => {
  const base = "https://orbit.example/sign-in?redirect_url=x";

  it("routes dashboard pages through the router", () => {
    expect(routerPath("/login", base)).toBe("/login");
    expect(routerPath("https://orbit.example/users?q=a#top", base)).toBe("/users?q=a#top");
    expect(routerPath("/oauth-consent?client_id=oa", base)).toBe("/oauth-consent?client_id=oa");
  });

  it("leaves everything else to a full page load", () => {
    expect(routerPath("https://orbit.example/oauth/authorize?client_id=oa", base)).toBeNull();
    expect(routerPath("/oauth/device", base)).toBeNull();
    expect(routerPath("/v1/client", base)).toBeNull();
    // A client's callback served on the instance's own origin, behind a proxy.
    expect(routerPath("/auth/callback?code=c", base)).toBeNull();
    expect(routerPath("http://127.0.0.1:47812/auth/callback?code=c", base)).toBeNull();
  });
});
