// @vitest-environment-options {"url":"http://localhost:3000/"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrbitID, type OrbitIDState } from "../orbit";
import {
  ApiMock, clearCookies, clientJSON, cookieValue, environmentJSON, fakeJwt,
  organizationJSON, publishableKey, sessionJSON, signInJSON, signUpJSON, userJSON,
} from "./helpers";

describe("setActive / organization switching / signOut", () => {
  beforeEach(() => clearCookies());
  afterEach(() => clearCookies());

  function setup() {
    let client = clientJSON({
      sessions: [
        sessionJSON({ id: "sess_1", user: userJSON(), last_active_organization_id: "org_1" }),
        sessionJSON({ id: "sess_2", user: userJSON(), last_active_organization_id: null }),
      ],
      last_active_session_id: "sess_1",
    });
    const api = new ApiMock((call) => {
      if (call.method === "GET" && call.path === "/v1/client") return { body: { response: client, client } };
      if (call.method === "GET" && call.path === "/v1/client/environment") return { body: { response: environmentJSON() } };
      if (call.method === "GET" && call.path === "/v1/client/organizations/org_1") return { body: { response: organizationJSON({ id: "org_1", name: "Alpha", slug: "alpha" }) } };
      if (call.method === "GET" && call.path === "/v1/client/organizations/org_2") return { body: { response: organizationJSON({ id: "org_2", name: "Beta", slug: "beta" }) } };
      if (call.method === "POST" && call.path.startsWith("/v1/client/sessions/") && call.path.endsWith("/tokens")) {
        const id = call.path.split("/")[4] ?? "sess_1";
        return { body: { jwt: fakeJwt({ sid: id }) } };
      }
      if (call.method === "POST" && call.path === "/v1/client/sessions/sess_2/touch") {
        const orgId = (call.body?.active_organization_id as string | null | undefined) ?? null;
        client = clientJSON({
          sessions: [
            sessionJSON({ id: "sess_1", last_active_organization_id: "org_1" }),
            sessionJSON({ id: "sess_2", last_active_organization_id: orgId }),
          ],
          last_active_session_id: "sess_2",
        });
        const session = client.sessions.find((candidate) => candidate.id === "sess_2")!;
        return { body: { response: session, client } };
      }
      if (call.method === "POST" && call.path === "/v1/client/sessions/sess_1/remove") {
        client = clientJSON();
        return { body: { response: sessionJSON({ id: "sess_1", status: "ended" }), client } };
      }
      return { status: 404, body: { errors: [{ code: "resource_not_found", message: call.path }] } };
    });
    return { api, orbitClient: () => client };
  }

  it("switches the active session and organization, notifying listeners with fresh state", async () => {
    const { api } = setup();
    const beforeEmit = vi.fn<(state: OrbitIDState) => void>();
    const states: OrbitIDState[] = [];
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
    orbit.addListener((state) => states.push(state));
    await orbit.load();
    expect(orbit.session?.id).toBe("sess_1");
    expect(orbit.organization?.id).toBe("org_1");

    const previousSession = orbit.session;
    await orbit.setActive({ session: "sess_2", organization: "org_2", beforeEmit });

    expect(api.lastCall("POST", "/v1/client/sessions/sess_2/touch")?.body).toEqual({ active_organization_id: "org_2" });
    expect(orbit.session?.id).toBe("sess_2");
    expect(orbit.session).not.toBe(previousSession);
    expect(orbit.organization?.id).toBe("org_2");
    expect(orbit.organization?.name).toBe("Beta");
    expect(beforeEmit).toHaveBeenCalledTimes(1);
    const emitted = beforeEmit.mock.calls[0]?.[0];
    expect(emitted?.organization?.id).toBe("org_2");
    const last = states.at(-1);
    expect(last?.session?.id).toBe("sess_2");
    expect(last?.organization?.id).toBe("org_2");
    expect(cookieValue("__session")).not.toBeNull();
    orbit.dispose();
  });

  it("binds enrollment writes to the selected pending session even after a cross-tab refresh", async () => {
    const sessions = ["sess_a", "sess_b"].map((id) => sessionJSON({ id, status: "pending", user: userJSON() }));
    const client = clientJSON({ sessions, last_active_session_id: "sess_b" });
    const api = new ApiMock(({ path }) => {
      if (path === "/v1/client") return { body: { response: client, client } };
      if (path.endsWith("/environment")) return { body: { response: environmentJSON() } };
      if (path.endsWith("/touch")) {
        client.last_active_session_id = "sess_a";
        return { body: { response: sessions[0], client } };
      }
      if (path.endsWith("/tokens")) return { body: { jwt: fakeJwt({ sid: path.split("/")[4] }) } };
      return { status: 403, body: { errors: [{ code: "client_state_invalid", message: "Session changed" }] } };
    });
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
    await orbit.load();
    await orbit.setActive({ session: "sess_a" });
    expect(orbit.client?.lastActiveSessionId).toBe("sess_a");
    client.last_active_session_id = "sess_b";
    await orbit.refreshClient();
    expect(orbit.client?.lastActiveSessionId).toBe("sess_b");
    expect(orbit.session?.id).toBe("sess_a");
    await expect(orbit.user!.createTOTP()).rejects.toThrow();
    expect(api.lastCall("POST", "/v1/client/me/totp")?.headers["X-OrbitID-Pending-Session"]).toBe("sess_a");
    orbit.dispose();
  });

  it("signs out, clears cookies and follows afterSignOutUrl", async () => {
    const { api, orbitClient } = setup();
    const push = vi.fn<(url: string) => void>();
    const replace = vi.fn<(url: string) => void>();
    const orbit = new OrbitID(publishableKey, {
      fetch: api.fetch,
      navigate: { push, replace },
      afterSignOutUrl: "/goodbye",
    });
    await orbit.load();
    expect(cookieValue("__session")).not.toBeNull();

    await orbit.signOut();

    expect(api.lastCall("POST", "/v1/client/sessions/sess_1/remove")).toBeDefined();
    expect(orbitClient().sessions).toHaveLength(0);
    expect(orbit.isSignedIn).toBe(false);
    expect(orbit.user).toBeNull();
    expect(cookieValue("__session")).toBeNull();
    expect(cookieValue("__client_uat")).toBe("0");
    expect(replace).toHaveBeenCalledWith("/goodbye");
    orbit.dispose();
  });

  it("signs out of every session when no session id is provided", async () => {
    const api = new ApiMock((call) => {
      if (call.method === "GET" && call.path === "/v1/client") {
        const client = clientJSON();
        return { body: { response: client, client } };
      }
      if (call.method === "GET" && call.path === "/v1/client/environment") return { body: { response: environmentJSON() } };
      if (call.method === "DELETE" && call.path === "/v1/client") return { body: { response: { object: "client", id: "client_1" } } };
      return { status: 404, body: {} };
    });
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
    await orbit.load();
    await orbit.signOut();
    expect(api.countCalls("DELETE", "/v1/client")).toBe(1);
    orbit.dispose();
  });

  it("handleRedirectCallback activates a completed sign-in and redirects", async () => {
    const replace = vi.fn<(url: string) => void>();
    let client = clientJSON({
      sign_in: {
        object: "sign_in",
        id: "sia_1",
        status: "complete",
        supported_identifiers: ["email_address"],
        supported_first_factors: null,
        supported_second_factors: null,
        first_factor_verification: { status: "verified", strategy: "oauth_google", attempts: null, expire_at: null },
        second_factor_verification: null,
        identifier: "ada@example.com",
        user_data: null,
        created_session_id: "sess_9",
        abandon_at: Date.now() + 1000,
      },
      sessions: [sessionJSON({ id: "sess_9" })],
      last_active_session_id: null,
    });
    const api = new ApiMock((call) => {
      if (call.method === "GET" && call.path === "/v1/client") return { body: { response: client, client } };
      if (call.method === "GET" && call.path === "/v1/client/environment") return { body: { response: environmentJSON() } };
      if (call.method === "POST" && call.path === "/v1/client/sessions/sess_9/touch") {
        client = clientJSON({ sessions: [sessionJSON({ id: "sess_9" })], last_active_session_id: "sess_9" });
        return { body: { response: sessionJSON({ id: "sess_9" }), client } };
      }
      if (call.path === "/v1/client/sessions/sess_9/tokens") return { body: { jwt: fakeJwt({ sid: "sess_9" }) } };
      return { status: 404, body: {} };
    });
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch, navigate: { replace }, afterSignInUrl: "/dashboard" });
    await orbit.load();
    await orbit.handleRedirectCallback();
    expect(orbit.isSignedIn).toBe(true);
    expect(replace).toHaveBeenCalledWith("/dashboard");
    orbit.dispose();
  });

  const accept = "https://auth.example.com/v1/client/organization_invitations/accept?ticket=inv&signed_in=1";
  const welcome = "http://localhost:3000/welcome";
  it.each<{
    status: string; target: string; expected: string; force?: string; resetPasswordUrl?: string;
    attempt?: string; current?: string; ticket?: boolean; pending?: boolean;
  }>([
    { status: "needs_new_password", target: welcome, expected: welcome },
    { status: "complete", pending: true, target: welcome, expected: welcome },
    { status: "missing_requirements", ticket: false, target: welcome, expected: welcome },
    { status: "needs_new_password", target: welcome, force: "/forced", expected: "/forced" },
    { status: "missing_requirements", ticket: false, target: welcome, force: "/forced", expected: "/forced" },
    { status: "complete", pending: true, target: "https://other.example/welcome", expected: "/home" },
    { status: "complete", target: "//localhost:3000/welcome", expected: "/home" },
    { status: "missing_requirements", ticket: false, target: "https://other.example/welcome", expected: "/home" },
    { status: "needs_new_password", target: accept, expected: accept },
    { status: "needs_new_password", target: accept, resetPasswordUrl: "/sign-in?redirect_url=%2Fhome", expected: accept },
    { status: "needs_new_password", target: accept, expected: accept, resetPasswordUrl: "/sign-in?redirect_url=%2Fhome" +
      "&__orbit_status=verified&__orbit_attempt=old&__orbit_session=old&__orbit_ticket=old&__orbit_error=old&transfer=1" },
    ...["expired", "failed", "different_browser"].flatMap((status) => [
      { status, attempt: "sua_old", current: "sua_old", ticket: true, target: welcome, expected: welcome },
      { status, attempt: "sua_old", current: "sua_new", ticket: true, target: welcome, expected: welcome },
      { status, attempt: "sua_old", ticket: true, target: welcome, expected: welcome },
      { status, attempt: "sia_old", current: "sua_new", ticket: true, target: accept, expected: accept },
    ]),
    { status: "verified", attempt: "sia_1", target: accept, expected: accept },
    { status: "verified", attempt: "sua_1", target: accept, expected: accept },
    { status: "verified", attempt: "sua_1", ticket: true, target: accept, expected: accept },
    { status: "verified", attempt: "sia_1", target: accept, force: "/forced", expected: "/forced" },
    { status: "verified", attempt: "sua_1", ticket: true, target: accept, force: "/forced", expected: "/forced" },
    { status: "complete", target: accept, expected: accept },
    { status: "missing_requirements", target: accept, expected: accept },
    { status: "transferable", target: accept, expected: accept },
    { status: "complete", target: accept, force: "/forced", expected: "/forced" },
    { status: "missing_requirements", target: accept, force: "/forced", expected: "/forced" },
    { status: "complete", target: accept.replace("auth.", "other."), expected: "/home" },
    { status: "missing_requirements", target: accept.replace("/accept?", "/other?"), expected: "/dashboard" },
  ])("handleRedirectCallback sends $status to $expected (%#)", async ({
    status, target, force, expected, attempt, current, ticket, resetPasswordUrl, pending,
  }) => {
    const hasTicket = ticket ?? (status === "missing_requirements" || status === "transferable");
    const signUp = attempt ? attempt.startsWith("sua_") : hasTicket || status === "missing_requirements";
    const hasSession = status === "complete" || status === "verified";
    const session = sessionJSON({ id: "sess_1", status: pending ? "pending" : "active" });
    const client = clientJSON({
      sign_up: current ? signUpJSON({ id: current }) : null,
      sign_in: status === "transferable" ? signInJSON({
        first_factor_verification: { status: "transferable", strategy: "oauth_google", attempts: null, expire_at: null },
      }) : null,
      sessions: hasSession ? [session] : [],
      last_active_session_id: hasSession ? session.id : null,
    });
    const api = new ApiMock(({ path }) => {
      if (path === "/v1/client") return { body: { response: client } };
      if (path === "/v1/client/sign_ups") return { body: { response: signUpJSON() } };
      if (path.endsWith("/touch")) return { body: { response: session, client } };
      if (path.endsWith("/tokens")) return { body: { jwt: fakeJwt() } };
      return { status: 404, body: {} };
    });
    const replace = vi.fn();
    const orbit = new OrbitID(publishableKey, { domain: "auth.example.com", fetch: api.fetch, routerReplace: replace });
    const query = new URLSearchParams({ __orbit_status: status, redirect_url: target });
    if (hasTicket) query.set("__orbit_ticket", "inv");
    if (pending) query.set("__orbit_session", session.id);
    if (status !== "complete") query.set("__orbit_attempt", attempt ?? (status === "missing_requirements" ? "sua_1" : "sia_1"));
    try {
      window.history.replaceState(null, "", `/sso-callback?${query}`);
      await orbit.handleRedirectCallback({
        resetPasswordUrl, signInFallbackRedirectUrl: "/home", signUpFallbackRedirectUrl: hasTicket ? "/dashboard" : "/home",
        signInForceRedirectUrl: signUp ? undefined : force, signUpForceRedirectUrl: signUp ? force : undefined,
      });
      const form = signUp ? "/sign-up" : "/sign-in";
      const nextStatus = status === "transferable" ? "missing_requirements" : status;
      const owner = pending ? "__orbit_session=sess_1" : `__orbit_attempt=${attempt ?? (signUp ? "sua_1" : "sia_1")}`;
      const next = `${form}?${signUp && hasTicket ? "__orbit_ticket=inv&" : ""}redirect_url=${encodeURIComponent(expected)}` +
        `&__orbit_status=${nextStatus}&${owner}`;
      expect(replace).toHaveBeenCalledExactlyOnceWith(status === "complete" && !pending ? expected : next);
      if (status === "verified") expect(api.calls.some(({ path }) => path.endsWith("/touch"))).toBe(false);
    } finally {
      window.history.replaceState(null, "", "/");
      orbit.dispose();
    }
  });

  it.each(["new@example.com", null])("uses only the refused invitation's identifier (%s)", async (identifier) => {
    const replace = vi.fn<(url: string) => void>();
    const api = new ApiMock(() => ({ body: { response: clientJSON() } }));
    const signUpUrl = "/register?locale=fr&identifier=old%40example.com&__orbit_ticket=old#top";
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch, routerReplace: replace, signUpUrl });
    const query = new URLSearchParams({ __orbit_ticket: "inv", __orbit_error: "oauth_callback_error", redirect_url: "/welcome" });
    if (identifier) query.set("identifier", identifier);
    try {
      window.history.replaceState(null, "", `/sso-callback?${query}`);
      await orbit.handleRedirectCallback();
      const target = new URL(replace.mock.calls[0]![0], window.location.origin);
      expect(target.pathname + target.hash).toBe("/register#top");
      expect(target.searchParams.getAll("identifier")).toEqual(identifier ? [identifier] : []);
      expect(Object.fromEntries(target.searchParams)).toEqual({ locale: "fr", ...Object.fromEntries(query) });
    } finally {
      window.history.replaceState(null, "", "/");
      orbit.dispose();
    }
  });

  const transferableSignIn = () => signInJSON({
    supported_identifiers: [], supported_first_factors: null, identifier: null, user_data: null,
    first_factor_verification: { status: "transferable", strategy: "oauth_google", attempts: null, expire_at: null },
    abandon_at: Date.now() + 1000,
  });

  it("handleRedirectCallback transfers transferable OAuth sign-ins into sign-up", async () => {
    const push = vi.fn<(url: string) => void>();
    const client = clientJSON({ sign_in: transferableSignIn() });
    const api = new ApiMock((call) => {
      if (call.method === "GET" && call.path === "/v1/client") return { body: { response: client, client } };
      if (call.method === "GET" && call.path === "/v1/client/environment") return { body: { response: environmentJSON() } };
      if (call.method === "POST" && call.path === "/v1/client/sign_ups") return { body: { response: { object: "sign_up", id: "sua_1", status: "missing_requirements" } } };
      return { status: 404, body: {} };
    });
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch, navigate: { push }, signUpUrl: "/sign-up" });
    await orbit.load();
    window.history.replaceState(null, "", "/sso-callback?__orbit_ticket=inv&__orbit_status=transferable&__orbit_attempt=sia_1");
    // Something is still missing, so the form comes before the page for finished sign-ups.
    const result = await orbit.handleRedirectCallback({ signUpForceRedirectUrl: "/welcome", continueSignUpUrl: "/register" });
    window.history.replaceState(null, "", "/");
    expect(api.lastCall("POST", "/v1/client/sign_ups")?.body).toMatchObject({ transfer: true, transfer_sign_in_id: "sia_1", ticket: "inv" });
    expect(result.signUp?.id).toBe("sua_1");
    expect(push).toHaveBeenCalledWith("/register?__orbit_ticket=inv&redirect_url=%2Fwelcome&__orbit_status=missing_requirements&__orbit_attempt=sua_1");
    orbit.dispose();
  });

  it.each([
    ["missing_requirements", "sua_old", "sign-up"],
    ["verified", "sia_old", "sign-in"],
    ["verified", "", "sign-in"],
    ["needs_new_password", "sia_old", "sign-in"],
    ["needs_second_factor", "sia_old", "sign-in"],
    ["transferable", "sia_old", "sign-in"],
    ["transferable", "sia_other", "sign-in"],
    ["transferable", "", "sign-in"],
  ])("keeps a stale %s callback (%s) separate from the current transfer", async (status, id, form) => {
    const client = clientJSON({
      sign_in: signInJSON({
        id: "sia_other",
        first_factor_verification: { status: "transferable", strategy: "oauth_google", attempts: null, expire_at: null },
      }),
    });
    const api = new ApiMock(({ path }) => {
      if (path === "/v1/client") return { body: { response: client, client } };
      if (path.endsWith("/environment")) return { body: { response: environmentJSON() } };
      if (path === "/v1/client/sign_ups") {
        return { status: 400, body: { errors: [{ code: "client_state_invalid", message: "Transfer replaced" }] } };
      }
      return { status: 404, body: {} };
    });
    const replace = vi.fn();
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch, navigate: { replace } });
    const query = `__orbit_status=${status}${id ? `&__orbit_attempt=${id}` : ""}`;
    try {
      await orbit.load();
      window.history.replaceState(null, "", `/sso-callback?${query}`);
      await orbit.handleRedirectCallback();
      expect(replace).toHaveBeenCalledExactlyOnceWith(`/${form}?${query}`);
      // A matching attempt can still be replaced between the refresh and the transfer request.
      expect(api.calls.filter(({ path }) => path === "/v1/client/sign_ups")).toHaveLength(id === "sia_other" ? 1 : 0);
    } finally {
      window.history.replaceState(null, "", "/");
      orbit.dispose();
    }
  });

  it("handleRedirectCallback leaves enrolling a required second factor to the form", async () => {
    for (const status of ["pending", "active"] as const) {
      const push = vi.fn<(url: string) => void>();
      const created = sessionJSON({ id: "sess_9", status });
      let client = clientJSON({ sign_in: transferableSignIn() });
      const api = new ApiMock((call) => {
        if (call.method === "GET" && call.path === "/v1/client") return { body: { response: client, client } };
        if (call.method === "GET" && call.path === "/v1/client/environment") return { body: { response: environmentJSON() } };
        if (call.method === "POST" && call.path === "/v1/client/sign_ups") {
          client = clientJSON({ sessions: [created], last_active_session_id: "sess_9" });
          return { body: { response: { object: "sign_up", id: "sua_1", status: "complete", created_session_id: "sess_9" }, client } };
        }
        if (call.path === "/v1/client/sessions/sess_9/touch") return { body: { response: created, client } };
        if (call.path === "/v1/client/sessions/sess_9/tokens") return { body: { jwt: fakeJwt({ sid: "sess_9" }) } };
        return { status: 404, body: {} };
      });
      const orbit = new OrbitID(publishableKey, { fetch: api.fetch, navigate: { push } });
      await orbit.load();
      await orbit.handleRedirectCallback({ signUpForceRedirectUrl: "/welcome" });
      expect(push).toHaveBeenLastCalledWith(
        status === "pending" ? "/sign-up?redirect_url=%2Fwelcome&__orbit_status=complete&__orbit_session=sess_9" : "/welcome",
      );

      // The server reports a login it finished itself the same way; no attempt is listed any more.
      const callback = status === "pending" ? "__orbit_status=complete&__orbit_session=sess_9" : "__orbit_status=complete";
      window.history.replaceState(null, "", `/sso-callback?${callback}`);
      await orbit.handleRedirectCallback();
      window.history.replaceState(null, "", "/");
      expect(push).toHaveBeenLastCalledWith(status === "pending" ? "/sign-in?__orbit_status=complete&__orbit_session=sess_9" : "/");
      // An invitation makes it a sign-up. Another account's session in this browser has no say in it.
      client.sessions.unshift(sessionJSON({ id: "sess_other", status: status === "pending" ? "active" : "pending" }));
      window.history.replaceState(null, "", `/sso-callback?__orbit_ticket=inv&${callback}`);
      await orbit.handleRedirectCallback({
        continueSignUpUrl: "/register",
        signUpForceRedirectUrl: "/welcome",
        signInForceRedirectUrl: "/home",
      });
      window.history.replaceState(null, "", "/");
      expect(push).toHaveBeenLastCalledWith(
        status === "pending" ? "/register?__orbit_ticket=inv&redirect_url=%2Fwelcome&__orbit_status=complete&__orbit_session=sess_9" : "/welcome",
      );
      orbit.dispose();
    }
  });

  it.each(["", "&__orbit_session=sess_provider"])("never adopts another tab's pending session on callback (%s)", async (owner) => {
    const client = clientJSON({
      sessions: ["sess_provider", "sess_other"].map((id) => sessionJSON({ id, status: "pending" })),
      last_active_session_id: "sess_other",
    });
    const api = new ApiMock(({ path }) => {
      if (path === "/v1/client") return { body: { response: client, client } };
      if (path.endsWith("/environment")) return { body: { response: environmentJSON() } };
      if (path.endsWith("/tokens")) return { body: { jwt: fakeJwt({ sid: "sess_other", sts: "pending" }) } };
      return { status: 404, body: {} };
    });
    const replace = vi.fn();
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch, navigate: { replace } });
    await orbit.load();
    try {
      window.history.replaceState(null, "", `/sso-callback?__orbit_status=complete${owner}`);
      await orbit.handleRedirectCallback();
      expect(replace).toHaveBeenLastCalledWith(`/sign-in?__orbit_status=complete${owner}`);
      client.sign_in = signInJSON({ status: "complete", created_session_id: "sess_other" });
      client.last_active_session_id = null;
      window.history.replaceState(null, "", `/sso-callback?__orbit_ticket=inv&__orbit_status=complete${owner}`);
      await orbit.handleRedirectCallback();
      expect(replace).toHaveBeenLastCalledWith(`/sign-up?__orbit_ticket=inv&__orbit_status=complete${owner}`);
      expect(api.calls.some(({ path }) => path.endsWith("/touch"))).toBe(false);
    } finally {
      window.history.replaceState(null, "", "/");
      orbit.dispose();
    }
  });

  it("handleRedirectCallback routes second-factor attempts back to sign-in", async () => {
    const push = vi.fn<(url: string) => void>();
    const client = clientJSON({
      sign_in: signInJSON({
        status: "needs_second_factor", supported_first_factors: null,
        supported_second_factors: [{ strategy: "totp" }],
        first_factor_verification: { status: "verified", strategy: "password", attempts: null, expire_at: null },
        user_data: null, abandon_at: Date.now() + 1000,
      }),
    });
    const api = new ApiMock((call) => {
      if (call.method === "GET" && call.path === "/v1/client") return { body: { response: client, client } };
      if (call.method === "GET" && call.path === "/v1/client/environment") return { body: { response: environmentJSON() } };
      return { status: 404, body: {} };
    });
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch, navigate: { push }, signInUrl: "/sign-in" });
    await orbit.load();
    await orbit.handleRedirectCallback({ signInForceRedirectUrl: "/after" });
    // The status lets the form continue even when this is a full page load.
    expect(push).toHaveBeenLastCalledWith("/sign-in?redirect_url=%2Fafter&__orbit_status=needs_second_factor&__orbit_attempt=sia_1");

    // An invitation that turned out to be for an existing account still leads where it was meant to.
    window.history.replaceState(null, "", "/sso-callback?__orbit_ticket=inv&__orbit_status=needs_second_factor&__orbit_attempt=sia_1");
    await orbit.handleRedirectCallback({ signInForceRedirectUrl: "/home", signUpForceRedirectUrl: "/welcome" });
    expect(push).toHaveBeenLastCalledWith("/sign-in?redirect_url=%2Fwelcome&__orbit_status=needs_second_factor&__orbit_attempt=sia_1");

    // The answer is about the sign-up, which keeps the invitation that lets it in.
    client.sign_up = { object: "sign_up", id: "sua_1", status: "missing_requirements" } as never;
    client.sign_in!.first_factor_verification!.status = "transferable";
    await orbit.refreshClient();
    const answer = "__orbit_status=missing_requirements&__orbit_attempt=sua_1";
    window.history.replaceState(null, "", `/sso-callback?__orbit_ticket=inv&redirect_url=%2Fwelcome&${answer}`);
    await orbit.handleRedirectCallback({ signUpForceRedirectUrl: "/forced", signUpFallbackRedirectUrl: "/dashboard" });
    expect(push).toHaveBeenLastCalledWith(`/sign-up?__orbit_ticket=inv&redirect_url=%2Fforced&${answer}`);
    await orbit.handleRedirectCallback({ signUpFallbackRedirectUrl: "/dashboard" });
    expect(push).toHaveBeenLastCalledWith(`/sign-up?__orbit_ticket=inv&redirect_url=%2Fwelcome&${answer}`);
    window.history.replaceState(null, "", `/sso-callback?__orbit_ticket=inv&redirect_url=https://other.example/&${answer}`);
    await orbit.handleRedirectCallback({ signUpFallbackRedirectUrl: "/dashboard" });
    expect(push).toHaveBeenLastCalledWith(`/sign-up?__orbit_ticket=inv&redirect_url=%2Fdashboard&${answer}`);
    expect(api.lastCall("POST", "/v1/client/sign_ups")).toBeUndefined();
    client.sign_in!.first_factor_verification!.status = "verified";
    // So does a refusal of it: trying again takes the invitation.
    window.history.replaceState(null, "", "/sso-callback?__orbit_ticket=inv&__orbit_error=oauth_callback_error");
    await orbit.handleRedirectCallback({ signUpForceRedirectUrl: "/hello" });
    expect(push).toHaveBeenLastCalledWith("/sign-up?__orbit_ticket=inv&redirect_url=%2Fhello&__orbit_error=oauth_callback_error");

    // Even when the sign-up itself is gone by now.
    client.sign_up = null;
    window.history.replaceState(null, "", "/sso-callback?__orbit_ticket=inv&__orbit_error=oauth_callback_error");
    await orbit.handleRedirectCallback({ signUpForceRedirectUrl: "/hello" });
    expect(push).toHaveBeenLastCalledWith("/sign-up?__orbit_ticket=inv&redirect_url=%2Fhello&__orbit_error=oauth_callback_error");

    window.history.replaceState(null, "", "/sso-callback?__orbit_ticket=inv&__orbit_status=missing_requirements&__orbit_attempt=sua_1");
    await orbit.handleRedirectCallback({ signUpForceRedirectUrl: "/hello" });
    expect(push).toHaveBeenLastCalledWith("/sign-up?__orbit_ticket=inv&redirect_url=%2Fhello&__orbit_status=missing_requirements&__orbit_attempt=sua_1");

    // A refused answer ends the attempt; the form says why.
    window.history.replaceState(null, "", "/sso-callback?__orbit_error=oauth_callback_error&__orbit_error_message=x");
    await orbit.handleRedirectCallback({ signInForceRedirectUrl: "/after" });
    expect(push).toHaveBeenLastCalledWith("/sign-in?redirect_url=%2Fafter&__orbit_error=oauth_callback_error");
    window.history.replaceState(null, "", "/");
    orbit.dispose();
  });

  it("builds sign-in/sign-up URLs with redirect_url", () => {
    const orbit = new OrbitID(publishableKey, { fetch: vi.fn(), afterSignInUrl: "/home", afterSignUpUrl: "/home" });
    expect(orbit.buildSignInUrl({ redirectUrl: "/settings" })).toBe("/sign-in?redirect_url=%2Fsettings");
    expect(orbit.buildSignUpUrl()).toBe("/sign-up?redirect_url=%2Fhome");
    expect(orbit.buildUserProfileUrl({ redirectUrl: "/" })).toBe("/user?redirect_url=%2F");
    orbit.dispose();
  });
});
