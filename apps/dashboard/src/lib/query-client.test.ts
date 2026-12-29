import { QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { createQueryClient } from "./query-client";

const refused = () => Promise.reject(new ApiError(429, "too_many_requests", "Slow down"));

it.each([["without data", undefined], ["with stale data", 30_000]])(
  "does not repeat a loader's refused request when the page mounts (%s)",
  async (_name, age) => {
    const client = createQueryClient();
    if (age) client.setQueryData(["users"], "old", { updatedAt: Date.now() - age });
    const queryFn = vi.fn(refused);
    await client.prefetchQuery({ queryKey: ["users"], queryFn });
    const observer = new QueryObserver(client, { queryKey: ["users"], queryFn });
    const stop = observer.subscribe(() => {});
    await Promise.resolve();
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(observer.getCurrentResult().status).toBe("error");
    // Asking again still works, and so does a later visit.
    await observer.refetch();
    expect(queryFn).toHaveBeenCalledTimes(2);
    stop();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5_000);
    new QueryObserver(client, { queryKey: ["users"], queryFn }).subscribe(() => {})();
    expect(queryFn).toHaveBeenCalledTimes(3);
  },
);

it("drops an answer that was requested before a write, so the page does not show it as fresh", async () => {
  const client = createQueryClient();
  const answers: Array<(value: string) => void> = [];
  const queryFn = vi.fn(() => new Promise<string>((resolve) => { answers.push(resolve); }));
  // Navigation starts the read, then the revocation finishes, then the old answer arrives.
  const prefetch = client.prefetchQuery({ queryKey: ["sessions", "all"], queryFn });
  const invalidated = client.invalidateQueries({ queryKey: ["sessions"] });
  answers[0]!("active");
  await Promise.all([prefetch, invalidated]);

  const observer = new QueryObserver(client, { queryKey: ["sessions", "all"], queryFn });
  const stop = observer.subscribe(() => {});
  expect(observer.getCurrentResult().data).toBeUndefined();
  answers[1]!("revoked");
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("revoked"));
  stop();
});

it("refetches what is on screen after a write", async () => {
  const client = createQueryClient();
  const queryFn = vi.fn(async () => queryFn.mock.calls.length);
  const observer = new QueryObserver(client, { queryKey: ["users"], queryFn });
  const stop = observer.subscribe(() => {});
  await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe(1));
  await client.invalidateQueries({ queryKey: ["users"] });
  expect(observer.getCurrentResult().data).toBe(2);
  stop();
});
