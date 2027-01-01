import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { renderWithProvider } from "../../../__tests__/helpers";
import { SignIn } from "../index";
import { resetStepTransitions } from "../_shared/use-step";
import { accept, active, empty, loadSdk, session } from "./auth-sdk";

const startAuthentication = vi.hoisted(() => vi.fn());
vi.mock("@simplewebauthn/browser", () => ({ startAuthentication }));

afterEach(() => {
  vi.unstubAllGlobals();
  resetStepTransitions();
  window.history.replaceState(null, "", "/");
});

it.each(["path", "hash"] as const)("switches from MFA to a new passkey attempt with %s routing", async (routing) => {
  const query = `?redirect_url=${encodeURIComponent(accept)}&__orbit_attempt=sia_1`;
  const step = (slug: string) => routing === "path" ? `/sign-in/${slug}${query}` : `/sign-in${query}#/${slug}`;
  window.history.replaceState(null, "", step("factor-two"));
  const abandon_at = Date.now() + 600_000;
  const sign_in = {
    id: "sia_1", status: "needs_second_factor", abandon_at,
    supported_first_factors: [{ strategy: "passkey" }], supported_second_factors: [{ strategy: "totp" }],
  };
  const created = { id: "sia_2", status: "needs_first_factor", abandon_at };
  const prepared = { ...created, first_factor_verification: { strategy: "passkey", nonce: "challenge" } };
  const signIn = vi.fn((path: string) => {
    if (path === "/v1/client/sign_ins/sia_2/attempt_first_factor") {
      return Response.json({ response: { ...created, status: "complete", created_session_id: session.id }, client: active });
    }
    const response = path === "/v1/client/sign_ins" ? created : prepared;
    return Response.json({ response, client: { ...empty, sign_in: response } });
  });
  const { instance, navigate, sdk } = await loadSdk(() => ({ ...empty, sign_in }), signIn);
  navigate.mockImplementation((to) => {
    if (to.startsWith("/")) window.history.pushState(null, "", to);
  });
  let promptUrl: URL | undefined;
  startAuthentication.mockImplementationOnce(async () => {
    promptUrl = new URL(window.location.href);
    return { id: "credential" };
  });
  renderWithProvider(<SignIn routing={routing} />, { instance });
  fireEvent.click(screen.getByRole("button", { name: "Use another method" }));
  const url = new URL(window.location.href);
  expect(url.pathname + url.search + url.hash).toBe(step("choose-strategy"));
  url.searchParams.set("extra", "keep");
  window.history.replaceState(null, "", url);
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Passkey/ })));
  expect(startAuthentication).toHaveBeenCalledOnce();
  expect(promptUrl?.pathname).toBe(url.pathname);
  expect(promptUrl?.hash).toBe(url.hash);
  expect(promptUrl?.searchParams.get("__orbit_attempt")).toBe("sia_2");
  expect(promptUrl?.searchParams.get("redirect_url")).toBe(accept);
  expect(promptUrl?.searchParams.get("extra")).toBe("keep");
  expect(signIn).toHaveBeenLastCalledWith("/v1/client/sign_ins/sia_2/attempt_first_factor", {
    strategy: "passkey", public_key_credential: { id: "credential" },
  });
  expect(sdk.session?.id).toBe(session.id);
  expect(navigate).toHaveBeenLastCalledWith(accept, { replace: true });
});

it.each(["mounted", "remounted", "new document", "later visit", "later hash visit", "delayed hash visit", "delayed path visit"])("prefills the invitee after cancelling a passkey switch from MFA (%s)", async (router) => {
  const query = `?redirect_url=${encodeURIComponent(accept)}`;
  const routing = router.endsWith("hash visit") ? "hash" : "path";
  const attempt = `${query}&__orbit_attempt=sia_1`;
  window.history.replaceState(null, "", routing === "hash" ? `/sign-in${attempt}#/factor-two` : `/sign-in/factor-two${attempt}`);
  const abandon_at = Date.now() + 600_000;
  const identifier = "member@example.com";
  const sign_in = {
    id: "sia_1", status: "needs_second_factor", identifier, abandon_at,
    supported_first_factors: [{ strategy: "password" }, { strategy: "passkey" }],
    supported_second_factors: [{ strategy: "totp" }],
  };
  const passkey = { id: "sia_2", status: "needs_first_factor", abandon_at, identifier: null };
  const password = { ...passkey, id: "sia_3", identifier, supported_first_factors: [{ strategy: "password" }] };
  const signIn = vi.fn((path: string, body: object) => {
    if (path === "/v1/client/sign_ins/sia_3/attempt_first_factor") {
      return Response.json({ response: { ...password, status: "complete", created_session_id: session.id }, client: active });
    }
    const response = path === "/v1/client/sign_ins/sia_2/prepare_first_factor"
      ? { ...passkey, first_factor_verification: { strategy: "passkey", nonce: "challenge" } }
      : "identifier" in body ? password : passkey;
    return Response.json({ response, client: { ...empty, sign_in: response } });
  });
  const { instance, navigate, sdk } = await loadSdk(() => ({ ...empty, sign_in }), signIn);
  navigate.mockImplementation((to) => {
    if (router.startsWith("delayed") && to === `/sign-in${query}`) return;
    if (to.startsWith("/")) window.history.pushState(null, "", to);
  });
  startAuthentication.mockRejectedValueOnce(new Error("Passkey cancelled"));
  const first = renderWithProvider(<SignIn routing={routing} />, { instance });
  fireEvent.click(screen.getByRole("button", { name: "Use another method" }));
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Passkey/ })));
  expect(startAuthentication).toHaveBeenCalledOnce();
  if (router.startsWith("delayed")) {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    if (routing === "path") {
      expect(window.location.pathname).toBe("/sign-in/choose-strategy");
      window.history.pushState(null, "", `/sign-in${query}`);
    }
  }
  expect(window.location.pathname + window.location.search).toBe(`/sign-in${query}`);
  if (router.endsWith("visit")) {
    if (router === "delayed hash visit") {
      expect(window.location.hash).toBe("#/choose-strategy");
      await act(async () => {
        const changed = new Promise((resolve) => window.addEventListener("hashchange", resolve, { once: true }));
        window.location.hash = "";
        await changed;
      });
    } else if (routing === "hash") fireEvent(window, new HashChangeEvent("hashchange"));
    expect(screen.getByLabelText(/Email address/)).toHaveValue(identifier);
    await new Promise(requestAnimationFrame);
    first.unmount();
    window.history.pushState(null, "", "/elsewhere");
    window.history.pushState(null, "", `/sign-in${query}`);
    renderWithProvider(<SignIn routing={routing} />, { instance });
    expect(screen.getByLabelText(/Email address/)).toHaveValue("");
    return;
  }
  if (router !== "mounted") {
    first.unmount();
    if (router === "new document") resetStepTransitions();
    const second = renderWithProvider(<StrictMode><SignIn /></StrictMode>, { instance });
    if (router === "new document") {
      expect(screen.getByLabelText(/Email address/)).toHaveValue(identifier);
      second.unmount();
      renderWithProvider(<SignIn />, { instance });
      expect(screen.getByLabelText(/Email address/)).toHaveValue("");
      return;
    }
  } else {
    expect(screen.getByRole("alert")).toBeInTheDocument();
  }
  expect(screen.getByLabelText(/Email address/)).toHaveValue(identifier);
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Sign in" })));
  expect(signIn).toHaveBeenLastCalledWith("/v1/client/sign_ins", { identifier });
  fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "correct horse" } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Continue" })));
  expect(signIn).toHaveBeenLastCalledWith("/v1/client/sign_ins/sia_3/attempt_first_factor", {
    strategy: "password", password: "correct horse",
  });
  expect(sdk.session?.id).toBe(session.id);
  expect(navigate).toHaveBeenLastCalledWith(accept, { replace: true });
});

function passkeyEnvironment(autofill: boolean) {
  return {
    user_settings: {
      attributes: { passkey: { enabled: true, used_for_first_factor: true } },
      passkey_settings: { allow_autofill: autofill, show_sign_in_button: true },
    },
  };
}

it("carries a successful passkey from the start screen into MFA", async () => {
  const query = `?redirect_url=${encodeURIComponent(accept)}`;
  window.history.replaceState(null, "", `/sign-in${query}`);
  const prepared = {
    id: "sia_1", status: "needs_first_factor", abandon_at: Date.now() + 600_000,
    first_factor_verification: { strategy: "passkey", nonce: "challenge" },
  };
  const signIn = vi.fn((path: string) => {
    const response = path.endsWith("/attempt_first_factor")
      ? { ...prepared, status: "needs_second_factor", supported_second_factors: [{ strategy: "totp" }] }
      : prepared;
    return Response.json({ response, client: { ...empty, sign_in: response } });
  });
  const { instance, navigate } = await loadSdk(() => empty, signIn, passkeyEnvironment(false));
  startAuthentication.mockResolvedValueOnce({ id: "credential" });
  renderWithProvider(<SignIn />, { instance });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Passkey/i })));
  expect(navigate.mock.calls.at(-1)?.[0]).toBe(`/sign-in/factor-two${query}&__orbit_attempt=sia_1`);
});

for (const routing of ["path", "hash", "virtual"] as const) {
  it.each(["autofill", "button"])(`identifies an invitee after cancelling passkey %s with ${routing} routing`, async (entry) => {
    const query = `?redirect_url=${encodeURIComponent(accept)}`;
    window.history.replaceState(null, "", `/sign-in${query}`);
    const autofill = entry === "autofill";
    vi.stubGlobal("PublicKeyCredential", Object.assign(() => {}, { isConditionalMediationAvailable: async () => true }));
    const environment = passkeyEnvironment(autofill);
    const abandon_at = Date.now() + 600_000;
    const identifier = "member@example.com";
    const passkey = {
      id: "sia_1", status: "needs_first_factor", abandon_at, identifier: null, supported_first_factors: null,
      first_factor_verification: { strategy: "passkey", status: "unverified" },
    };
    const prepared = { ...passkey, first_factor_verification: { ...passkey.first_factor_verification, nonce: "challenge" } };
    const identified = {
      id: "sia_2", status: "needs_first_factor", abandon_at, identifier,
      supported_first_factors: [{ strategy: "password" }, { strategy: "passkey" }],
    };
    const signIn = vi.fn((path: string, body: object) => {
      const response = path === "/v1/client/sign_ins" ? ("identifier" in body ? identified : passkey)
        : path === "/v1/client/sign_ins/sia_1/prepare_first_factor" ? prepared
        : path === "/v1/client/sign_ins/sia_2/attempt_first_factor" ? { ...identified, status: "needs_new_password" }
        : null;
      if (!response) return Response.json({ errors: [{ code: "client_state_invalid" }] }, { status: 400 });
      return Response.json({ response, client: { ...empty, sign_in: response } });
    });
    const first = await loadSdk(() => empty, signIn, environment);
    startAuthentication.mockRejectedValueOnce(new Error("Passkey cancelled"));
    const form = <SignIn routing={routing} />;
    let view = renderWithProvider(form, { instance: first.instance });
    await act(async () => {
      if (!autofill) fireEvent.click(screen.getByRole("button", { name: /Passkey/i }));
    });
    expect(startAuthentication).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ useBrowserAutofill: autofill ? true : undefined }),
    );
    expect(Boolean(screen.queryByRole("alert"))).toBe(!autofill);
    fireEvent.click(screen.getByRole("button", { name: "Use another method" }));
    expect(screen.getByLabelText(/Email address/)).toHaveValue("");
    let current = first;
    if (routing !== "virtual") {
      const chooser = routing === "path" ? `/sign-in/choose-strategy${query}` : `/sign-in${query}#/choose-strategy`;
      expect(first.navigate.mock.calls.at(-1)?.[0]).toBe(chooser);
      view.unmount();
      // A router may remount the chooser before the URL changes.
      const pending = renderWithProvider(form, { instance: first.instance });
      expect(screen.getByLabelText(/Email address/)).toHaveValue("");
      pending.unmount();
      resetStepTransitions();
      // Exercise both the new URL and a saved URL that still names the dismissed passkey.
      const reload = new URL(chooser, window.location.origin);
      if (!autofill) reload.searchParams.set("__orbit_attempt", passkey.id);
      window.history.replaceState(null, "", reload);
      current = await loadSdk(() => ({ ...empty, sign_in: prepared }), signIn, environment);
      current.navigate.mockImplementation((to) => window.history.pushState(null, "", to));
      view = renderWithProvider(form, { instance: current.instance });
    }
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: identifier } });
    await act(async () => void fireEvent.click(screen.getByTestId("strategy-password")));
    expect(signIn).toHaveBeenNthCalledWith(3, "/v1/client/sign_ins", { identifier });
    expect(screen.getByLabelText(/^Password/)).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Use another method" }));
    if (routing !== "virtual") {
      expect(new URL(window.location.href).searchParams.get("__orbit_attempt")).toBe(identified.id);
      view.unmount();
      resetStepTransitions();
      renderWithProvider(form, { instance: current.instance });
    }
    expect(screen.queryByLabelText(/Email address/)).toBeNull();
    await act(async () => void fireEvent.click(screen.getByTestId("strategy-password")));
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "correct horse" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Continue" })));
    expect(signIn).toHaveBeenCalledTimes(4);
    expect(signIn).toHaveBeenLastCalledWith("/v1/client/sign_ins/sia_2/attempt_first_factor", {
      strategy: "password", password: "correct horse",
    });
    expect(screen.getByLabelText(/^New password/)).toBeEnabled();
    expect(new URL(window.location.href).searchParams.get("redirect_url")).toBe(accept);
  });
}

it("keeps the identified attempt for password fallback after cancelling a passkey in the chooser", async () => {
  const query = `?redirect_url=${encodeURIComponent(accept)}`;
  window.history.replaceState(null, "", `/sign-in/choose-strategy${query}`);
  const identifier = "member@example.com";
  const identified = {
    id: "sia_1", status: "needs_first_factor", identifier, abandon_at: Date.now() + 600_000,
    supported_first_factors: [{ strategy: "password" }, { strategy: "passkey" }],
  };
  const anonymous = { ...identified, id: "sia_2", identifier: null, supported_first_factors: null };
  const signIn = vi.fn((path: string, body: object) => {
    const response = path === "/v1/client/sign_ins" ? ("identifier" in body ? identified : anonymous)
      : path.endsWith("/prepare_first_factor") ? {
        ...(path.includes("/sia_1/") ? identified : anonymous),
        first_factor_verification: { strategy: "passkey", nonce: "challenge" },
      }
      : path === "/v1/client/sign_ins/sia_1/attempt_first_factor" ? { ...identified, status: "needs_new_password" }
      : null;
    if (!response) return Response.json({ errors: [{ code: "client_state_invalid" }] }, { status: 400 });
    return Response.json({ response, client: { ...empty, sign_in: response } });
  });
  const { instance, sdk, navigate } = await loadSdk(() => empty, signIn, passkeyEnvironment(false));
  navigate.mockImplementation((to) => window.history.pushState(null, "", to));
  startAuthentication.mockRejectedValueOnce(new Error("Passkey cancelled"));
  renderWithProvider(<SignIn />, { instance });
  fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: identifier } });
  await act(async () => void fireEvent.click(screen.getByTestId("strategy-passkey")));
  expect(startAuthentication).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert")).toBeInTheDocument();
  await act(async () => void fireEvent.click(screen.getByTestId("strategy-password")));
  fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "temporary password" } });
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Continue" })));
  expect(signIn.mock.calls).toEqual([
    ["/v1/client/sign_ins", { identifier }],
    ["/v1/client/sign_ins/sia_1/prepare_first_factor", { strategy: "passkey" }],
    ["/v1/client/sign_ins/sia_1/attempt_first_factor", { strategy: "password", password: "temporary password" }],
  ]);
  expect(sdk.signIn.status).toBe("needs_new_password");
  expect(screen.getByLabelText(/^New password/)).toBeEnabled();
  expect(window.location.pathname + window.location.search).toBe(`/sign-in/reset-password${query}&__orbit_attempt=sia_1`);
});
