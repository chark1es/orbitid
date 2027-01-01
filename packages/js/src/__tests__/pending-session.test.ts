import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrbitID } from "../orbit";
import { setClientUatCookie, setSessionCookie } from "../util/cookies";
import { decodeJwtPayload } from "../util/jwt";
import {
  ApiMock, clearCookies, clientJSON, cookieValue, environmentJSON, fakeJwt, publishableKey, sessionJSON, signInJSON,
} from "./helpers";

/**
 * A pending-MFA session is live: the Next.js middleware handshake writes its `sts: "pending"` token and a live
 * `__client_uat`, and the SDK must keep and refresh both. It used to clear them on `load()` because only `active`
 * counted, which undid the server handshake fix and dropped the visitor out of enrolment.
 */
function pendingApi(overrides: { token?: () => { status?: number; body: unknown } } = {}) {
  let minted = fakeJwt({ sid: "sess_pending", sts: "pending", nonce: "minted" });
  const api = new ApiMock((call) => {
    if (call.method === "GET" && call.path === "/v1/client") {
      const client = clientJSON({ sessions: [sessionJSON({ id: "sess_pending", status: "pending" })], last_active_session_id: "sess_pending" });
      return { body: { response: client, client } };
    }
    if (call.method === "GET" && call.path === "/v1/client/environment") return { body: { response: environmentJSON() } };
    if (call.method === "POST" && call.path === "/v1/client/sessions/sess_pending/touch") {
      return { body: { response: sessionJSON({ id: "sess_pending", status: "pending" }) } };
    }
    if (call.method === "POST" && call.path === "/v1/client/sessions/sess_pending/tokens") {
      if (overrides.token) return overrides.token();
      minted = fakeJwt({ sid: "sess_pending", sts: "pending", nonce: Math.random() });
      return { body: { jwt: minted } };
    }
    return { status: 404, body: { errors: [{ code: "resource_not_found", message: call.path }] } };
  });
  return { api, minted: () => minted };
}

/** The cookies the Next.js handshake return leaves behind. */
function handshakeCookies(): string {
  const token = fakeJwt({ sid: "sess_pending", sts: "pending", nonce: "handshake" });
  setSessionCookie(token);
  setClientUatCookie(Math.floor(Date.now() / 1000));
  return token;
}

describe("pending-MFA sessions keep their auth cookies", () => {
  beforeEach(() => {
    clearCookies();
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    clearCookies();
    localStorage.clear();
  });

  it("awaits the active cookie on enrollment and ignores a late pending mint for the same session", async () => {
    const session = sessionJSON({ status: "pending" });
    const client = clientJSON({ sessions: [session], last_active_session_id: session.id });
    const pending = fakeJwt({ sid: session.id, sts: "pending" });
    const active = fakeJwt({ sid: session.id, sts: "active" });
    let releasePending!: () => void;
    let releaseActive!: () => void;
    const late = new Promise<void>((resolve) => { releasePending = resolve; });
    const mint = new Promise<void>((resolve) => { releaseActive = resolve; });
    let requests = 0;
    const api = new ApiMock(async ({ path }) => {
      if (path === "/v1/client") return { body: { response: client, client } };
      if (path.endsWith("/environment")) return { body: { response: environmentJSON() } };
      if (path.endsWith("/touch")) return { body: { response: session, client } };
      if (path.endsWith("/tokens")) {
        const token = session.status === "pending" ? pending : active;
        if (++requests === 2) await late;
        if (token === active) await mint;
        return { body: { jwt: token } };
      }
      return { status: 404, body: {} };
    });
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
    await orbit.load();
    expect(cookieValue("__session")).toBe(pending);
    const observed: (string | null)[] = [];
    orbit.addListener(({ session }) => {
      if (session?.status === "active") observed.push(cookieValue("__session"));
    });
    const oldMint = orbit.session!.getToken({ skipCache: true });
    session.status = "active";
    const synced = vi.fn();
    const refresh = orbit.refreshClient().then(synced);
    await vi.waitFor(() => expect(requests).toBe(3));
    expect(synced).not.toHaveBeenCalled();
    releaseActive();
    await refresh;
    expect(cookieValue("__session")).toBe(active);
    expect(observed).toEqual([active]);
    await orbit.setActive({ session: session.id });
    await orbit.refreshClient();
    releasePending();
    await oldMint;
    expect(await orbit.session!.getToken()).toBe(active);
    expect(cookieValue("__session")).toBe(active);
    expect(requests).toBe(3);
    orbit.dispose();
  });

  it.each(["client", "timer", "timer after idle"])("defers activation after a 503 until the active cookie is installed (%s)", async (retry) => {
    vi.useFakeTimers();
    const session = sessionJSON({ status: "pending" });
    const idle = retry === "timer after idle" ? 60_000 : 0;
    let client = clientJSON({ sessions: idle ? [] : [session] });
    const issued = { now: Date.now() + idle };
    const pending = fakeJwt({ sid: session.id, sts: "pending" }, issued);
    const active = fakeJwt({ sid: session.id, sts: "active" }, issued);
    let attempts = 0;
    const api = new ApiMock(({ path }) => {
      if (path === "/v1/client") return { body: { response: client, client } };
      if (path.endsWith("/environment")) return { body: { response: environmentJSON() } };
      if (path.endsWith("/tokens")) {
        if (session.status === "pending") return { body: { jwt: pending } };
        if (++attempts === 1) return { status: 503, body: { errors: [{ code: "internal_server_error", message: "deploying" }] } };
        return { body: { jwt: active } };
      }
      return { status: 404, body: {} };
    });
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
    try {
      await orbit.load();
      if (idle) {
        expect(orbit.session).toBeNull();
        await vi.advanceTimersByTimeAsync(idle);
        client = clientJSON({ sessions: [session] });
        await orbit.refreshClient();
        expect(orbit.session?.status).toBe("pending");
      }
      expect(cookieValue("__session")).toBe(pending);
      const observed: (string | null)[] = [];
      orbit.addListener(({ session }) => {
        if (session?.status === "active") observed.push(cookieValue("__session"));
      });
      session.status = "active";
      await expect(orbit.refreshClient()).rejects.toMatchObject({ status: 503 });
      expect(cookieValue("__session")).toBe(pending);
      expect(observed).toEqual([]);

      if (retry === "client") await orbit.refreshClient();
      else await vi.advanceTimersByTimeAsync(51_000);
      expect(attempts).toBe(2);
      expect(cookieValue("__session")).toBe(active);
      expect(observed).toEqual([active]);
      await orbit.refreshClient();
      expect(observed).toEqual([active, active]);
    } finally {
      orbit.dispose();
    }
  });

  it("refreshes a 30-second token 20 seconds after explicit activation following signed-out idle", async () => {
    vi.useFakeTimers();
    const session = sessionJSON();
    let client = clientJSON({ sign_in: signInJSON({ status: "needs_new_password" }) });
    const api = new ApiMock(({ path }) => {
      if (path === "/v1/client") return { body: { response: client, client } };
      if (path.endsWith("/environment")) return { body: { response: environmentJSON() } };
      if (path.endsWith("/reset_password")) {
        client = clientJSON({ sessions: [session] });
        return { body: { response: signInJSON({ status: "complete", created_session_id: session.id }), client } };
      }
      if (path.endsWith("/touch")) return { body: { response: session, client } };
      if (path.endsWith("/tokens")) return { body: { jwt: fakeJwt({ sid: session.id }, { lifetimeSeconds: 30 }) } };
      return { status: 404, body: {} };
    });
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
    try {
      await orbit.load();
      expect(orbit.session).toBeNull();
      await vi.advanceTimersByTimeAsync(60_000);
      const attempt = await orbit.signIn.resetPassword({ password: "N3w-Password!23" });
      await orbit.setActive({ session: attempt.createdSessionId });
      const requests = () => api.countCalls("POST", `/v1/client/sessions/${session.id}/tokens`);
      await vi.advanceTimersByTimeAsync(19_999);
      expect(requests()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(requests()).toBe(2);
    } finally {
      orbit.dispose();
    }
  });

  it.each(["unchanged", "reacquired"])("respects stopTokenRefresh on client refresh (%s pending session)", async (state) => {
    vi.useFakeTimers();
    const { api } = pendingApi();
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
    try {
      await orbit.load();
      const requests = () => api.countCalls("POST", "/v1/client/sessions/sess_pending/tokens");
      const initial = requests();
      orbit.stopTokenRefresh();
      if (state === "reacquired") await orbit.setActive({ session: null });
      await orbit.refreshClient();
      expect(orbit.session?.status).toBe("pending");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(requests()).toBe(initial);

      await orbit.setActive({ session: "sess_pending" });
      const resumed = requests();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(requests()).toBe(resumed + 1);
    } finally {
      orbit.dispose();
    }
  });

  it("keeps minting the pending token on the refresh schedule", async () => {
    vi.useFakeTimers();
    const handshakeToken = handshakeCookies();
    const { api } = pendingApi();
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
    const tokenCalls = () => api.countCalls("POST", "/v1/client/sessions/sess_pending/tokens");

    await orbit.load();
    const first = cookieValue("__session");
    expect(first).not.toBe(handshakeToken);
    expect(tokenCalls()).toBe(1);

    // The pending token lives ~60 s; the loop must renew it like an active session's, so a long enrolment does not
    // leave the browser with only `__client_uat` and force a handshake on the next server render.
    await vi.advanceTimersByTimeAsync(51_000);
    await vi.advanceTimersByTimeAsync(10);
    expect(tokenCalls()).toBe(2);
    const refreshed = cookieValue("__session");
    expect(refreshed).not.toBe(first);
    expect(decodeJwtPayload(refreshed!)?.sts).toBe("pending");
    expect(Number(cookieValue("__client_uat"))).toBeGreaterThan(0);
    expect(orbit.session?.status).toBe("pending");
    orbit.dispose();
  });

  it("mints the pending token on load and keeps the handshake cookies for the next navigation", async () => {
    const handshakeToken = handshakeCookies();
    const { api, minted } = pendingApi();
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });

    await orbit.load();

    expect(orbit.session?.id).toBe("sess_pending");
    expect(orbit.session?.status).toBe("pending");
    // Still not signed in for authorization purposes, but the browser is not signed out either.
    expect(orbit.isSignedIn).toBe(false);
    expect(api.countCalls("POST", "/v1/client/sessions/sess_pending/tokens")).toBe(1);

    const cookie = cookieValue("__session");
    expect(cookie).toBeTruthy();
    expect(cookie).not.toBe(handshakeToken);
    expect(decodeJwtPayload(cookie!)?.sts).toBe("pending");
    expect(Number(cookieValue("__client_uat"))).toBeGreaterThan(0);
    const refreshed = minted();
    expect(cookie).toBe(refreshed);

    // The next hard navigation carries the same pending token and live `__client_uat`: no sign-out, no re-handshake.
    orbit.dispose();
    expect(cookieValue("__session")).toBe(refreshed);
    expect(Number(cookieValue("__client_uat"))).toBeGreaterThan(0);
  });

  it("keeps the handshake cookies when the pending token mint fails transiently", async () => {
    const handshakeToken = handshakeCookies();
    const { api } = pendingApi({ token: () => ({ status: 503, body: { errors: [{ code: "internal_server_error", message: "deploying" }] } }) });
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });

    await orbit.load();

    expect(orbit.session?.status).toBe("pending");
    expect(orbit.isSignedIn).toBe(false);
    // Nothing was deleted or zeroed: a pending session is never treated like a signed-out browser.
    expect(cookieValue("__session")).toBe(handshakeToken);
    expect(Number(cookieValue("__client_uat"))).toBeGreaterThan(0);
    orbit.dispose();
  });

  it("does not sign a pending session out on a 401 that the client endpoint contradicts", async () => {
    const handshakeToken = handshakeCookies();
    const { api } = pendingApi({ token: () => ({ status: 401, body: { errors: [{ code: "authentication_invalid", message: "upstream proxy" }] } }) });
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });

    await orbit.load();

    // The confirmation still reports the pending session: a stray 401 is not an authoritative end.
    expect(orbit.session?.status).toBe("pending");
    expect(cookieValue("__session")).toBe(handshakeToken);
    expect(Number(cookieValue("__client_uat"))).toBeGreaterThan(0);
    // The confirmation call happened, so this exercised the reconcile path rather than skipping it.
    expect(api.countCalls("GET", "/v1/client")).toBe(2);
    orbit.dispose();
  });
});
