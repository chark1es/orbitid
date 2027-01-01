import { describe, expect, it } from "vitest";
import { invitationLinkOrigin, invitationRedirectUrl } from "./invitation-link";
import { encodePublishableKey } from "./keys";

const frontendApi = "https://auth.example.com";
const origin = "https://app.example.com";
const path = "/v1/client/organization_invitations/accept";
const query = "?ticket=inv%2Bite&signed_in=1&redirect_url=https%3A%2F%2Fapp.example.com%2Fa%3Fb%3D1%26c%3D2";
const accept = frontendApi + path + query;

describe("invitationRedirectUrl", () => {
  it.each(["", "/issuer"])("resolves a root-relative invitation at %j against the current origin", (prefix) => {
    const api = { frontendApi: frontendApi + prefix, origin: frontendApi };
    const relative = prefix + path + query;
    expect(invitationLinkOrigin(relative, api)).toBe(frontendApi);
    expect(invitationRedirectUrl(relative, api)).toBe(frontendApi + relative);
    expect(invitationRedirectUrl(relative, { ...api, origin })).toBeUndefined();
  });

  it.each(["//evil.example", "//auth.example.com", "/other/..", "/%2e", "/\\evil.example", "/\t.."])(
    "rejects unsafe root-relative invitation prefix %j", (prefix) => {
      const api = { frontendApi, origin: frontendApi };
      expect(invitationLinkOrigin(prefix + path, api)).toBeUndefined();
      expect(invitationRedirectUrl(prefix + path, api)).toBeUndefined();
    },
  );

  it.each([
    { frontendApi },
    { domain: "auth.example.com" },
    { publishableKey: encodePublishableKey(frontendApi) },
  ])("routes only the configured API's invitation through its proxy (%#)", (api) => {
    expect(invitationRedirectUrl(accept, api)).toBe(accept);
    for (const proxyUrl of [origin, origin + "/__orbit/", "/__orbit"]) {
      const config = { ...api, proxyUrl, origin };
      const proxied = (proxyUrl === origin ? origin : origin + "/__orbit") + path + query;
      expect(invitationRedirectUrl(accept, config)).toBe(proxied);
      expect(invitationRedirectUrl(proxied, config)).toBe(proxied);
    }
  });

  it("matches the full canonical API path from the publishable key", () => {
    const base = frontendApi + "/__orbit";
    const api = { publishableKey: encodePublishableKey(base) };
    const link = base + path + query;
    expect(invitationRedirectUrl(link, api)).toBe(link);
    expect(invitationRedirectUrl(link, { ...api, proxyUrl: "/proxy", origin })).toBe(origin + "/proxy" + path + query);
    expect(invitationRedirectUrl(accept, api)).toBeUndefined();
    expect(invitationRedirectUrl(frontendApi + "/other" + path, api)).toBeUndefined();
  });

  it.each([
    "https://other.example.com" + path,
    "https://other.example.com/__orbit" + path,
    frontendApi + "/__orbit" + path,
    origin + path,
    origin + "/other" + path,
    frontendApi + path + "/other",
    frontendApi + "/other/.." + path,
    "https://user:pass@auth.example.com" + path,
    "https://user@app.example.com/__orbit" + path,
    "https://auth.example.com\t" + path,
    frontendApi + path + "?ticket=x\n",
    frontendApi + "\\" + path,
    "//auth.example.com" + path,
  ])("refuses %j", (url) => {
    expect(invitationRedirectUrl(url, { frontendApi, proxyUrl: "/__orbit", origin })).toBeUndefined();
  });

  it.each(["//elsewhere.example.com", "ftp://example.com", "https://user@app.example.com", "/__orbit\n"])(
    "rejects malformed proxy configuration %j", (proxyUrl) => {
      expect(invitationRedirectUrl(accept, { frontendApi, proxyUrl, origin })).toBeUndefined();
    },
  );

  it("does not bypass a relative proxy when the current origin is unknown", () => {
    expect(invitationRedirectUrl(accept, { frontendApi, proxyUrl: "/__orbit" })).toBeUndefined();
  });
});
