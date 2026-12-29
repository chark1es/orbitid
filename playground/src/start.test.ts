import entry from "@tanstack/react-start/server-entry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const origin = "http://localhost:3300";

function request(path: string, method: string, host?: string, from?: string) {
  const headers = new Headers();
  if (host) headers.set("host", host);
  if (from) headers.set("origin", from);
  return entry.fetch(new Request(origin + path, { method, headers }));
}

describe("global Start request guards", () => {
  beforeEach(() => {
    vi.stubEnv("ORBITID_PLAYGROUND_ALLOW_REMOTE", undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["/", "/account/security", "/api/email-test", "/_serverFn/seed", "/_serverFn/action.js"])(
    "checks the Host before auth, CSRF or routing on %s",
    async (path) => {
      const response = await request(path, "POST", "outside.test:3300", "https://outside.test");
      expect(response.status).toBe(403);
      expect(await response.text()).toContain("only answers on localhost");
    },
    30_000,
  );

  it.each([undefined, "localhost.example", "127.0.0.10", "localHost:bad"])("rejects Host %s", async (host) => {
    expect((await request("/api/public", "GET", host)).status).toBe(403);
  });

  it.each(["localhost:3300", "LOCALHOST", "[::1]:3300", "sub.localhost", "127.0.0.1"])(
    "allows loopback Host %s",
    async (host) => {
      const response = await request("/api/public", "GET", host);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({ endpoint: "public", ok: true });
    },
  );

  it.each(["GET", "POST"])("requires same-origin evidence on %s RPC before function lookup", async (method) => {
    for (const from of [undefined, "https://outside.test"]) {
      const response = await request("/_serverFn/action", method, "localhost:3300", from);
      expect(response.status).toBe(403);
      expect(await response.text()).toBe("Forbidden");
    }
  });

  it("keeps CSRF checks in place with the remote override", async () => {
    vi.stubEnv("ORBITID_PLAYGROUND_ALLOW_REMOTE", "true");
    expect((await request("/api/public", "GET", "outside.test")).status).toBe(200);
    expect((await request("/_serverFn/action", "POST", "outside.test")).status).toBe(403);
  });
});

describe("API methods", () => {
  it.each([
    ["public", "GET, HEAD, OPTIONS"],
    ["whoami", "GET, HEAD, OPTIONS"],
    ["admin", "GET, HEAD, OPTIONS"],
    ["handshake", "GET, HEAD, OPTIONS"],
    ["device", "GET, HEAD, OPTIONS, POST"],
    ["webhooks", "GET, HEAD, OPTIONS, POST"],
    ["email-test", "OPTIONS, POST"],
  ])("handles OPTIONS and rejects unsupported methods on /api/%s", async (endpoint, allow) => {
    const path = "/api/" + endpoint;
    const options = await request(path, "OPTIONS", "localhost");
    expect(options.status).toBe(204);
    expect(options.headers.get("allow")).toBe(allow);
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
      if (allow.includes(method)) continue;
      const response = await request(path, method, "localhost");
      expect(response.status).toBe(405);
      expect(await response.text()).toBe("");
    }
  });
});
