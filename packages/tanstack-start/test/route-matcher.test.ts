import { describe, expect, it } from "vitest";
import { compileRoutePattern, createRouteMatcher } from "../src/route-matcher";

const request = (url: string) => ({ url: `https://app.test${url}` });

describe("compileRoutePattern", () => {
  it("supports inline groups", () => {
    const matcher = createRouteMatcher(["/dashboard(.*)"]);
    expect(matcher(request("/dashboard"))).toBe(true);
    expect(matcher(request("/dashboard/settings"))).toBe(true);
    expect(matcher(request("/dashboard/settings/org"))).toBe(true);
    expect(matcher(request("/other"))).toBe(false);
  });

  it("supports :param segments", () => {
    const matcher = createRouteMatcher(["/api/:id"]);
    expect(matcher(request("/api/123"))).toBe(true);
    expect(matcher(request("/api/123/extra"))).toBe(false);
    expect(matcher(request("/api"))).toBe(false);
  });

  it("supports :param* catch-all including the bare prefix", () => {
    const matcher = createRouteMatcher(["/api/:path*"]);
    expect(matcher(request("/api"))).toBe(true);
    expect(matcher(request("/api/users/1"))).toBe(true);
    expect(matcher(request("/apix"))).toBe(false);
  });

  it("supports :param+ requiring at least one segment", () => {
    const matcher = createRouteMatcher(["/docs/:path+"]);
    expect(matcher(request("/docs"))).toBe(false);
    expect(matcher(request("/docs/intro"))).toBe(true);
  });

  it("matches single- and double-star globs", () => {
    expect(createRouteMatcher(["/files/*.png"])(request("/files/logo.png"))).toBe(true);
    expect(createRouteMatcher(["/files/*.png"])(request("/files/nested/logo.png"))).toBe(false);
    expect(createRouteMatcher(["/admin/**"])(request("/admin/a/b"))).toBe(true);
    expect(createRouteMatcher(["/admin/**"])(request("/admin"))).toBe(false);
  });

  it("escapes dots", () => {
    expect(compileRoutePattern("/a.b").test("/a.b")).toBe(true);
    expect(compileRoutePattern("/a.b").test("/axb")).toBe(false);
  });
});

describe("createRouteMatcher", () => {
  it("accepts a single string, a RegExp, or a predicate", () => {
    expect(createRouteMatcher("/private")(request("/private"))).toBe(true);
    expect(createRouteMatcher(/^\/admin(\/|$)/)(request("/admin/users"))).toBe(true);
    expect(createRouteMatcher((req) => req.url.includes("token"))(request("/reset?token=1"))).toBe(true);
  });

  it.each(["/private", "/PRIVATE", "/private/", "/private//", "/%70rivate", "/%50RIVATE", "/priv%61te?x=1"])(
    "matches %s, which the router opens as /private",
    (path) => {
      for (const pattern of ["/private", "/private/", "/private(.*)", "/private/:path*", /^\/private(\/|$)/i]) {
        expect(createRouteMatcher(pattern)(request(path)), String(pattern)).toBe(true);
      }
    },
  );

  it("keeps matching when a later segment holds line breaks or malformed escapes", () => {
    for (const rest of ["%0A", "%E2%80%A8", "%FF", "%2F", "%25", "%5C"]) {
      expect(createRouteMatcher("/private(.*)")(request(`/%70rivate/${rest}`)), rest).toBe(true);
    }
  });

  it("leaves encoded separators alone and matches readable non-ASCII patterns", () => {
    expect(createRouteMatcher("/a/b")(request("/a%2Fb"))).toBe(false);
    expect(createRouteMatcher("/caf\u00e9")(request("/caf%C3%A9"))).toBe(true);
    expect(createRouteMatcher("/caf%C3%A9")(request("/caf%C3%A9"))).toBe(true);
    expect(createRouteMatcher("/")(request("/"))).toBe(true);
    expect(createRouteMatcher("/")(request("/private"))).toBe(false);
  });

  it("ORs arrays and ignores the query string", () => {
    const matcher = createRouteMatcher(["/dashboard(.*)", /^\/account$/]);
    expect(matcher(request("/account?tab=security"))).toBe(true);
    expect(matcher(request("/dashboard?tab=billing"))).toBe(true);
    expect(matcher(request("/pricing"))).toBe(false);
  });

  it("uses Start pathname when provided", () => {
    const matcher = createRouteMatcher(["/dashboard(.*)"]);
    expect(matcher({ url: "https://app.test/ignored", pathname: "/dashboard" })).toBe(true);
  });
});
