import { TestRouter } from "../test/router";
import { useLocation } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { setApiUrl } from "../lib/api";
import { getRouter } from "../router";
import { oauthReturnUrl } from "./_login/hosted-layout";

// The SDK forms talk to the Frontend API; their own package tests cover them. Here they show what they were given.
vi.mock("./_login/account-sign-in", () => ({
  prepareAccountSignIn: () => {},
  default: ({ redirectUrl, identifier, fresh }: { redirectUrl?: string; identifier?: string; fresh?: boolean }) => (
    <div
      data-testid="sign-in-form"
      data-redirect-url={redirectUrl ?? ""}
      data-identifier={identifier ?? ""}
      data-fresh={String(!!fresh)}
    />
  ),
  AccountConsent: () => <div data-testid="consent-form" />,
}));

const ORIGIN = window.location.origin;
const AUTHORIZE = `${ORIGIN}/oauth/authorize?response_type=code&client_id=oa_test&redirect_uri=${encodeURIComponent("http://127.0.0.1:47812/auth/callback")}&state=s`;

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

/** A browser with a console session open, the case that used to land in the dashboard. */
function mockApi(consoleOpen: boolean) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/v1/operator_sessions/status")) {
      return json({
        object: "operator_status",
        operator_session: consoleOpen ? { object: "operator_session", id: "osess", expires_at: Date.now() + 60_000, user_id: "user_1" } : null,
        user: null,
        setup_required: false,
      });
    }
    if (url.endsWith("/health")) return json({ status: "ok", publishable_key: "pk_test_demo" });
    return json({ data: [], total_count: 0 });
  });
}

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname}</output>;
}

function renderAt(entry: string) {
  return render(
    <TestRouter dashboard={getRouter} initialEntries={[entry]}><Where /></TestRouter>,
  );
}

afterEach(() => vi.restoreAllMocks());

describe("hosted sign-in", () => {
  it.each([false, true])("hands redirect_url to the sign-in form (console open: %s)", async (consoleOpen) => {
    mockApi(consoleOpen);
    renderAt(`/sign-in?redirect_url=${encodeURIComponent(AUTHORIZE)}&login_hint=ada%40example.com`);
    const form = await screen.findByTestId("sign-in-form");
    expect(form.dataset.redirectUrl).toBe(AUTHORIZE);
    expect(form.dataset.identifier).toBe("ada@example.com");
    expect(form.dataset.fresh).toBe("false");
    expect(screen.getByTestId("where").textContent).toBe("/sign-in");
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("passes on the server's request for a fresh sign-in", async () => {
    mockApi(false);
    renderAt(`/sign-in?redirect_url=${encodeURIComponent(AUTHORIZE)}&fresh=1`);
    expect((await screen.findByTestId("sign-in-form")).dataset.fresh).toBe("true");
  });

  it("sends a visitor without a usable redirect_url to the console sign-in", async () => {
    mockApi(false);
    renderAt(`/sign-in?redirect_url=${encodeURIComponent("/users")}`);
    expect((await screen.findByTestId("where")).textContent).toBe("/login");
  });

  it("serves the OAuth consent screen without a console session", async () => {
    mockApi(false);
    renderAt(`/oauth-consent?client_id=oa_test&redirect_url=${encodeURIComponent(AUTHORIZE)}`);
    expect(await screen.findByTestId("consent-form")).toBeTruthy();
    expect(screen.getByTestId("where").textContent).toBe("/oauth-consent");
  });
});

describe("oauthReturnUrl", () => {
  const origin = "https://orbit.example";
  it("comes back to an organization invitation link on this instance", () => {
    setApiUrl(origin);
    const link = "https://orbit.example/v1/client/organization_invitations/accept?ticket=t";
    expect(oauthReturnUrl(link, origin)).toBe(link);
    expect(oauthReturnUrl(link + "&signed_in=1", origin)).toBe(link + "&signed_in=1");
    expect(oauthReturnUrl(link.replace("/v1/", "/__orbit/v1/"), origin)).toBeNull();
    expect(oauthReturnUrl(link.replace("orbit.example", "evil.example"), origin)).toBeNull();
  });
  it("accepts only the configured invitation path on the hosted origin", () => {
    const hosted = "https://id.example.com";
    const api = hosted + "/issuer";
    setApiUrl(api);
    const path = "/v1/client/organization_invitations/accept?ticket=t&signed_in=1";
    expect(oauthReturnUrl(api + path, hosted)).toBe(api + path);
    expect(oauthReturnUrl("/issuer" + path, hosted)).toBe(api + path);
    expect(oauthReturnUrl("/other/../issuer" + path, hosted)).toBeNull();
    expect(oauthReturnUrl("//id.example.com/issuer" + path, hosted)).toBeNull();
    expect(oauthReturnUrl(hosted + path, hosted)).toBeNull();
    expect(oauthReturnUrl(hosted + "/other" + path, hosted)).toBeNull();
    expect(oauthReturnUrl(api + "/other/.." + path, hosted)).toBeNull();
    expect(oauthReturnUrl(api + "/v1/client", hosted)).toBeNull();
    expect(oauthReturnUrl("https://evil.example/issuer" + path, hosted)).toBeNull();
    expect(oauthReturnUrl(api + path, "https://app.example.com")).toBeNull();
  });
  it("keeps authorize requests and the device page on this instance", () => {
    expect(oauthReturnUrl("https://orbit.example/oauth/authorize?x=1", origin)).toBe("https://orbit.example/oauth/authorize?x=1");
    expect(oauthReturnUrl("/oauth/device?user_code=AB", origin)).toBe("https://orbit.example/oauth/device?user_code=AB");
  });
  it.each([
    null,
    "",
    "https://evil.example/oauth/authorize",
    "//evil.example/oauth/authorize",
    "/\\evil.example/oauth/authorize",
    "javascript:alert(1)",
    "https://orbit.example.evil/oauth/authorize",
    "https://orbit.example@evil.example/oauth/authorize",
    // On this instance, but not something the server sends here: following it would only be someone else's link.
    "/",
    "/users",
    "/login",
    "/oauth/authorize/../../users",
  ])(
    "refuses %s",
    (value) => {
      expect(oauthReturnUrl(value, origin)).toBeNull();
    },
  );
});
