import { QueryObserver } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { DashboardQueryClient } from "./query-client";

const refused = () => Promise.reject(new ApiError(429, "too_many_requests", "Slow down"));
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

afterEach(() => {
  vi.useRealTimers();
});

it.each([["without data", undefined], ["with stale data", 30_000]])(
  "shows a loader's refused request once instead of repeating it when the page mounts (%s)",
  async (_name, age) => {
    const client = new DashboardQueryClient();
    if (age) client.setQueryData(["users"], "old", { updatedAt: Date.now() - age });
    const queryFn = vi.fn(refused);
    const mount = () => {
      const observer = new QueryObserver(client, { queryKey: ["users"], queryFn });
      return { observer, unmount: observer.subscribe(() => {}) };
    };
    await client.startPageQuery({ queryKey: ["users"], queryFn });
    // However long the page's code takes to arrive.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    const page = mount();
    await settle();
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(page.observer.getCurrentResult().status).toBe("error");
    // Asking again still works, and so does opening a page that has no loader for it.
    await page.observer.refetch();
    expect(queryFn).toHaveBeenCalledTimes(2);
    page.unmount();
    await settle();
    mount().unmount();
    expect(queryFn).toHaveBeenCalledTimes(3);
  },
);

it.each(["before", "after"])(
  "drops an answer requested before a write when the page mounts %s the write finishes",
  async (order) => {
    const client = new DashboardQueryClient();
    const answers: Array<(value: string) => void> = [];
    const queryFn = vi.fn(() => new Promise<string>((resolve) => { answers.push(resolve); }));
    const observer = new QueryObserver(client, { queryKey: ["sessions", "all"], queryFn });
    let stop = () => {};
    // Navigation starts the read, the revocation finishes, then the old answer arrives.
    void client.startPageQuery({ queryKey: ["sessions", "all"], queryFn });
    if (order === "before") stop = observer.subscribe(() => {});
    const invalidated = client.invalidateQueries({ queryKey: ["sessions"] });
    answers[0]!("active");
    if (order === "after") {
      await invalidated;
      stop = observer.subscribe(() => {});
    }
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    expect(observer.getCurrentResult().data).toBeUndefined();
    answers[1]!("revoked");
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("revoked"));
    stop();
  },
);

it("keeps the error through a Strict Mode resubscription", async () => {
  const client = new DashboardQueryClient();
  const queryFn = vi.fn(refused);
  await client.startPageQuery({ queryKey: ["users"], queryFn });
  const observer = new QueryObserver(client, { queryKey: ["users"], queryFn });
  observer.subscribe(() => {})();
  const stop = observer.subscribe(() => {});
  await settle();
  expect(queryFn).toHaveBeenCalledTimes(1);
  stop();
});

it.each(["before", "after"])("asks again on another page when the first was abandoned %s its request failed", async (order) => {
  const client = new DashboardQueryClient();
  const queryFn = vi.fn(refused);
  const prefetch = client.startPageQuery({ queryKey: ["oauth_applications"], queryFn });
  if (order === "after") await prefetch;
  client.startNavigation();
  await prefetch;
  const stop = new QueryObserver(client, { queryKey: ["oauth_applications"], queryFn }).subscribe(() => {});
  expect(queryFn).toHaveBeenCalledTimes(2);
  stop();
  await settle();
});

it("shows the error once when a component elsewhere only holds the query disabled", async () => {
  const client = new DashboardQueryClient();
  const queryFn = vi.fn(refused);
  const options = { queryKey: ["organizations", "all"], queryFn };
  const leave = new QueryObserver(client, { ...options, enabled: false }).subscribe(() => {});
  await client.startPageQuery(options);
  const stop = new QueryObserver(client, options).subscribe(() => {});
  leave();
  await settle();
  expect(queryFn).toHaveBeenCalledTimes(1);
  stop();
});

it("stops loading for a page that was left before it appeared, but not for one on screen", async () => {
  const client = new DashboardQueryClient();
  const aborted: string[] = [];
  const pending = (name: string) => ({
    queryKey: [name],
    queryFn: ({ signal }: { signal: AbortSignal }) => new Promise<string>(() => {
      signal.addEventListener("abort", () => aborted.push(name));
    }),
  });
  void client.startPageQuery(pending("left"));
  void client.startPageQuery(pending("shown"));
  const stop = new QueryObserver(client, pending("shown")).subscribe(() => {});
  client.startNavigation();
  await settle();
  expect(aborted).toEqual(["left"]);
  stop();
});

it("refetches what is on screen after a write", async () => {
  const client = new DashboardQueryClient();
  const queryFn = vi.fn(async () => queryFn.mock.calls.length);
  const observer = new QueryObserver(client, { queryKey: ["users"], queryFn });
  const stop = observer.subscribe(() => {});
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe(1));
  await client.invalidateQueries({ queryKey: ["users"] });
  expect(observer.getCurrentResult().data).toBe(2);
  stop();
});
