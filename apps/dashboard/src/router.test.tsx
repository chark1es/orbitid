import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLocation } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getRouter } from "./router";
import { Route as InvitationsRoute } from "./routes/_console.invitations";
import { TestRouter } from "./test/router";
import { instanceBody, mockApi } from "./pages/_config/__tests__/harness";

vi.mock("./pages/_login/account-sign-in", () => ({
  prepareAccountSignIn: () => {},
  default: () => <p>Account sign-in</p>,
}));

function Location() {
  const location = useLocation();
  return <output data-testid="location" data-from={location.state.from}>{location.href}</output>;
}

function renderAt(entry: string) {
  return render(<TestRouter dashboard={getRouter} initialEntries={[entry]}><Location /></TestRouter>);
}

afterEach(() => {
  window.__ORBITID_BOOT__ = undefined;
});

describe("console routing", () => {
  it("holds every protected request behind the inline check and preserves the signed-out return URL", async () => {
    const calls = mockApi();
    let answer!: (value: unknown) => void;
    window.__ORBITID_BOOT__ = { status: new Promise((resolve) => { answer = resolve; }) };
    const entry = "/users?query=true&page=2&extra=1&extra=2";
    renderAt(entry);
    await screen.findByRole("status", { name: "Checking your session" });
    expect(calls).toEqual([]);
    await act(async () => answer({ operator_session: null, user: null, setup_required: false }));
    await screen.findByText("Account sign-in");
    const location = screen.getByTestId("location");
    expect(location.textContent).toBe("/login");
    expect(location.dataset.from).toBe(entry);
    expect(calls.filter((call) => call.url.includes("/v1/"))).toEqual([]);
  });

  it("leaves interleaved SDK and OAuth search parameters untouched on the public route", async () => {
    mockApi({ sessionActive: false });
    const entry = "/login?scope=a&unknown=some%20text&scope=b&query=true&user=null";
    renderAt(entry);
    await screen.findByText("Account sign-in");
    expect(screen.getByTestId("location").textContent).toBe(entry);
  });

  it("shares a single request for the loader and table on mixed-case deep links", async () => {
    const calls = mockApi();
    renderAt("/UsErS/?query=123&page=2&is_anonymous=false");
    await screen.findByLabelText("Search");
    expect(calls.filter((call) => call.url.endsWith("/operator_sessions/status"))).toHaveLength(1);
    const users = calls.filter((call) => call.url.includes("/v1/users?"));
    expect(users).toHaveLength(1);
    expect(users[0].url).toContain("limit=20&offset=20&order_by=-created_at&query=123&paginated=true&is_anonymous=false");
    expect(document.title).toBe("Users · OrbitID");
    expect(screen.getByRole("link", { name: "Users" }).getAttribute("aria-current")).toBe("page");
  });

  it.each(["/users", "/organizations"])("keeps %s free of a trailing slash when a table control edits the query", async (path) => {
    mockApi({ instance: instanceBody((settings) => { settings.organizations.enabled = true; }) });
    renderAt(`${path}?extra=1`);
    fireEvent.change((await screen.findAllByLabelText(/^Search( organizations)?$/))[0]!, { target: { value: "ada" } });
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(`${path}?extra=1&query=ada`));
  });

  it("reads a page's data when it opens, not while the pointer is over its sidebar link", async () => {
    const calls = mockApi();
    renderAt("/");
    const link = await screen.findByRole("link", { name: "Sessions" });
    const lists = () => calls.filter((call) => call.url.includes("/v1/sessions?"));
    fireEvent.pointerEnter(link);
    fireEvent.focus(link);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(lists()).toEqual([]);
    fireEvent.click(link);
    await waitFor(() => expect(lists()).toHaveLength(1));
  });

  it("drops a typed search that is still pending when another page is opened", async () => {
    const calls = mockApi();
    const options: { loader?: unknown } = InvitationsRoute.options;
    const loader = options.loader;
    let arrive!: () => void;
    options.loader = () => new Promise<void>((resolve) => { arrive = resolve; });
    try {
      renderAt("/users?limit=50");
      const search = await screen.findByLabelText("Search");
      fireEvent.change(search, { target: { value: "adams" } });
      fireEvent.click(screen.getByRole("link", { name: "Invitations" }));
      await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/invitations"));
      // Longer than the search field's debounce, while Users is still the page on screen.
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
      expect(screen.getByLabelText("Search")).toBe(search);
      await act(async () => arrive());
      expect(((await screen.findByLabelText("Search invitations")) as HTMLInputElement).value).toBe("");
      expect(screen.getByTestId("location").textContent).toBe("/invitations");
      const users = calls.filter((call) => call.url.includes("/v1/users?"));
      expect(users.every((call) => call.url.includes("limit=50"))).toBe(true);
      expect(calls.some((call) => call.url.includes("adams"))).toBe(false);
    } finally {
      options.loader = loader;
    }
  });

  it("asks once when a page's first request is refused", async () => {
    const calls = mockApi({
      handle: ({ url }) => url.includes("/v1/users?")
        ? Response.json({ errors: [{ long_message: "Slow down" }] }, { status: 429 })
        : undefined,
    });
    renderAt("/users");
    await screen.findByText(/Slow down/);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const users = () => calls.filter((call) => call.url.includes("/v1/users?"));
    expect(users()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(users()).toHaveLength(2));
  });

  it("keeps unknown routes in the console and allows navigation back to the overview", async () => {
    mockApi();
    renderAt("/unknown/deep/link");
    await screen.findByText("Page not found");
    expect(screen.getByText("That route does not exist in the dashboard.")).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Overview" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
    await waitFor(() => expect(screen.queryByText("Page not found")).toBeNull());
  });

  it("leaves a mounted private route on session expiry and remembers the current search", async () => {
    let active = true;
    mockApi({
      handle: ({ url }) => !active && url.endsWith("/operator_sessions/status")
        ? Response.json({ operator_session: null, user: null, setup_required: false })
        : undefined,
    });
    renderAt("/users?query=null");
    await screen.findByLabelText("Search");
    active = false;
    act(() => { window.dispatchEvent(new CustomEvent("orbitid:unauthorized")); });
    await screen.findByText("Account sign-in");
    expect(screen.getByTestId("location").dataset.from).toBe("/users?query=null");
    expect(screen.queryByLabelText("Search")).toBeNull();
  });
});
