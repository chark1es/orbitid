import { describe, expect, it } from "vitest";
import { routerPath } from "./account-sign-in";

describe("routerPath", () => {
  const base = "https://orbit.example/sign-in?redirect_url=x";

  it("routes dashboard pages through the router", () => {
    expect(routerPath("/login", base)).toBe("/login");
    expect(routerPath("https://orbit.example/users?q=a#top", base)).toBe("/users?q=a#top");
  });

  it("leaves server routes and other origins to a full page load", () => {
    expect(routerPath("https://orbit.example/oauth/authorize?client_id=oa", base)).toBeNull();
    expect(routerPath("/oauth/device", base)).toBeNull();
    expect(routerPath("/v1/client", base)).toBeNull();
    expect(routerPath("http://127.0.0.1:47812/auth/callback?code=c", base)).toBeNull();
  });

  it("keeps the consent page in the router", () => {
    expect(routerPath("/oauth-consent?client_id=oa", base)).toBe("/oauth-consent?client_id=oa");
  });
});
