import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { encodePublishableKey } from "@orbitid/shared";
import { SignIn as SignInResource } from "@orbitid/js";
import { renderWithProvider } from "../../../__tests__/helpers";
import { SignIn, SignUp } from "../index";
import { resetStepTransitions } from "../_shared/use-step";
import { accept, active, empty, loadSdk, origin, session } from "./auth-sdk";

afterEach(() => {
  resetStepTransitions();
  window.history.replaceState(null, "", "/");
});

it.each(["expired", "new"])("reconciles a completed email-link sign-up's missing session (%s)", async (outcome) => {
  const sign_up = {
    id: "sua_1", status: "missing_requirements", unverified_fields: ["email_address"],
    abandon_at: Date.now() + 600_000,
    verifications: { email_address: { strategy: "email_link", status: "unverified", expire_at: Date.now() + 600_000 } },
  };
  const client = vi.fn((): object => outcome === "new" ? active : empty)
    .mockReturnValueOnce({ ...empty, sign_up }).mockReturnValueOnce(empty);
  const { sdk, instance, navigate } = await loadSdk(client);
  const activate = vi.spyOn(sdk, "setActive");
  renderWithProvider(<SignUp routing="virtual" forceRedirectUrl="/welcome" />, { instance });
  const check = await screen.findByRole("button", { name: /already clicked/ });
  await act(async () => void fireEvent.click(check));
  expect(client).toHaveBeenCalledTimes(3);
  expect(activate).toHaveBeenNthCalledWith(1, { session: session.id });
  if (outcome === "expired") {
    await act(async () => void fireEvent.focus(window));
    expect(activate).toHaveBeenCalledOnce();
    expect(client).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("button", { name: /Try again|already clicked/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(navigate).not.toHaveBeenCalled();
  } else {
    expect(activate).toHaveBeenNthCalledWith(2, { session: expect.objectContaining({ id: session.id }) });
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/welcome", { replace: true });
  }
});

it.each(["custom callback", "direct link"])("automatically accepts a verified sign-in invitation via %s", async (entry) => {
  const query = `redirect_url=${encodeURIComponent(accept)}&__orbit_status=verified&__orbit_attempt=sia_1`;
  const path = entry === "custom callback" ? "/callback" : "/sign-in";
  window.history.replaceState(null, "", `${path}?${query}&__orbit_ticket=inv`);
  const { sdk, navigate, instance } = await loadSdk(() => active);
  const create = vi.spyOn(SignInResource.prototype, "create");
  if (entry === "custom callback") {
    await sdk.handleRedirectCallback();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(`/sign-in?${query}`, { replace: true });
    window.history.replaceState(null, "", navigate.mock.calls[0][0]);
    navigate.mockClear();
  }
  await act(async () => { renderWithProvider(<SignIn />, { instance }); });
  expect(create).not.toHaveBeenCalled();
  expect(navigate).toHaveBeenCalledExactlyOnceWith(accept, { replace: true });
});

for (const Form of [SignIn, SignUp]) {
  it.each([
    { frontendApi: origin, proxyUrl: window.location.origin },
    { publishableKey: encodePublishableKey(origin), proxyUrl: "/__orbit" },
  ])(`accepts a completed ${Form === SignIn ? "sign-in" : "sign-up"} invitation via $proxyUrl`, async (options) => {
    const target = accept + "&redirect_url=%2Fwelcome";
    const path = Form === SignIn ? "/sign-in?" : "/sign-up?__orbit_ticket=inv&";
    window.history.replaceState(null, "", path + "__orbit_status=complete&redirect_url=" + encodeURIComponent(target));
    const { instance, navigate } = await loadSdk(() => active, undefined, {}, options);
    await act(async () => { renderWithProvider(<Form fallbackRedirectUrl="/home" />, { instance }); });
    const proxy = new URL(options.proxyUrl, window.location.origin).href.replace(/\/$/, "");
    expect(navigate).toHaveBeenCalledExactlyOnceWith(target.replace(origin, proxy), { replace: true });
  });
}

it.each(["/__orbit", "/issuer"])("starts fresh for a same-origin invitation through %s", async (prefix) => {
  const frontendApi = window.location.origin + "/issuer";
  const proxyUrl = window.location.origin + "/__orbit";
  const target = accept.replace(origin, window.location.origin + prefix);
  window.history.replaceState(null, "", "/app/sign-in?redirect_url=" + encodeURIComponent(target));
  const sign_in = {
    id: "sia_old", status: "needs_new_password", identifier: "other@example.com", abandon_at: Date.now() + 600_000,
  };
  const { instance } = await loadSdk(() => ({ ...empty, sign_in }), undefined, {}, { frontendApi, proxyUrl });
  renderWithProvider(<SignIn />, { instance });
  expect(screen.getByLabelText(/Email address/)).toHaveValue("");
  expect(screen.queryByLabelText(/^New password/)).toBeNull();
});

const longAccept = `${accept}&redirect_url=${encodeURIComponent("https://app.example.com/")}`.padEnd(2018, "x");

it.each(["long invitation", "external fallback"])("reaches password without sending the %s to discovery", async (destination) => {
  if (destination === "long invitation") {
    window.history.replaceState(null, "", `/login?redirect_url=${encodeURIComponent(longAccept)}`);
    expect(longAccept.length).toBeLessThanOrEqual(2048);
    expect(window.location.href.length).toBeGreaterThan(2050);
  }
  const identifier = "member@example.com";
  const sign_in = {
    id: "sia_1", identifier, status: "needs_first_factor", abandon_at: Date.now() + 600_000,
    supported_first_factors: [{ strategy: "password" }],
  };
  const signIn = vi.fn(() => Response.json({ response: sign_in, client: { ...empty, sign_in } }));
  const { instance } = await loadSdk(() => empty, signIn);
  renderWithProvider(<SignIn routing="virtual" fallbackRedirectUrl="https://other.example.com/home" />, { instance });
  fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: identifier } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Sign in" })));
  expect(signIn).toHaveBeenCalledExactlyOnceWith("/v1/client/sign_ins", { identifier });
  expect(screen.getByLabelText(/^Password/)).toBeEnabled();
});

const enterprise = {
  id: "sia_1", status: "needs_first_factor", abandon_at: Date.now() + 600_000,
  first_factor_verification: {
    strategy: "enterprise_sso", status: "unverified",
    external_verification_redirect_url: `${origin}/v1/client/enterprise/start?connection_id=ent_1`,
  },
};

it.each<{
  invitation: string;
  scenario: string;
  forceRedirectUrl?: string;
  options?: { frontendApi?: string; publishableKey?: string; proxyUrl: string };
}>([
  ...[accept, longAccept].flatMap((invitation) => {
    const length = invitation === accept ? "short" : "long";
    return [
      { invitation, scenario: `${length} invitation via a relative proxy`, options: { frontendApi: origin, proxyUrl: "/__orbit" } },
      { invitation, scenario: `${length} invitation via an absolute proxy`,
        options: { publishableKey: encodePublishableKey(origin), proxyUrl: "https://proxy.example.com/__orbit" } },
    ];
  }),
  { invitation: accept, forceRedirectUrl: undefined, scenario: "invitation" },
  { invitation: accept, forceRedirectUrl: "/forced", scenario: "forced destination" },
  { invitation: longAccept, forceRedirectUrl: undefined, scenario: "long invitation" },
])("follows enterprise discovery for $scenario", async ({ invitation, forceRedirectUrl, options }) => {
  window.history.replaceState(null, "", `/login?redirect_url=${encodeURIComponent(invitation)}`);
  const form = window.location.href;
  const identifier = "member@acme.test";
  const signIn = vi.fn((_path: string, body: object) => {
    const start = new URL(enterprise.first_factor_verification.external_verification_redirect_url);
    const id = "strategy" in body ? "sia_2" : "sia_1";
    start.searchParams.set("sign_in_id", id);
    start.searchParams.set("redirect_url", "redirect_url" in body ? String(body.redirect_url) : `${origin}/home`);
    if ("action_complete_redirect_url" in body) {
      start.searchParams.set("action_complete_redirect_url", String(body.action_complete_redirect_url));
    }
    const response = {
      ...enterprise, id, identifier, supported_first_factors: null,
      first_factor_verification: { ...enterprise.first_factor_verification, external_verification_redirect_url: start.href },
    };
    return Response.json({ response, client: { ...empty, sign_in: response } });
  });
  const { instance, navigate } = await loadSdk(() => empty, signIn, {}, options);
  const api = options ? new URL(options.proxyUrl, window.location.origin).href : origin;
  const destination = forceRedirectUrl ?? invitation.replace(origin, api);
  renderWithProvider(<SignIn path="/login" forceRedirectUrl={forceRedirectUrl} />, { instance });
  fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: identifier } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Sign in" })));
  expect(signIn).toHaveBeenCalledTimes(2);
  expect(signIn).toHaveBeenNthCalledWith(1, "/v1/client/sign_ins", { identifier });
  expect(signIn).toHaveBeenNthCalledWith(2, "/v1/client/sign_ins", {
    strategy: "enterprise_sso", identifier, action_complete_redirect_url: destination,
    redirect_url: invitation === longAccept ? `${window.location.origin}/login` : form,
  });
  expect(navigate).toHaveBeenCalledOnce();
  const start = new URL(navigate.mock.calls[0][0]);
  expect(start.origin + start.pathname).toBe(`${api}/v1/client/enterprise/start`);
  expect(start.searchParams.get("sign_in_id")).toBe("sia_2");
  expect(start.searchParams.get("redirect_url")).toBe(form);
  expect(start.searchParams.get("action_complete_redirect_url")).toBe(destination);
});

const oversizedAccept = `${accept}&redirect_url=${encodeURIComponent("https://app.example.com/explicit/".padEnd(1990, "x"))}`;
const explicitAccept = `${accept}&redirect_url=${encodeURIComponent("https://app.example.com/".padEnd(1840, "x"))}`;

for (const strategy of ["email_link", "oauth_google", "enterprise_sso"]) {
  it.each([
    // Stored destinations stay on the server. Older links can still include the full destination.
    { scenario: "stored destination", invitation: accept },
    { scenario: "override with redundant parameters", invitation: `${explicitAccept}&extra=${"x".repeat(128)}`, extra: "x".repeat(64) },
    { scenario: "wrapped destination", invitation: longAccept },
    { scenario: "explicit override", invitation: oversizedAccept },
    { scenario: "override with extra form parameters", invitation: oversizedAccept, extra: "x".repeat(2048) },
  ])(`keeps a long $scenario within the ${strategy} request limits`, async ({ invitation, extra }) => {
    const query = `redirect_url=${encodeURIComponent(invitation)}&__orbit_attempt=sia_1` + (extra ? `&extra=${extra}` : "");
    window.history.replaceState(null, "", `/sign-in/choose-strategy?${query}`);
    const sign_in = {
      id: "sia_1", status: "needs_first_factor", abandon_at: Date.now() + 600_000, identifier: "member@example.com",
      supported_first_factors: [{ strategy }],
    };
    const signIn = vi.fn((_path: string, _body: object) => Response.json({ response: strategy === "email_link" ? sign_in : enterprise }));
    const { instance, navigate } = await loadSdk(() => ({ ...empty, sign_in }), signIn);
    const first = renderWithProvider(<SignIn />, { instance });
    await act(async () => void fireEvent.click(screen.getByTestId(`strategy-${strategy}`)));
    expect(signIn).toHaveBeenCalledOnce();
    const body = signIn.mock.calls[0][1] as { redirect_url: string; action_complete_redirect_url?: string };
    expect(body.redirect_url.length).toBeLessThanOrEqual(strategy === "email_link" ? 8192 : 2048);
    const form = new URL(body.redirect_url);
    expect(form.pathname).toBe(strategy === "email_link" ? "/sign-in" : "/sign-in/choose-strategy");
    if (strategy === "enterprise_sso" && invitation !== accept) {
      const start = new URL(navigate.mock.calls[0][0]);
      const restored = new URL(start.searchParams.get("redirect_url")!);
      expect(restored.searchParams.get("redirect_url")).toBe(invitation);
      if (invitation.length > 2048) expect(start.searchParams.get("action_complete_redirect_url")).toBe(invitation);
    } else if (strategy === "oauth_google" && invitation !== accept) {
      expect(form.searchParams.has("redirect_url")).toBe(false);
    } else {
      expect(form.searchParams.get("redirect_url")).toBe(invitation);
    }
    if (strategy === "email_link") {
      expect(form.searchParams.get("extra")).toBe(extra ?? null);
      first.unmount();
      resetStepTransitions();
      form.searchParams.set("__orbit_status", "verified");
      form.searchParams.set("__orbit_attempt", sign_in.id);
      window.history.replaceState(null, "", form);
      const verified = await loadSdk(() => active);
      await act(async () => { renderWithProvider(<SignIn />, { instance: verified.instance }); });
      expect(verified.navigate).toHaveBeenCalledExactlyOnceWith(invitation, { replace: true });
    } else {
      expect(body.action_complete_redirect_url?.length).toBeLessThanOrEqual(8192);
      expect(body.action_complete_redirect_url).toBe(invitation);
    }
  });
}

it("starts enterprise SSO when selected alongside password", async () => {
  window.history.replaceState(null, "", `/sign-in/choose-strategy?redirect_url=${encodeURIComponent(accept)}&__orbit_attempt=sia_1`);
  const sign_in = {
    id: "sia_1", status: "needs_first_factor", abandon_at: Date.now() + 600_000, identifier: "member",
    supported_first_factors: [{ strategy: "password" }, { strategy: "enterprise_sso" }],
  };
  const signIn = vi.fn(() => Response.json({ response: enterprise, client: { ...empty, sign_in: enterprise } }));
  const { instance, navigate } = await loadSdk(() => ({ ...empty, sign_in }), signIn);
  renderWithProvider(<SignIn />, { instance });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Enterprise SSO" })));
  expect(signIn).toHaveBeenCalledExactlyOnceWith("/v1/client/sign_ins", {
    strategy: "enterprise_sso", identifier: "member", action_complete_redirect_url: accept,
    redirect_url: `${window.location.origin}/sign-in/choose-strategy?redirect_url=${encodeURIComponent(accept)}`,
  });
  expect(navigate.mock.calls.map(([to]) => to)).toEqual([enterprise.first_factor_verification.external_verification_redirect_url]);
});

it.each([
  ["path", "direct"], ["hash", "direct"], ["path", "chooser"], ["hash", "chooser"],
] as const)("restarts an invited sign-in after cancelling Google with %s routing (%s)", async (routing, retryFrom) => {
  const query = `?redirect_url=${encodeURIComponent(accept)}`;
  const step = (slug: string, search: string) => routing === "path" ? `/sign-in/${slug}${search}` : `/sign-in${search}#/${slug}`;
  window.history.replaceState(null, "", `/sign-in${query}`);
  const identifier = "member@example.com";
  const password = {
    id: "sia_1", status: "needs_first_factor", identifier, abandon_at: Date.now() + 600_000,
    supported_first_factors: [{ strategy: "password" }, { strategy: "oauth_google" }],
  };
  const oauth = {
    ...password, id: "sia_2", identifier: null,
    first_factor_verification: {
      strategy: "oauth_google", status: "unverified", external_verification_redirect_url: "https://accounts.google.com/",
    },
  };
  const create = vi.fn((_path: string, body: object) => {
    const response = "strategy" in body ? oauth : password;
    return Response.json({ response, client: { ...empty, sign_in: response } });
  });
  const push = (to: string) => {
    if (to.startsWith("/")) window.history.pushState(null, "", to);
  };
  const submitEmail = async (name: string | RegExp) => {
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: identifier } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name })));
  };
  const first = await loadSdk(() => empty, create);
  const view = renderWithProvider(<SignIn routing={routing} />, { instance: first.instance });
  await submitEmail("Sign in");
  fireEvent.click(screen.getByRole("button", { name: "Use another method" }));
  const target = step("choose-strategy", `${query}&__orbit_attempt=sia_1`);
  expect(first.navigate.mock.calls.at(-1)?.[0]).toBe(target);
  view.unmount();
  // A delayed router remounts before writing the attempt to the URL. A reload has only the URL.
  const pending = renderWithProvider(<SignIn routing={routing} />, { instance: first.instance });
  expect(screen.getByTestId("strategy-oauth_google")).toBeEnabled();
  pending.unmount();
  push(target);
  resetStepTransitions();
  const chooser = renderWithProvider(<SignIn routing={routing} />, { instance: first.instance });
  expect(screen.queryByLabelText(/Email address/)).toBeNull();
  await act(async () => void fireEvent.click(screen.getByTestId("strategy-oauth_google")));
  expect(first.navigate.mock.calls.at(-1)?.[0]).toBe(oauth.first_factor_verification.external_verification_redirect_url);
  const callback = new URL((create.mock.calls[1][1] as { redirect_url: string }).redirect_url);
  expect(callback.pathname + callback.search + callback.hash).toBe(step("choose-strategy", query));
  chooser.unmount();

  callback.searchParams.set("__orbit_error", "oauth_callback_error");
  callback.searchParams.set("__orbit_error_message", "access_denied");
  window.history.replaceState(null, "", callback);
  const cancelled = () => ({ ...empty, sign_in: oauth });
  resetStepTransitions();
  const returned = await loadSdk(cancelled);
  const callbackView = renderWithProvider(<SignIn routing={routing} />, { instance: returned.instance });
  expect(screen.getByRole("alert")).toHaveTextContent("Could not complete the OAuth flow");
  expect(screen.getByLabelText(/Email address/)).toHaveValue("");
  callbackView.unmount();

  // Reload the callback before retrying. Only the new identifier attempt can accept a password.
  resetStepTransitions();
  const retry = vi.fn((path: string) => {
    const fresh = { ...password, id: "sia_3" };
    if (path === "/v1/client/sign_ins/sia_3/attempt_first_factor") {
      return Response.json({ response: { ...fresh, status: "complete", created_session_id: session.id }, client: active });
    }
    return Response.json({ response: fresh, client: { ...empty, sign_in: fresh } });
  });
  const { instance, navigate, sdk } = await loadSdk(cancelled, retry);
  navigate.mockImplementation(push);
  const retryView = renderWithProvider(<SignIn routing={routing} />, { instance });
  expect(screen.getByRole("alert")).toHaveTextContent("Could not complete the OAuth flow");
  if (retryFrom === "chooser") {
    fireEvent.click(screen.getByRole("button", { name: "Use another method" }));
    expect(window.location.href).toBe(window.location.origin + step("choose-strategy", query));
    retryView.unmount();
    const remounted = renderWithProvider(<SignIn routing={routing} />, { instance });
    expect(screen.getByLabelText(/Email address/)).toHaveValue("");
    remounted.unmount();
    resetStepTransitions();
    renderWithProvider(<SignIn routing={routing} />, { instance });
  }
  await submitEmail(retryFrom === "chooser" ? /^Password/ : "Sign in");
  expect(retry).toHaveBeenCalledExactlyOnceWith("/v1/client/sign_ins", { identifier });
  expect(window.location.href).toBe(window.location.origin + step("factor-one", `${query}&__orbit_attempt=sia_3`));
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "correct horse" } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Continue" })));
  expect(retry).toHaveBeenLastCalledWith("/v1/client/sign_ins/sia_3/attempt_first_factor", {
    strategy: "password", password: "correct horse",
  });
  expect(sdk.session?.id).toBe(session.id);
  expect(navigate).toHaveBeenLastCalledWith(accept, { replace: true });
});

for (const routing of ["path", "hash"] as const) {
  it.each([
    { previous: "another account", action: "Use another method" },
    { previous: "another account", action: "Forgot password?" },
    { previous: "cancelled OAuth", action: "Use another method" },
  ])(`creates a fresh attempt for "$action" after $previous with ${routing} routing`, async ({ previous, action }) => {
    const cancelled = previous === "cancelled OAuth";
    const query = cancelled ? "__orbit_error=oauth_callback_error" : `redirect_url=${encodeURIComponent(accept)}`;
    window.history.replaceState(null, "", `/sign-in?${query}`);
    const identifier = "member@example.com";
    const fresh = {
      id: "sia_new", status: "needs_first_factor", identifier, abandon_at: Date.now() + 600_000,
      supported_first_factors: [{ strategy: "password" }],
    };
    const stale = {
      ...fresh, id: "sia_old", identifier: cancelled ? null : "other@example.com",
      first_factor_verification: cancelled ? { strategy: "oauth_google", status: "unverified" } : null,
    };
    const signIn = vi.fn(() => Response.json({ response: fresh, client: { ...empty, sign_in: fresh } }));
    const { instance, navigate } = await loadSdk(() => ({ ...empty, sign_in: stale }), signIn);
    navigate.mockImplementation((to) => window.history.pushState(null, "", to));
    const start = renderWithProvider(<SignIn routing={routing} />, { instance });
    fireEvent.click(screen.getByRole("button", { name: action }));
    start.unmount();
    renderWithProvider(<SignIn routing={routing} />, { instance });
    expect(screen.getByLabelText(/Email address/)).toHaveValue("");
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: identifier } });
    if (action === "Forgot password?") {
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send reset code" })));
      const strategy = "reset_password_email_code";
      expect(signIn).toHaveBeenNthCalledWith(1, "/v1/client/sign_ins", { identifier, strategy });
      expect(signIn).toHaveBeenNthCalledWith(2, "/v1/client/sign_ins/sia_new/prepare_first_factor", { strategy });
    } else {
      await act(async () => void fireEvent.click(screen.getByTestId("strategy-password")));
      expect(signIn).toHaveBeenCalledExactlyOnceWith("/v1/client/sign_ins", { identifier });
    }
  });
}
