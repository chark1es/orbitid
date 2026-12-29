import { describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { isNotFound, isRedirect } from "@tanstack/react-router";
import {
  auth,
  getAuth,
  initialAuthState,
  orbitIdMiddleware,
  redirectToSignUp,
  HANDSHAKE_MARKER_COOKIE,
  type ProtectParams,
} from "../src/server";
import { getTestKeys, signTestToken } from "./helpers";
import { forwarded, inRequest, runMiddleware } from "./start";

const url = "https://app.test/account";

describe("Start request isolation", () => {
  it("ignores even a correctly signed token and redirect target in internal headers", async () => {
    const token = await signTestToken({ sub: "wrong" });
    const headers = {
      "x-orbitid-auth-status": "signed-in",
      "x-orbitid-auth-token": token,
      "x-orbitid-auth-url": "https://wrong.test/",
      "x-orbitid-auth-reason": "malicious",
    };
    const request = new Request(url, { headers });
    const mw = orbitIdMiddleware({ jwtKey: (await getTestKeys()).publicKeyPem });
    const snapshot = forwarded(await runMiddleware(mw, request));
    expect(snapshot.status).toBe("signed-out");
    expect(snapshot.reason).toBe("no-session");
    expect(snapshot.auth.userId).toBeNull();
    const result = await snapshot.auth.protect().catch((error: unknown) => error);
    if (!isRedirect(result)) throw new Error("Expected a Router redirect");
    expect(new URL(result.headers.get("location")!).searchParams.get("redirect_url")).toBe(url);
    expect((await getAuth(new Request(url, { headers }))).userId).toBeNull();
    const real = await signTestToken({ sub: "right" });
    const signedIn = new Request(url, { headers: { ...headers, cookie: `__session=${real}` } });
    expect(forwarded(await runMiddleware(mw, signedIn)).userId).toBe("right");
  });

  it("keeps auth(), snapshots and getAuth isolated across overlapping requests", async () => {
    const subjects = ["alice", "bob", null];
    const requests = await Promise.all(subjects.map(async (sub) => {
      const headers = new Headers();
      if (sub) headers.set("authorization", `Bearer ${await signTestToken({ sub })}`);
      return new Request(url, { headers });
    }));
    let entered = 0;
    let release!: () => void;
    const allStarted = new Promise<void>((resolve) => { release = resolve; });
    const mw = orbitIdMiddleware(async (session, request) => {
      const expected = subjects[requests.indexOf(request)];
      expect(session.userId).toBe(expected);
      if (++entered === requests.length) release();
      await allStarted;
      expect((await auth()).userId).toBe(expected);
      expect((await getAuth(request)).userId).toBe(expected);
      const snapshot = await initialAuthState();
      expect(snapshot.userId).toBe(expected);
      expect(snapshot).not.toHaveProperty("token");
    }, { jwtKey: (await getTestKeys()).publicKeyPem });
    const responses = await Promise.all(requests.map((request) => runMiddleware(mw, request)));
    expect(responses.map((response) => forwarded(response).userId)).toEqual(subjects);
  });

  it("keeps pending sessions out of the provider's fallback claims", async () => {
    const token = await signTestToken({ sts: "pending", roles: ["app:admin"] });
    const request = new Request(url, { headers: { cookie: `__session=${token}` } });
    const mw = orbitIdMiddleware({ jwtKey: (await getTestKeys()).publicKeyPem });
    const snapshot = forwarded(await runMiddleware(mw, request));
    expect(snapshot.sessionStatus).toBe("pending");
    expect(snapshot.sessionClaims).toBeNull();
    expect(snapshot.userId).toBeNull();
    expect(snapshot.auth.has({ role: "app:admin" })).toBe(false);
  });

  it("uses Router for sign-up in server logic and plain responses in middleware", async () => {
    const result = await inRequest(new Request(url), async () => redirectToSignUp()).catch((error: unknown) => error);
    expect(isRedirect(result)).toBe(true);
    const mw = orbitIdMiddleware((session) => session.redirectToSignUp(), { signUpUrl: "/join" });
    const response = await runMiddleware(mw, new Request(url));
    expect(isRedirect(response)).toBe(false);
    expect(response.status).toBe(307);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(new URL(response.headers.get("location")!).pathname).toBe("/join");
  });

  it("refuses JWT template tokens and tokens without an expiry", async () => {
    const { privateKey, publicKeyPem } = await getTestKeys();
    const noExpiry = await new SignJWT({ sub: "user", sid: "session" })
      .setProtectedHeader({ alg: "RS256" }).setIssuer("http://localhost:4000").sign(privateKey);
    const template = await signTestToken({ token_type: "jwt_template" });
    const mw = orbitIdMiddleware({ jwtKey: publicKeyPem });
    for (const token of [noExpiry, template]) {
      const request = new Request(url, { headers: { cookie: `__session=${token}; __client_uat=1` } });
      const snapshot = forwarded(await runMiddleware(mw, request));
      expect(snapshot.status).toBe("signed-out");
      expect(snapshot.token).toBeNull();
    }
  });
});

describe("Start navigation boundaries", () => {
  it("keeps RPC IDs and serialized arguments out of sign-in redirects", async () => {
    const request = new Request("https://app.test/_serverFn/id?payload=private");
    const response = await runMiddleware(orbitIdMiddleware({ signInUrl: "/login" }), request, "serverFn");
    const thrown = await forwarded(response).auth.protect().catch((error: unknown) => error);
    if (!isRedirect(thrown)) throw new Error("Expected a Router redirect");
    const location = new URL(thrown.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("redirect_url")).toBe("https://app.test/");
  });

  it("answers a refused RPC with a redirect the browser's caller can follow", async () => {
    const guards: Array<[ProtectParams, string]> = [
      [{}, "https://app.test/login?redirect_url=https%3A%2F%2Fapp.test%2F"],
      [{ redirectUrl: "/custom" }, "https://app.test/custom"],
    ];
    for (const [params, target] of guards) {
      const mw = orbitIdMiddleware(async (session) => { await session.protect(params); }, { signInUrl: "/login" });
      const response = await runMiddleware(mw, new Request("https://app.test/_serverFn/id?payload=private"), "serverFn");
      if (!isRedirect(response)) throw new Error("Expected a Router redirect");
      expect(response.headers.get("location")).toBe(target);
      expect(isRedirect(await runMiddleware(mw, new Request(url)))).toBe(false);
    }
  });

  it("tells a refused RPC's caller not-found, and answers a document with a plain 404", async () => {
    const mw = orbitIdMiddleware(
      async (session) => { await session.protect({ role: "org:admin" }); },
      { jwtKey: (await getTestKeys()).publicKeyPem },
    );
    const headers = { authorization: `Bearer ${await signTestToken({ org_role: "org:member" })}` };
    const thrown = await runMiddleware(mw, new Request("https://app.test/_serverFn/id", { headers }), "serverFn")
      .catch((error: unknown) => error);
    expect(isNotFound(thrown)).toBe(true);
    expect((await runMiddleware(mw, new Request(url, { headers }))).status).toBe(404);
  });

  it("keeps RPC arguments out of the return URL without middleware too", async () => {
    const requests = [
      new Request("https://app.test/_serverFn/id?payload=private"),
      new Request("https://app.test/custom-fn/action?payload=private", { headers: { "x-tsr-serverFn": "true" } }),
    ];
    for (const request of requests) {
      const thrown = await inRequest(request, async () => (await auth()).protect().catch((error: unknown) => error));
      if (!isRedirect(thrown)) throw new Error("Expected a Router redirect");
      expect(new URL(thrown.headers.get("location")!).searchParams.get("redirect_url")).toBe("https://app.test/");
    }
  });

  it("recognises an RPC under the app's own base path without the fetcher's header", async () => {
    vi.stubEnv("TSS_SERVER_FN_BASE", "/custom-fn/");
    vi.resetModules();
    try {
      const { returnUrl } = await import("../src/request-state");
      expect(returnUrl(new Request("https://app.test/custom-fn/action?payload=private"))).toBe("https://app.test/");
      expect(returnUrl(new Request("https://app.test/account?tab=1"))).toBe("https://app.test/account?tab=1");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it.each(["", "?__orbit_handshake=signed_out", "?__orbit_handshake_retry=1", "?__orbit_handshake=transient"])(
    "never starts or completes a handshake for a server function %s", async (query) => {
      const request = new Request(`https://app.test/custom-fn/action${query}`, {
        headers: {
          "sec-fetch-mode": "navigate",
          accept: "text/html",
          cookie: query ? `__client_uat=1; ${HANDSHAKE_MARKER_COOKIE}=1` : "__client_uat=1",
        },
      });
      const response = await runMiddleware(orbitIdMiddleware(), request, "serverFn");
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(forwarded(response).status).toBe("handshake");
      expect(response.headers.get("cache-control")).toBe("no-store");
    },
  );

  it.each([
    ["sec-fetch-mode", "cors"],
    ["sec-fetch-dest", "iframe"],
    ["sec-purpose", "prefetch"],
    ["purpose", "prefetch"],
    ["x-tsr-serverfn", "true"],
    ["authorization", "Bearer invalid"],
  ])("does not redirect or install credentials for %s", async (name, value) => {
    const mw = orbitIdMiddleware();
    for (const query of ["", "?__orbit_handshake=signed_out"]) {
      const request = new Request(url + query, {
        headers: {
          accept: "text/html",
          cookie: query ? `__client_uat=1; ${HANDSHAKE_MARKER_COOKIE}=1` : "__client_uat=1",
          [name]: value,
        },
      });
      const response = await runMiddleware(mw, request);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });

  it("sets host-only markers on HTTP localhost and honours explicit and forwarded TLS", async () => {
    const request = (proto = "http") => new Request("http://localhost/", {
      headers: { accept: "text/html", cookie: "__client_uat=1", "x-forwarded-proto": proto },
    });
    const mw = orbitIdMiddleware();
    const plain = (await runMiddleware(mw, request())).headers.getSetCookie()[0];
    expect(plain).toMatch(/^__orbit_handshake_pending=1;/);
    expect(plain).not.toMatch(/Secure|Domain=/);
    expect((await runMiddleware(mw, request("https, http"))).headers.getSetCookie()[0]).toContain("Secure");
    const secure = orbitIdMiddleware({ handshake: { secure: true, cookieDomain: ".example.test" } });
    expect((await runMiddleware(secure, request())).headers.getSetCookie()[0]).toContain("Domain=.example.test; Secure");
  });
});
