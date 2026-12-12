import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import type { RecentSession } from "../lib/activity";
import OverviewPage from "./overview";

vi.mock("../components/overview/trend-chart", () => ({
  TrendChart: ({ label }: { label: string }) => <div data-testid="trend">{label}</div>,
}));

const USER = {
  id: "user_1",
  label: "Ada Lovelace",
  email: "ada@example.com",
  image_url: "",
  created_at: 1_700_000_000_000,
};

const SESSION: RecentSession = {
  id: "sess_1",
  status: "active",
  impersonated: false,
  sign_in_method: null,
  public_user_data: { first_name: "Ada", last_name: "Lovelace", identifier: "ada@example.com", user_id: "user_1" },
  latest_activity: {
    id: "act_1",
    is_mobile: false,
    ip_address: "203.0.113.7",
    city: "Berlin",
    country: "DE",
    browser_name: "Chrome",
    browser_version: "128",
    device_type: "desktop",
  },
  created_at: 1_700_000_000_000,
};

const STATS = {
  users_total: 12,
  users_active_7d: 5,
  sessions_active: 3,
  organizations_total: 2,
  signups_by_day: [{ date: "2026-10-01", count: 4 }],
  signins_by_day: [{ date: "2026-10-01", count: 9 }],
  banned_users: 1,
  locked_users: 0,
  mfa_enabled_users: 3,
  top_social_providers: [],
};

function mockApi({ sessions, users }: { sessions: RecentSession[]; users: (typeof USER)[] }) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    const body = url.includes("/health")
      ? { status: "ok", publishable_key: "pk_test_abc123" }
      : url.endsWith("/v1/stats")
        ? STATS
        : url.endsWith("/v1/stats/recent_sessions")
          ? { data: sessions }
          : url.endsWith("/v1/stats/recent_users")
            ? { data: users }
            : { application: { homeUrl: "https://app.example.com" } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  });
}

function renderOverview() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <OverviewPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("overview", () => {
  it("defers the plots until they approach the viewport and disconnects on unmount", async () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    const callbacks: IntersectionObserverCallback[] = [];
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: IntersectionObserverCallback) { callbacks.push(callback); }
      observe = observe;
      disconnect = disconnect;
    });
    try {
      mockApi({ sessions: [], users: [] });
      const page = renderOverview();
      await waitFor(() => expect(observe).toHaveBeenCalledTimes(2));
      expect(screen.queryAllByTestId("trend")).toHaveLength(0);
      act(() => callbacks[0]([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
      expect(await screen.findByTestId("trend")).toBeTruthy();
      page.unmount();
      expect(disconnect).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("puts recent sessions on the activity board", async () => {
    mockApi({ sessions: [SESSION], users: [USER] });
    renderOverview();

    expect(await screen.findByText("Berlin, DE · 203.0.113.7 · Chrome")).toBeTruthy();
    expect(await screen.findByRole("link", { name: /Ada Lovelace.*ada@example.com/ })).toBeTruthy();
    expect(screen.getByText("Success")).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId("trend")).toHaveLength(2));
    expect(screen.queryByText("No sign-ins yet")).toBeNull();
  });

  it("prints the publishable key and a copyable Next.js environment", async () => {
    mockApi({ sessions: [SESSION], users: [USER] });
    renderOverview();

    expect(await screen.findByText(/NEXT_PUBLIC_ORBITID_PUBLISHABLE_KEY=pk_test_abc123/)).toBeTruthy();
    expect(screen.getByText(/NEXT_PUBLIC_ORBITID_SIGN_IN_URL=https:\/\/app\.example\.com\/sign-in/)).toBeTruthy();
    expect(screen.getByText(/createOrbitIdClient/)).toBeTruthy();
    expect(screen.getAllByText("pk_test_abc123").length).toBeGreaterThan(0);
  });

  it("teaches the next step when there are no sign-ins and no users", async () => {
    mockApi({ sessions: [], users: [] });
    renderOverview();

    expect(await screen.findByText("No sign-ins yet")).toBeTruthy();
    expect(screen.getByText("Create a user or open the test site. Every new session lands here.")).toBeTruthy();
    expect(await screen.findByText("No users yet")).toBeTruthy();
  });
});
