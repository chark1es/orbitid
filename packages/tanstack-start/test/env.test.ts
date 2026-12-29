import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodePublishableKey } from "@orbitid/shared";
import {
  buildAuthUrl,
  getPublicEnv,
  resolveApiUrl,
} from "../src/public-env";
import { getServerEnv, parseAuthorizedParties, resolveJwksUrl } from "../src/env";

const originalEnv = { ...process.env };

beforeEach(() => {
  // The developer's own settings must not decide what the defaults are.
  for (const name of Object.keys(process.env)) if (/^(VITE_)?ORBITID_/.test(name)) delete process.env[name];
});

afterEach(() => {
  process.env = { ...originalEnv };
});

describe("env resolution", () => {
  it("derives the API URL from the publishable key", () => {
    const key = encodePublishableKey("https://auth.acme.dev");
    expect(resolveApiUrl({ publishableKey: key })).toBe("https://auth.acme.dev");
    expect(getPublicEnv({ publishableKey: key }).apiUrl).toBe("https://auth.acme.dev");
  });

  it("prefers VITE_ORBITID_API_URL over the key", () => {
    const key = encodePublishableKey("https://auth.acme.dev");
    process.env.VITE_ORBITID_API_URL = "http://localhost:4000/";
    expect(resolveApiUrl({ publishableKey: key })).toBe("http://localhost:4000");
  });

  it("falls back to localhost without any configuration", () => {
    expect(resolveApiUrl({ publishableKey: undefined })).toBe("http://localhost:4000");
  });

  it("builds the JWKS URL", () => {
    expect(resolveJwksUrl("https://auth.acme.dev")).toBe("https://auth.acme.dev/.well-known/jwks.json");
    expect(resolveJwksUrl("https://auth.acme.dev/.well-known/jwks.json")).toBe(
      "https://auth.acme.dev/.well-known/jwks.json",
    );
  });

  it("parses comma-separated authorized parties", () => {
    expect(parseAuthorizedParties("https://a.test, https://b.test/")).toEqual([
      "https://a.test",
      "https://b.test",
    ]);
    expect(parseAuthorizedParties("")).toBeUndefined();
    expect(parseAuthorizedParties(["https://a.test"])).toEqual(["https://a.test"]);
  });

  it("merges overrides into the server env", () => {
    const env = getServerEnv({
      publishableKey: encodePublishableKey("https://auth.test"),
      secretKey: "sk_test_123",
      jwtKey: "pem",
      signInUrl: "/login",
      signUpUrl: "/register",
    });
    expect(env.apiUrl).toBe("https://auth.test");
    expect(env.jwksUrl).toBe("https://auth.test/.well-known/jwks.json");
    expect(env.secretKey).toBe("sk_test_123");
    expect(env.jwtKey).toBe("pem");
    expect(env.signInUrl).toBe("/login");
    expect(env.signUpUrl).toBe("/register");
    expect(env.afterSignInUrl).toBe("/");
  });

  it("reads NEXT_PUBLIC defaults", () => {
    process.env.VITE_ORBITID_SIGN_IN_URL = "/signin";
    process.env.VITE_ORBITID_SIGN_UP_URL = "/signup";
    process.env.VITE_ORBITID_AFTER_SIGN_IN_URL = "/app";
    process.env.VITE_ORBITID_AFTER_SIGN_UP_URL = "/welcome";
    const env = getPublicEnv();
    expect(env.signInUrl).toBe("/signin");
    expect(env.signUpUrl).toBe("/signup");
    expect(env.afterSignInUrl).toBe("/app");
    expect(env.afterSignUpUrl).toBe("/welcome");
  });
});

describe("buildAuthUrl", () => {
  it("adds redirect_url to relative URLs", () => {
    expect(buildAuthUrl("/sign-in", "https://app.test/dashboard")).toBe(
      `/sign-in?redirect_url=${encodeURIComponent("https://app.test/dashboard")}`,
    );
  });

  it("adds redirect_url to absolute URLs and keeps hashes", () => {
    expect(buildAuthUrl("https://app.test/sign-in", "/dashboard")).toBe(
      `https://app.test/sign-in?redirect_url=${encodeURIComponent("/dashboard")}`,
    );
    expect(buildAuthUrl("/sign-in#hash", "/dashboard")).toBe(
      `/sign-in?redirect_url=${encodeURIComponent("/dashboard")}#hash`,
    );
  });

  it("returns the URL untouched without a return target", () => {
    expect(buildAuthUrl("/sign-in")).toBe("/sign-in");
  });
});

describe("Start environment boundaries", () => {
  it("uses runtime server overrides for backend calls and JWKS while keeping the public handshake origin", () => {
    process.env.VITE_ORBITID_PUBLISHABLE_KEY = encodePublishableKey("https://issuer.test");
    process.env.VITE_ORBITID_API_URL = "https://public.test/";
    process.env.ORBITID_API_URL = "https://backend.internal/";
    process.env.ORBITID_SECRET_KEY = "sk_test_secret";
    process.env.ORBITID_AUTHORIZED_PARTIES = "https://app.test/, https://admin.test";
    expect(getServerEnv()).toMatchObject({
      apiUrl: "https://backend.internal",
      jwksUrl: "https://backend.internal/.well-known/jwks.json",
      frontendApiUrl: "https://public.test",
      issuer: "https://issuer.test",
      authorizedParties: ["https://app.test", "https://admin.test"],
    });
    expect(getPublicEnv().apiUrl).toBe("https://public.test");
    expect(getPublicEnv()).not.toHaveProperty("secretKey");
    expect(getPublicEnv()).not.toHaveProperty("authorizedParties");
  });
});
