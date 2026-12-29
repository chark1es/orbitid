// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vitest";
import { PageOutlet } from "./page-outlet";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows the loading screen for a slow page, not for a widget's next step", async () => {
  let arrive!: () => void;
  const loader = () => new Promise<void>((resolve) => { arrive = resolve; });
  const root = createRootRoute({ component: PageOutlet });
  const page = (path: string, text: string, slow = false) =>
    createRoute({ getParentRoute: () => root, path, component: () => <p>{text}</p>, ...(slow ? { loader } : {}) });
  const router = createRouter({
    routeTree: root.addChildren([page("/sign-in", "Identifier"), page("/sign-in/factor-one", "Password", true), page("/seed", "Seed", true)]),
    history: createMemoryHistory({ initialEntries: ["/sign-in"] }),
    defaultPendingMs: Infinity,
  });
  render(<RouterProvider router={router} />);
  await screen.findByText("Identifier");
  const loading = () => screen.queryByText("Loading the page from the instance.");
  const pass = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

  await act(async () => { void router.navigate({ href: "/sign-in/factor-one" }); });
  await pass(400);
  expect(loading()).toBeNull();
  expect(screen.getByText("Identifier")).toBeTruthy();
  await act(async () => arrive());
  await screen.findByText("Password");

  await act(async () => { void router.navigate({ href: "/seed" }); });
  expect(loading()).toBeNull();
  await pass(400);
  expect(loading()).toBeTruthy();
  expect(screen.queryByText("Password")).toBeNull();
  await act(async () => arrive());
  await screen.findByText("Seed");
  expect(loading()).toBeNull();
});
