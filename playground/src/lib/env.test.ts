import { expect, it, vi } from "vitest";
import { currentOrigin } from "./env";

const request = vi.hoisted(() => ({ current: undefined as unknown as Request }));

vi.mock("@tanstack/react-start/server", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start/server")>()),
  getRequest: () => request.current,
}));

it.each([
  ["http://localhost:3300", {}, "http://localhost:3300"],
  ["http://127.0.0.1:3300", {}, "http://127.0.0.1:3300"],
  ["http://[::1]:3300", {}, "http://[::1]:3300"],
  ["http://demo.localhost:3300", {}, "http://demo.localhost:3300"],
  ["http://127.0.0.1:3300", { "x-forwarded-host": "play.example.com", "x-forwarded-proto": "https" }, "https://play.example.com"],
])("builds receiver URLs for %s with %o on %s", async (url, forwarded, origin) => {
  request.current = new Request(`${url}/webhooks`, { headers: { host: new URL(url).host, ...forwarded } });
  expect(await currentOrigin()).toBe(origin);
});
