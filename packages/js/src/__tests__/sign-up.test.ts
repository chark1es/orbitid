import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrbitID } from "../orbit";
import { API_URL, ApiMock, clearCookies, clientJSON, cookieValue, environmentJSON, fakeJwt, publishableKey, sessionJSON, signInJSON, signUpJSON } from "./helpers";

describe("SignUp", () => {
  beforeEach(() => clearCookies());
  afterEach(() => clearCookies());

  it("keeps the configured sign-up destination when a callback supplies no replacement", async ({ onTestFinished }) => {
    const replace = vi.fn();
    const orbit = new OrbitID(publishableKey, {
      fetch: async () => Response.json({ response: clientJSON() }),
      routerReplace: replace,
      signUpUrl: "/sign-up?redirect_url=%2Fonboard&locale=fr&__orbit_ticket=old&__orbit_session=old&transfer=1#top",
    });
    onTestFinished(() => {
      orbit.dispose();
      window.history.replaceState(null, "", "/");
    });
    const answer = "__orbit_status=missing_requirements&__orbit_attempt=sua_1";
    window.history.replaceState(null, "", `/sso-callback?${answer}`);
    await orbit.handleRedirectCallback();
    expect(replace).toHaveBeenCalledExactlyOnceWith(`/sign-up?redirect_url=%2Fonboard&locale=fr&${answer}#top`);
  });

  it("creates a sign-up, verifies the email, then activates the session", async () => {
    let signUp = signUpJSON();
    let client = clientJSON();
    const session = sessionJSON({ id: "sess_5" });
    const token = fakeJwt({ sid: "sess_5" });
    const api = new ApiMock((call) => {
      if (call.method === "GET" && call.path === "/v1/client") return { body: { response: client, client } };
      if (call.method === "GET" && call.path === "/v1/client/environment") return { body: { response: environmentJSON() } };
      if (call.method === "POST" && call.path === "/v1/client/sign_ups") {
        signUp = signUpJSON({ status: "missing_requirements", email_address: "new@example.com" });
        client = clientJSON({ sign_up: signUp });
        return { body: { response: signUp, client } };
      }
      if (call.method === "PATCH" && call.path === "/v1/client/sign_ups/sua_1") {
        signUp = signUpJSON({ ...signUp, first_name: "New" });
        client = clientJSON({ sign_up: signUp });
        return { body: { response: signUp, client } };
      }
      if (call.method === "POST" && call.path === "/v1/client/sign_ups/sua_1/prepare_verification") {
        signUp = signUpJSON({
          ...signUp,
          verifications: { ...signUp.verifications, email_address: { status: "unverified", strategy: "email_code", attempts: 0, expire_at: null } },
        });
        client = clientJSON({ sign_up: signUp });
        return { body: { response: signUp, client } };
      }
      if (call.method === "POST" && call.path === "/v1/client/sign_ups/sua_1/attempt_verification") {
        signUp = signUpJSON({
          ...signUp,
          status: "complete",
          unverified_fields: [],
          created_session_id: "sess_5",
          created_user_id: "user_5",
          verifications: {
            ...signUp.verifications,
            email_address: { status: "verified", strategy: "email_code", attempts: null, expire_at: null },
          },
        });
        client = clientJSON({ sign_up: signUp, sessions: [session], last_active_session_id: null });
        return { body: { response: signUp, client } };
      }
      if (call.method === "POST" && call.path === "/v1/client/sessions/sess_5/touch") {
        client = clientJSON({ sessions: [session], last_active_session_id: "sess_5" });
        return { body: { response: session, client } };
      }
      if (call.method === "POST" && call.path === "/v1/client/sessions/sess_5/tokens") return { body: { jwt: token } };
      return { status: 404, body: { errors: [{ code: "resource_not_found", message: call.path }] } };
    });

    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
    await orbit.load();
    const signUpResource = orbit.signUp;
    await signUpResource.create({ emailAddress: "new@example.com", password: "super-secret-1" });
    expect(signUpResource.status).toBe("missing_requirements");
    expect(signUpResource.unverifiedFields).toEqual(["email_address"]);
    expect(signUpResource.emailAddressVerification?.status).toBe("unverified");
    expect(api.lastCall("POST", "/v1/client/sign_ups")?.body).toMatchObject({ email_address: "new@example.com", password: "super-secret-1" });

    await signUpResource.update({ firstName: "New" });
    expect(api.lastCall("PATCH", "/v1/client/sign_ups/sua_1")?.body?.first_name).toBe("New");

    await signUpResource.prepareEmailAddressVerification({ strategy: "email_code" });
    expect(api.lastCall("POST", "/v1/client/sign_ups/sua_1/prepare_verification")?.body).toMatchObject({ strategy: "email_code" });

    await signUpResource.attemptEmailAddressVerification({ code: "123456" });
    expect(signUpResource.status).toBe("complete");
    expect(signUpResource.createdSessionId).toBe("sess_5");
    expect(signUpResource.createdUserId).toBe("user_5");
    expect(signUpResource.verifications.emailAddress?.status).not.toBe("unverified");

    await orbit.setActive({ session: signUpResource.createdSessionId });
    expect(orbit.isSignedIn).toBe(true);
    expect(cookieValue("__session")).toBe(token);
    orbit.dispose();
  });

  it("navigates to the provider for OAuth sign-up", async () => {
    const navigate = vi.fn<(url: string) => void>();
    const redirect = "https://github.com/login/oauth/authorize?client_id=x";
    const api = new ApiMock((call) => {
      if (call.method === "POST" && call.path === "/v1/client/sign_ups") {
        return {
          body: {
            response: signUpJSON({
              verifications: {
                email_address: null,
                phone_number: null,
                external_account: { status: "unverified", strategy: "from_oauth_github", attempts: 0, expire_at: null, external_verification_redirect_url: redirect },
                web3_wallet: null,
              },
            }),
          },
        };
      }
      return { status: 404, body: {} };
    });
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch, navigate: { push: navigate } });
    await orbit.signUp.authenticateWithRedirect({
      strategy: "oauth_github",
      redirectUrl: "https://app.example.com/sso",
      redirectUrlComplete: "https://app.example.com/after",
      ticket: "invitation-ticket",
    });
    expect(navigate).toHaveBeenCalledWith(redirect);
    expect(api.lastCall("POST", "/v1/client/sign_ups")?.body?.ticket).toBe("invitation-ticket");
    orbit.dispose();
  });

  it.for([2018, 2048, 2105, 8192])("sends a %i-character invitation override once for OAuth and in full for email", async (length, { onTestFinished }) => {
    const api = new ApiMock(() => ({ body: { response: signUpJSON() } }));
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
    onTestFinished(() => orbit.dispose());
    const accept = `${API_URL}/v1/client/organization_invitations/accept?ticket=inv&signed_in=1`;
    const target = `${accept}&redirect_url=https%3A%2F%2Fapp.example.com%2F`.padEnd(length, "x");
    const form = "https://app.example.com/sign-up?__orbit_ticket=inv";
    const redirectUrl = `${form}&redirect_url=${encodeURIComponent(target)}`;
    expect(redirectUrl.length).toBeGreaterThan(2048);
    const signUp = orbit.signUp;
    await signUp.create({ strategy: "oauth_google", ticket: "inv", redirectUrl, actionCompleteRedirectUrl: target });
    await signUp.prepareEmailAddressVerification({ strategy: "email_link", redirectUrl });
    expect(api.calls[0].body).toMatchObject({ ticket: "inv", action_complete_redirect_url: target });
    expect(api.calls[0].body?.redirect_url).toBe(form);
    expect(api.calls[1].body?.redirect_url).toBe(redirectUrl);
  });

  describe.each(["signUp", "signIn"] as const)("%s.authenticateWithRedirect", (resource) => {
    const origin = "https://app.example.com";
    const form = origin + (resource === "signUp" ? "/sign-up?__orbit_ticket=inv" : "/sign-in");
    const routedForm = `${form}${form.includes("?") ? "&" : "?"}locale=fr&form=sign-up#/sso-callback`;
    const callback = (target: string, base = form) => {
      const url = new URL(base);
      url.searchParams.set("redirect_url", target);
      return url.href;
    };

    it.for([
      [2049, "absolute"], [2105, "absolute"], [8192, "absolute"], [2105, "relative"],
      [2105, "hash routing", routedForm], [2105, "relative hash routing", routedForm], [2105, "cross-origin", routedForm],
    ] as const)(
      "sends a %i-character destination only as the completion URL (%s)", async ([length, scenario, route = form], { onTestFinished }) => {
        const provider = "https://accounts.google.com/oauth";
        const verification = { status: "unverified", strategy: "oauth_google", attempts: 0, expire_at: null, external_verification_redirect_url: provider } as const;
        const response = resource === "signUp"
          ? signUpJSON({ verifications: { ...signUpJSON().verifications, external_account: verification } })
          : signInJSON({ first_factor_verification: verification });
        const api = new ApiMock(() => ({ body: { response } }));
        const push = vi.fn();
        const orbit = new OrbitID(publishableKey, { fetch: api.fetch, navigate: { push } });
        onTestFinished(() => orbit.dispose());
        const targetOrigin = scenario === "cross-origin" ? "https://other.example.com" : origin;
        const destination = (scenario.startsWith("relative") ? "/welcome" : `${targetOrigin}/welcome`).padEnd(length, "x");
        const target = new URL(destination, origin).href;
        const redirectUrl = callback(destination, route);
        const params = { strategy: "oauth_google", redirectUrl, redirectUrlComplete: target };
        if (resource === "signUp") await orbit.signUp.authenticateWithRedirect({ ...params, ticket: "inv" });
        else await orbit.signIn.authenticateWithRedirect(params);
        expect(String(api.calls[0].body?.redirect_url).length).toBeLessThanOrEqual(2048);
        expect(api.calls[0].body).toMatchObject({ redirect_url: route, action_complete_redirect_url: target });
        expect(push).toHaveBeenCalledWith(provider);
      },
    );

    it("rejects oversized or mismatched completion URLs before OAuth starts", async ({ onTestFinished }) => {
      const api = new ApiMock(() => ({ body: {} }));
      const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
      onTestFinished(() => orbit.dispose());
      const target = `${origin}/welcome`.padEnd(8193, "x");
      const start = (redirectUrl: string, redirectUrlComplete: string) =>
        orbit[resource].authenticateWithRedirect({ strategy: "oauth_google", redirectUrl, redirectUrlComplete });
      await expect(start(callback(target), target)).rejects.toThrow(RangeError);
      await expect(start(form, target)).rejects.toThrow(RangeError);
      await expect(start(callback(target.slice(0, 2105)), `${origin}/other`)).rejects.toThrow(RangeError);
      expect(api.calls).toHaveLength(0);
    });
  });

  it("keeps a long same-origin invitation destination through OAuth and email verification", async ({ onTestFinished }) => {
    const api = new ApiMock(() => ({ body: { response: signUpJSON() } }));
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
    onTestFinished(() => orbit.dispose());
    const target = `${window.location.origin}/welcome`.padEnd(1980, "x");
    const redirectUrl = `${window.location.origin}/sign-up?__orbit_ticket=inv&identifier=member%40example.com&redirect_url=${encodeURIComponent(target)}`;
    expect(redirectUrl.length).toBeGreaterThan(2048);
    const signUp = orbit.signUp;
    await signUp.create({ strategy: "oauth_google", ticket: "inv", redirectUrl, actionCompleteRedirectUrl: target });
    await signUp.prepareEmailAddressVerification({ strategy: "email_link", redirectUrl });
    expect.soft(api.calls[1].body?.redirect_url).toBe(redirectUrl);
    const callback = new URL(String(api.calls[0].body?.redirect_url));
    expect(callback.href.length).toBeLessThanOrEqual(2048);
    expect(callback.searchParams.get("__orbit_ticket")).toBe("inv");
    expect(api.calls[0].body?.action_complete_redirect_url).toBe(target);
    expect(callback.searchParams.get("identifier")).toBe("member@example.com");
    expect(callback.searchParams.has("redirect_url")).toBe(false);
  });

  it("creates a transferable sign-up", async () => {
    const api = new ApiMock((call) => {
      if (call.method === "POST" && call.path === "/v1/client/sign_ups") return { body: { response: signUpJSON() } };
      return { status: 404, body: {} };
    });
    const orbit = new OrbitID(publishableKey, { fetch: api.fetch });
    await orbit.signUp.create({ transfer: true });
    expect(api.lastCall("POST", "/v1/client/sign_ups")?.body?.transfer).toBe(true);
    orbit.dispose();
  });
});
