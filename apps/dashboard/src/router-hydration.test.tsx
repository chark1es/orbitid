import { act } from "@testing-library/react";
import { createMemoryHistory, HeadContent, RouterProvider } from "@tanstack/react-router";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { getRouter } from "./router";
import { Route } from "./routes/__root";
import { mockApi } from "./pages/_config/__tests__/harness";

const options = Route.options as { shellComponent?: unknown };
const shellComponent = options.shellComponent;

afterEach(() => {
  options.shellComponent = shellComponent;
});

it.each(["/users", "/login"])("repeats the prerendered shell on the first render of %s, even with the page loaded", async (path) => {
  mockApi({ sessionActive: path !== "/login" });
  // The test already has a document, so render what the shell puts inside it.
  options.shellComponent = ({ children }: { children: React.ReactNode }) => <><HeadContent />{children}</>;

  const server = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  server.update({ ...server.options, isServer: true, isShell: true });
  await server.load();
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(<RouterProvider router={server} />);
  expect(container.textContent).toContain("Checking your session");

  const client = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await client.load();
  // The router marks pages it is still handing over as client-only. A page that finished loading has no mark.
  client.ssr = { manifest: undefined };
  client.stores.setMatches(client.state.matches.map((match) => ({ ...match, ssr: undefined })));

  const onRecoverableError = vi.fn();
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => { root = hydrateRoot(container, <RouterProvider router={client} />, { onRecoverableError }); });
  await vi.waitFor(() => expect(container.textContent).not.toContain("Checking your session"));
  act(() => root.unmount());
  container.remove();
  expect(onRecoverableError).not.toHaveBeenCalled();
});
