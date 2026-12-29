import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getTestKeys, signExpiredToken, signTestToken } from "./helpers";

import { isNotFound, isRedirect } from "@tanstack/react-router";
import { auth, getAuth, redirectToSignIn } from "../src/server-auth";
import { inRequest } from "./start";

const url = "https://app.test/dashboard";
function session(token?: string, target = url) {
  const headers = new Headers();
  if (token) headers.set("cookie", `__session=${token}`);
  return inRequest(new Request(target, { headers }), auth);
}

function location(error: unknown) {
  if (!isRedirect(error)) throw new Error("Expected a Router redirect");
  return error.headers.get("location");
}

async function captureError(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the action to throw");
}

const originalEnv = { ...process.env };

beforeEach(async () => {
  process.env.ORBITID_JWT_KEY = (await getTestKeys()).publicKeyPem;
  delete process.env.ORBITID_SECRET_KEY;
  delete process.env.VITE_ORBITID_SIGN_IN_URL;
  delete process.env.VITE_ORBITID_SIGN_UP_URL;
});

afterEach(() => {
  process.env = { ...originalEnv };
});

describe("auth()", () => {
  it("maps verified session claims to the AuthObject", async () => {
    const token = await signTestToken({
      sub: "user_1",
      sid: "sess_1",
      org_id: "org_1",
      org_slug: "acme",
      org_role: "org:admin",
      org_permissions: ["org:sys_memberships:manage"],
    });
    const result = await session(token);
    expect(result.isAuthenticated).toBe(true);
    expect(result.userId).toBe("user_1");
    expect(result.sessionId).toBe("sess_1");
    expect(result.orgId).toBe("org_1");
    expect(result.orgSlug).toBe("acme");
    expect(result.orgRole).toBe("org:admin");
    expect(result.sessionStatus).toBe("active");
    expect(await result.getToken()).toBe(token);
    expect(result.has({ role: "org:admin" })).toBe(true);
    expect(result.has({ permission: "org:sys_memberships:manage" })).toBe(true);
    expect(result.has({ permission: "org:sys_domains:manage" })).toBe(false);
  });

  it("exposes the actor and custom claims", async () => {
    const token = await signTestToken({
      sub: "user_1",
      act: { sub: "admin_1", sid: "sess_admin" },
      fea: ["premium"],
      custom: "value",
    });
    const result = await session(token);
    expect(result.actor).toEqual({ sub: "admin_1", sid: "sess_admin" });
    expect(result.has({ feature: "premium" })).toBe(true);
    expect(result.has({ feature: "gold" })).toBe(false);
    expect(result.sessionClaims?.custom).toBe("value");
  });

  it("evaluates reverification windows from fva", async () => {
    const result = await session(await signTestToken({ fva: [2, 1] }));
    expect(result.has({ reverification: { level: "multi_factor", afterMinutes: 5 } })).toBe(true);
    expect(result.has({ reverification: { level: "multi_factor", afterMinutes: 1 } })).toBe(false);
    expect(result.has({ reverification: "lax" })).toBe(true);
  });

  it("is signed out without middleware or token", async () => {
    const result = await session();
    expect(result.isAuthenticated).toBe(false);
    expect(result.userId).toBeNull();
    expect(result.has({ role: "org:admin" })).toBe(false);
    expect(await result.getToken()).toBeNull();
  });

  it("treats handshake as signed out so the client can refresh", async () => {
    const request = new Request(url, { headers: { cookie: `__client_uat=1; __session=${await signExpiredToken()}` } });
    const result = await inRequest(request, auth);
    expect(result.isAuthenticated).toBe(false);
    expect(result.userId).toBeNull();
  });
});

describe("auth().protect()", () => {
  it("returns the auth object when checks pass", async () => {
    const result = await session(await signTestToken({ org_role: "org:admin" }));
    await expect(result.protect({ role: "org:admin" })).resolves.toBe(result);
    await expect(result.protect()).resolves.toBe(result);
  });

  it("throws notFound() when a signed-in user fails the role check", async () => {
    const result = await session(await signTestToken({ org_role: "org:member" }));
    const error = await captureError(() => result.protect({ role: "org:admin" }));
    expect(isNotFound(error)).toBe(true);
    expect(error).toMatchObject({ statusCode: 404 });
  });

  it("supports a custom has callback", async () => {
    const result = await session(await signTestToken({ sub: "user_1" }));
    await expect(
      result.protect({ has: (current) => current.userId === "user_1" }),
    ).resolves.toBe(result);
    const error = await captureError(() =>
      result.protect({ has: (current) => current.userId === "nope" }),
    );
    expect(isNotFound(error)).toBe(true);
  });

  it("redirects to unauthorizedUrl", async () => {
    const result = await session(await signTestToken({ org_role: "org:member" }));
    const error = await captureError(() =>
      result.protect({ role: "org:admin", unauthorizedUrl: "/no-access" }),
    );
    expect(location(error)).toContain("/no-access");
  });

  it("redirects signed-out users to sign-in with redirect_url", async () => {
    const result = await session(undefined, "https://app.test/dashboard/settings");
    const error = await captureError(() => result.protect());
    expect(location(error)).toContain("/sign-in");
    expect(location(error)).toContain(
      encodeURIComponent("https://app.test/dashboard/settings"),
    );
  });

  it("can throw instead of redirecting when unauthenticated", async () => {
    const result = await session();
    const error = await captureError(() => result.protect({ unauthenticated: "throw" }));
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain("Not authenticated");
    expect(isRedirect(error)).toBe(false);
  });
});

describe("getAuth()", () => {
  it("verifies the __session cookie for server routes", async () => {
    process.env.ORBITID_JWT_KEY = (await getTestKeys()).publicKeyPem;
    const token = await signTestToken({ sub: "user_route" });
    const result = await getAuth(new Request("https://app.test/api/me", {
      headers: { cookie: `__session=${token}` },
    }));
    expect(result.userId).toBe("user_route");
    expect(result.isAuthenticated).toBe(true);
  });

  it("verifies a Bearer token", async () => {
    process.env.ORBITID_JWT_KEY = (await getTestKeys()).publicKeyPem;
    const token = await signTestToken({ sub: "user_bearer" });
    const result = await getAuth(new Request(url, { headers: { authorization: `Bearer ${token}` } }));
    expect(result.userId).toBe("user_bearer");
  });

  it("accepts the Request from Start’s server context", async () => {
    process.env.ORBITID_JWT_KEY = (await getTestKeys()).publicKeyPem;
    const token = await signTestToken();
    const request = new Request(url, { headers: { cookie: `__session=${token}` } });
    const result = await inRequest(request, () => getAuth(request));
    expect(result.isAuthenticated).toBe(true);
  });

  it("is signed out for an expired token", async () => {
    process.env.ORBITID_JWT_KEY = (await getTestKeys()).publicKeyPem;
    const result = await getAuth(new Request(url, {
      headers: { cookie: `__session=${await signExpiredToken()}` },
    }));
    expect(result.isAuthenticated).toBe(false);
    expect(result.userId).toBeNull();
  });
});

describe("redirectToSignIn()", () => {
  it("redirects to the configured sign-in URL", async () => {
    process.env.VITE_ORBITID_SIGN_IN_URL = "/login";
    const error = await captureError(() =>
      inRequest(new Request(url), async () => redirectToSignIn({ returnBackUrl: "/dashboard" })),
    );
    expect(location(error)).toContain("/login");
    expect(location(error)).toContain(encodeURIComponent("/dashboard"));
  });
});
