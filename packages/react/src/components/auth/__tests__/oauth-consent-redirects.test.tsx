import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { OAuthConsent } from "../index";
import { renderAuth, setupAuth } from "./fake-auth";

/** How the consent screen follows the server's answer to a decision, and how it recovers when the page comes back. */

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

const consentInfo = { application: { client_id: "oa_1", name: "Acme", logo_url: null }, scopes: [{ scope: "openid", description: null }] };

/** Answers `/oauth/consent_info` with the app, and the decision with `redirect`. */
function answerWith(redirect: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) =>
      jsonResponse({ response: String(input).includes("/oauth/consent_info") ? consentInfo : { redirect_url: redirect } }),
    ),
  );
}

const realLocation = window.location;

/** Replaces `window.location.assign`, which jsdom cannot follow. */
function stubAssign(assign: (url: string) => void = () => {}) {
  const spy = vi.fn(assign);
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...realLocation, assign: spy, origin: realLocation.origin, search: realLocation.search },
  });
  return spy;
}

/** Waits for the button to be enabled first: a click on a disabled button is dropped. */
async function clickDecision(name: "Allow" | "Cancel") {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false), { timeout: 5000 });
  fireEvent.click(button);
}

const allowButton = () => screen.getByRole("button", { name: "Allow" }) as HTMLButtonElement;

/** What the browser fires when Back restores the page from its cache. */
function restoreFromCache() {
  const restored = new Event("pageshow") as PageTransitionEvent;
  Object.defineProperty(restored, "persisted", { value: true });
  window.dispatchEvent(restored);
}

describe("OAuthConsent redirects", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
    window.history.pushState({}, "", "/");
  });

  it.each([
    ["a native app's own scheme", "myapp://callback?code=c_1&state=xyz", true],
    ["a page on this site, as a full page load", `${realLocation.origin}/api/oauth/callback?code=c_1&state=xyz`, false],
    ["another site", "https://app.example.com/callback?code=c_1&state=xyz", false],
  ])("hands the answer to %s through the browser, not the SDK router", async (_label, redirect, native) => {
    const assign = stubAssign();
    answerWith(redirect);
    const harness = setupAuth();
    renderAuth(
      <OAuthConsent clientId="oa_1" scope="openid" redirectUri="myapp://callback" frontendApiUrl="https://auth.example.com" />,
      harness,
    );
    await clickDecision("Allow");
    await waitFor(() => expect(assign).toHaveBeenCalledWith(redirect));
    expect(harness.instance.navigations).toEqual([]);
    if (native) {
      // The browser may not open the app without a click of its own, so the answer stays one click away.
      const link = await screen.findByRole("link", { name: "Return to app" });
      expect(link.getAttribute("href")).toBe(redirect);
      expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    } else {
      // The page is on its way out: the buttons stay disabled until it goes.
      expect(allowButton().disabled).toBe(true);
    }
  });

  it.each(["javascript:alert(1)", " javascript:alert(1)", " //evil.example.net/callback", "/\\evil.example.net/callback", "//evil.example.net/callback"])(
    "never follows %s from the server",
    async (redirect) => {
      const assign = stubAssign();
      answerWith(redirect);
      const harness = setupAuth();
      renderAuth(<OAuthConsent clientId="oa_1" scope="openid" redirectUri="https://app.example.com/callback" />, harness);
      await clickDecision("Allow");
      expect(await screen.findByText("Something went wrong. Please try again.")).toBeTruthy();
      expect(assign).not.toHaveBeenCalled();
      expect(harness.instance.navigations).toEqual([]);
    },
  );

  it("lets the visitor try again when the browser refuses to leave the page", async () => {
    const assign = stubAssign(() => {
      throw new DOMException("Navigation blocked", "SecurityError");
    });
    answerWith("https://app.example.com/callback?code=c_1");
    renderAuth(<OAuthConsent clientId="oa_1" scope="openid" redirectUri="https://app.example.com/callback" />, setupAuth());
    await clickDecision("Allow");
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(allowButton().disabled).toBe(false));
  });

  it("lets the visitor decide again when Back restores the page from the browser's cache", async () => {
    const assign = stubAssign();
    answerWith("https://app.example.com/callback?code=c_1");
    renderAuth(<OAuthConsent clientId="oa_1" scope="openid" redirectUri="https://app.example.com/callback" />, setupAuth());
    await clickDecision("Allow");
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(allowButton().disabled).toBe(true);
    restoreFromCache();
    await waitFor(() => expect(allowButton().disabled).toBe(false));
  });

  it("offers the decision again, not a spent hand-off, when Back restores the page after opening the app", async () => {
    stubAssign();
    answerWith("myapp://callback?code=c_1");
    renderAuth(<OAuthConsent clientId="oa_1" scope="openid" redirectUri="myapp://callback" />, setupAuth());
    await clickDecision("Allow");
    await screen.findByRole("link", { name: "Return to app" });
    restoreFromCache();
    await waitFor(() => expect(screen.queryByRole("link", { name: "Return to app" })).toBeNull());
    expect(allowButton().disabled).toBe(false);
  });

  it("lets the visitor decide again when Back restores the page after \"Not you?\"", async () => {
    const authorize = "https://auth.example.com/oauth/authorize?client_id=oa_1&redirect_uri=https%3A%2F%2Fapp.example.com%2Fcallback&scope=openid";
    window.history.pushState({}, "", `/oauth-consent?client_id=oa_1&scope=openid&redirect_url=${encodeURIComponent(authorize)}`);
    const assign = stubAssign();
    answerWith("https://app.example.com/callback?code=c_1");
    renderAuth(<OAuthConsent frontendApiUrl="https://auth.example.com" />, setupAuth());
    fireEvent.click(await screen.findByRole("button", { name: "Not you?" }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(allowButton().disabled).toBe(true);
    restoreFromCache();
    await waitFor(() => expect(allowButton().disabled).toBe(false));
  });
});
