import { describe, expect, it } from "vitest";
import { defaultInstanceSettings, instanceSettingsSchema } from "./config";

describe("instance settings", () => {
  it("fills nested defaults while keeping explicit overrides", () => {
    const settings = instanceSettingsSchema.parse({
      application: { name: "Example", developmentMode: false, allowedOrigins: [] },
      signUp: { mode: "waitlist" },
    });
    expect(settings.application).toMatchObject({
      name: "Example", developmentMode: false, allowedOrigins: [], logoUrl: null,
    });
    expect(settings.signUp).toMatchObject({ mode: "waitlist", legalConsentRequired: false });
    expect(settings.attributes.emailAddress.verifications).toEqual(["email_code"]);
    expect(settings.branding.theme).toBe("system");
  });

  it("creates independent defaults for each instance", () => {
    const first = defaultInstanceSettings();
    first.application.allowedOrigins.push("https://example.test");
    first.attributes.emailAddress.verifications.length = 0;
    const next = defaultInstanceSettings();
    expect(next.application.allowedOrigins).not.toContain("https://example.test");
    expect(next.attributes.emailAddress.verifications).toEqual(["email_code"]);
  });

  it.each([
    { signUp: { mode: "other" } },
    { password: { minLength: 0 } },
    { email: { codeLength: 3 } },
    { email: { codeLength: 11 } },
    { email: { codeLength: 5.5 } },
    { application: { allowedOrigins: "example.test" } },
    { branding: { theme: "night" } },
  ])("rejects invalid settings %j", (input) => {
    expect(instanceSettingsSchema.safeParse(input).success).toBe(false);
  });
});
