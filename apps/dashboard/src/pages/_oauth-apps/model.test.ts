import { expect, it } from "vitest";
import { EMPTY_FORM, isRedirectUri } from "./model";

it("starts with S256 and OIDC UserInfo for web applications", () => {
  expect(EMPTY_FORM).toMatchObject({ applicationType: "web", pkceRequired: true, requireOpenid: true });
});

it("reserves reverse-domain schemes for native apps and preserves unclassified registrations", () => {
  expect(isRedirectUri("com.example.app:/callback", "native")).toBe(true);
  expect(isRedirectUri("com.example.app:/callback", "web")).toBe(false);
  expect(isRedirectUri("myapp://callback", "native")).toBe(false);
  expect(isRedirectUri("myapp://callback")).toBe(true);
  expect(isRedirectUri("http://example.org/callback", "web")).toBe(false);
});
