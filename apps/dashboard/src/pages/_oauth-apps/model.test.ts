import { expect, it } from "vitest";
import { EMPTY_FORM, isRedirectUri } from "./model";

it("starts with S256 and OIDC UserInfo for web applications", () => {
  expect(EMPTY_FORM).toMatchObject({ applicationType: "web", pkceRequired: true, requireOpenid: true });
});

it("reserves reverse-domain schemes for native apps and preserves unclassified registrations", () => {
  expect(isRedirectUri("com.example.app:/callback", "native")).toBe(true);
  expect(isRedirectUri("com.example.app:/callback", "web")).toBe(false);
  expect(isRedirectUri("myapp://callback", "native")).toBe(false);
  expect(isRedirectUri("myapp://callback")).toBe(false);
  expect(isRedirectUri("myapp://callback", undefined, ["myapp://callback"])).toBe(true);
  expect(isRedirectUri("myapp://new", undefined, ["myapp://callback"])).toBe(false);
  expect(isRedirectUri("com.-example:/callback", "native")).toBe(false);
  expect(isRedirectUri("com.example-:/callback", "native")).toBe(false);
  expect(isRedirectUri(`com.${"a".repeat(64)}:/callback`, "native")).toBe(false);
  expect(isRedirectUri("http://example.org/callback", "web")).toBe(false);
});
