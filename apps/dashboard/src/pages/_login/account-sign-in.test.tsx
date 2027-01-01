import { TestRouter } from "../../test/router";
import { StrictMode, useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import AccountSignIn, { FreshSession } from "./account-sign-in";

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
      <TestRouter>
        <Form />
      </TestRouter>,
    );
  }

  it("takes a provider login that started on a fresh form as the fresh one when it returns", async () => {
    window.history.replaceState(null, "", "/sign-in?redirect_url=%2Fx&fresh=1");
    const signOut = browserWith(["sess_old"]);
    const view = renderForm(true);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in again" }));
    expect(await screen.findByText("Sign-in form")).toBeTruthy();
    expect(signOut).toHaveBeenCalledTimes(1);
    // Where the provider returns: this page's URL, which no longer asks to end sessions.
    expect(window.location.search).toBe("?redirect_url=%2Fx");
    view.unmount();

    const signOutNew = browserWith(["sess_new_pending"]);
    renderForm(new URLSearchParams(window.location.search).has("fresh"));
    expect(await screen.findByText("Sign-in form")).toBeTruthy();
    expect(signOutNew).not.toHaveBeenCalled();
    window.history.replaceState(null, "", "/");
  });

  it("lets a sign-in paused at MFA enrolment finish when the server did not ask for a fresh one", async () => {
    // A social sign-in comes back with its session paused at enrolment; the form resumes it.
    const signOut = browserWith(["sess_paused"]);
    renderForm(false);
    expect(await screen.findByText("Sign-in form")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in again" })).toBeNull();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("mounts the form only once the SDK has loaded, so it starts at the step the sign-in is on", async () => {
    // A social sign-in that comes back still owing a second factor: the form picks that step when it mounts.
    browserWith([]);
    auth = { ...auth, isLoaded: false };
    renderForm(false);
    expect(screen.getByRole("status", { name: "Loading sign-in" })).toBeTruthy();
    expect(screen.queryByText("Sign-in form")).toBeNull();
    act(() => {
      auth = { ...auth, isLoaded: true };
      rerender();
    });
    expect(await screen.findByText("Sign-in form")).toBeTruthy();
  });

  it("asks to end the session first when the server asked for a fresh sign-in", async () => {
    const signOut = browserWith(["sess_old"]);
    renderForm(true);
    expect(await screen.findByRole("button", { name: "Sign in again" })).toBeTruthy();
    expect(screen.queryByText("Sign-in form")).toBeNull();
    expect(signOut).not.toHaveBeenCalled();
  });
});
