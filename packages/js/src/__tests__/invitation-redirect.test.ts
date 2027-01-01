import { encodePublishableKey } from "@orbitid/shared";
import { afterEach, expect, it, vi } from "vitest";
import { OrbitID } from "../orbit";
import { API_URL, ApiMock, clearCookies, clientJSON, fakeJwt, publishableKey, sessionJSON } from "./helpers";

afterEach(() => {
  clearCookies();
  window.history.replaceState(null, "", "/");
});

const path = "/v1/client/organization_invitations/accept?ticket=inv&signed_in=1&redirect_url=%2Fwelcome";
const origin = window.location.origin;

it.each([
  { options: { frontendApi: "https://auth.example.com", proxyUrl: origin }, api: "https://auth.example.com", prefix: "" },
  { options: { domain: "auth.example.com", proxyUrl: origin + "/__orbit" }, api: "https://auth.example.com", prefix: "/__orbit" },
  { options: { proxyUrl: "/__orbit" }, api: API_URL, prefix: "/__orbit" },
  { options: { frontendApi: origin + "/issuer", proxyUrl: "/__orbit" }, api: origin + "/issuer", prefix: "/__orbit" },
])("handles a completed invitation callback through $options.proxyUrl", async ({ options, api, prefix }) => {
  const session = sessionJSON({ id: "sess_1" });
  const client = clientJSON({ sessions: [session], last_active_session_id: session.id });
  const transport = new ApiMock(({ path }) => {
    if (path.endsWith("/touch")) return { body: { response: session, client } };
    if (path.endsWith("/tokens")) return { body: { jwt: fakeJwt({ iss: api }) } };
    return { body: { response: client } };
  });
  const replace = vi.fn();
  const orbit = new OrbitID(publishableKey, { ...options, issuer: api, fetch: transport.fetch, routerReplace: replace });
  try {
    const query = new URLSearchParams({ __orbit_status: "complete", redirect_url: api + path });
    window.history.replaceState(null, "", "/callback?" + query);
    await orbit.handleRedirectCallback({ signInFallbackRedirectUrl: "/home" });
    expect(replace).toHaveBeenCalledExactlyOnceWith(origin + prefix + path);
    expect(transport.calls[0]?.url).toBe(origin + prefix + "/v1/client");
  } finally {
    orbit.dispose();
  }
});

it.for(["/issuer", origin + "/issuer"])("preserves the ticket when shortening an invitation at %s", async (base, { onTestFinished }) => {
  const frontendApi = origin + "/issuer";
  const transport = new ApiMock(() => ({ body: { response: { id: "sia_1", status: "needs_first_factor" } } }));
  const orbit = new OrbitID(publishableKey, { frontendApi, proxyUrl: "/__orbit", fetch: transport.fetch });
  onTestFinished(() => orbit.dispose());
  const callback = new URL("/app/sign-in", origin);
  callback.searchParams.set("redirect_url", base + path + "&extra=" + "x".repeat(2048));
  await orbit.signIn.create({ strategy: "oauth_google", redirectUrl: callback.href });
  callback.searchParams.set("redirect_url", frontendApi + path);
  expect(transport.calls[0].body?.redirect_url).toBe(callback.href);
});

it("compacts the canonical and proxied copies of one long invitation without losing the form route", async ({ onTestFinished }) => {
  const proxyUrl = origin + "/__orbit";
  const transport = new ApiMock(() => ({ body: { response: { id: "sia_1", status: "needs_first_factor" } } }));
  const orbit = new OrbitID(publishableKey, { proxyUrl, fetch: transport.fetch });
  onTestFinished(() => orbit.dispose());
  const form = origin + "/sign-in?locale=fr#/sso-callback";
  const callback = new URL(form);
  const longPath = path.padEnd(2100, "x");
  callback.searchParams.set("redirect_url", API_URL + longPath);
  await orbit.signIn.create({
    strategy: "oauth_google", redirectUrl: callback.href, actionCompleteRedirectUrl: proxyUrl + longPath,
  });
  expect(transport.calls[0]?.body).toMatchObject({ redirect_url: form, action_complete_redirect_url: proxyUrl + longPath });
});

const enterprisePath = "/v1/client/enterprise/start";

function enterpriseResponse(start: string) {
  return { body: { response: {
    id: "sia_1", status: "needs_first_factor",
    first_factor_verification: {
      strategy: "enterprise_sso", status: "unverified", external_verification_redirect_url: start,
    },
  } } };
}

it("uses a path-prefixed enterprise start URL from the publishable key without a proxy override", async ({ onTestFinished }) => {
  const api = "https://app.example.com/__orbit";
  const start = api + enterprisePath + "?connection_id=ent_1";
  const transport = new ApiMock(() => enterpriseResponse(start));
  const push = vi.fn();
  const orbit = new OrbitID(encodePublishableKey(api), { fetch: transport.fetch, routerPush: push });
  onTestFinished(() => orbit.dispose());
  await orbit.signIn.authenticateWithRedirect({
    strategy: "enterprise_sso", redirectUrl: origin + "/sign-in", redirectUrlComplete: api + path,
  });
  expect(transport.calls[0].url).toBe(api + "/v1/client/sign_ins");
  expect(push).toHaveBeenCalledExactlyOnceWith(start);
});

for (const length of ["short", "long"]) {
  const invitation = length === "short" ? path : path.padEnd(2100, "x");
  it.each([
    ...["https://auth.example.com:443/issuer", "http://auth.example.com:80/issuer", "https://AUTH.example.com/issuer"]
      .flatMap((frontendApi) => [
        { options: { frontendApi, proxyUrl: undefined }, api: frontendApi },
        { options: { frontendApi, proxyUrl: "/__orbit" }, api: frontendApi },
      ]),
    { options: { frontendApi: "https://auth.example.com", proxyUrl: "/__orbit" }, api: "https://auth.example.com" },
    { options: { domain: "auth.example.com", proxyUrl: "https://proxy.example.com" }, api: "https://auth.example.com" },
    { options: { proxyUrl: "https://proxy.example.com/__orbit/" }, api: API_URL },
    { options: { proxyUrl: "/__orbit" }, api: origin + "/__orbit" },
  ])(`routes a ${length} enterprise callback from $api with proxy $options.proxyUrl`, async ({ options, api }) => {
    const base = new URL(options.proxyUrl ?? api, origin).href.replace(/\/$/, "");
    const complete = base + invitation;
    const form = origin + "/sign-in?locale=fr&redirect_url=" + encodeURIComponent(complete);
    const start = new URL(api + enterprisePath + "?client_id=client_1&sign_in_id=sia_1&connection_id=ent_1");
    start.searchParams.set("action_complete_redirect_url", complete);
    const transport = new ApiMock(({ body }) => {
      start.searchParams.set("redirect_url", String(body?.redirect_url));
      return enterpriseResponse(start.href);
    });
    const push = vi.fn();
    const orbit = new OrbitID(publishableKey, { ...options, fetch: transport.fetch, routerPush: push });
    try {
      await orbit.signIn.authenticateWithRedirect({ strategy: "enterprise_sso", redirectUrl: form, redirectUrlComplete: complete });
      expect(new URL(transport.calls[0].url).href).toBe(base + "/v1/client/sign_ins");
      expect(transport.calls[0].headers["X-OrbitID-Proxy"]).toBe(options.proxyUrl ? "1" : "0");
      expect(start.searchParams.get("redirect_url")!.length).toBeLessThanOrEqual(2048);
      start.searchParams.set("redirect_url", form);
      expect(push).toHaveBeenCalledExactlyOnceWith(base + enterprisePath + start.search);
    } finally {
      orbit.dispose();
    }
  });

  const frontendApi = "https://auth.example.com/issuer";
  const invalidTargets = [
    "https://foreign.example.com/issuer" + enterprisePath, frontendApi + "/other", origin + enterprisePath,
    origin + "/__orbit/other", "https://user@auth.example.com/issuer" + enterprisePath,
    "https://auth.example.com:8443/issuer" + enterprisePath, "http://auth.example.com/issuer" + enterprisePath,
    frontendApi + "/other/.." + enterprisePath, frontendApi + "/%2e" + enterprisePath,
    frontendApi + "\t" + enterprisePath, frontendApi + enterprisePath + "?client_id=x\n",
  ];
  const cases = invalidTargets.flatMap((target) => [undefined, "/__orbit"].map((proxyUrl) => ({ target, proxyUrl })));
  it.each(cases)(`rejects a ${length} enterprise redirect to $target with proxy $proxyUrl`, async ({ target, proxyUrl }) => {
    const push = vi.fn();
    const transport = new ApiMock(() => enterpriseResponse(target));
    const orbit = new OrbitID(publishableKey, { frontendApi, proxyUrl, fetch: transport.fetch, routerPush: push });
    try {
      await expect(orbit.signIn.authenticateWithRedirect({
        strategy: "enterprise_sso", redirectUrl: origin + "/sign-in?redirect_url=" + encodeURIComponent(frontendApi + invitation),
        redirectUrlComplete: frontendApi + invitation,
      })).rejects.toThrow("enterprise start URL");
      expect(push).not.toHaveBeenCalled();
    } finally {
      orbit.dispose();
    }
  });
}

it("keeps a long explicit invitation destination on OAuth cancellation through a cross-origin proxy", async ({ onTestFinished }) => {
  const proxyUrl = "https://auth.example.com/__orbit";
  const accept = new URL(API_URL + path);
  accept.searchParams.set("redirect_url", origin + "/explicit/" + "x".repeat(1950));
  const complete = accept.href.replace(API_URL, proxyUrl);
  const callback = new URL("/callback?__orbit_ticket=inv", origin);
  callback.searchParams.set("redirect_url", accept.href);
  const transport = new ApiMock(({ method }) => ({ body: { response: method === "GET" ? clientJSON() : { id: "sua_1" } } }));
  const replace = vi.fn();
  const orbit = new OrbitID(publishableKey, { proxyUrl, fetch: transport.fetch, routerReplace: replace });
  onTestFinished(() => orbit.dispose());
  await orbit.signUp.create({
    strategy: "oauth_google", ticket: "inv", redirectUrl: callback.href, actionCompleteRedirectUrl: complete,
  });
  const body = transport.calls[0].body!;
  expect(body).toMatchObject({ redirect_url: origin + "/callback?__orbit_ticket=inv", action_complete_redirect_url: complete });
  // The provider callback restores the omitted destination from the validated completion URL.
  const cancelled = new URL(String(body.redirect_url));
  cancelled.searchParams.set("redirect_url", String(body.action_complete_redirect_url));
  cancelled.searchParams.set("__orbit_error", "oauth_callback_error");
  window.history.replaceState(null, "", cancelled);
  await orbit.handleRedirectCallback();
  expect(replace).toHaveBeenCalledExactlyOnceWith("/sign-up" + cancelled.search);
});
