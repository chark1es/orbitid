import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { renderWithProvider } from "../../../__tests__/helpers";
import { resetStepTransitions } from "../_shared/use-step";
import { SignIn, SignUp } from "../index";
import { accept, active, empty, loadSdk, session } from "./auth-sdk";
import { enterOtp } from "./fake-auth";

afterEach(() => {
  resetStepTransitions();
  window.history.replaceState(null, "", "/");
});

const redirect = `redirect_url=${encodeURIComponent(accept)}`;
const signIn = { id: "sia_1", identifier: "member@example.com", abandon_at: Date.now() + 600_000 };
const recovery = { ...signIn, first_factor_verification: { strategy: "reset_password_email_code", status: "verified" } };
const second = { ...recovery, status: "needs_second_factor", supported_second_factors: [{ strategy: "totp" }] };

function submitPassword() {
  for (const label of [/^New password/, /^Confirm password/]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value: "N3w-Password!23" } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
}

function navigateHistory(to: string, options?: { replace?: boolean }) {
  if (options?.replace) window.history.replaceState(null, "", to);
  else window.history.pushState(null, "", to);
}

for (const routing of ["path", "hash"] as const) {
  const url = (path: string, slug: string, query: string) => {
    const search = query ? `?${query}` : "";
    return routing === "path" ? `${path}/${slug}${search}` : `${path}${search}#/${slug}`;
  };
  function back(to: string) {
    window.history.replaceState(null, "", to);
    fireEvent(window, routing === "hash" ? new HashChangeEvent("hashchange") : new PopStateEvent("popstate"));
  }

  const recoveryUrl = (slug: string) => url("/sign-in", slug, `${redirect}&__orbit_attempt=${signIn.id}`);
  const form = <StrictMode><SignIn routing={routing} /></StrictMode>;
  const pending = { ...session, status: "pending", user: { id: "user_1" } };
  const enrolling = { ...empty, sessions: [pending], last_active_session_id: pending.id };
  const sent = (strategy: string) => ({ strategy, status: "unverified", expire_at: Date.now() + 60_000 });
  const signUp = {
    id: "sua_1", status: "missing_requirements", abandon_at: signIn.abandon_at, email_address: signIn.identifier,
    unverified_fields: ["email_address"], verifications: { email_address: sent("email_code") },
  };
  const invitation = `__orbit_ticket=inv&${redirect}`;
  const required = { ...signIn, status: "needs_new_password", first_factor_verification: { strategy: "password", status: "verified" } };

  async function historyBack() {
    await act(async () => {
      const popped = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
      window.history.back();
      await popped;
    });
  }

  for (const mode of ["in place", "remounted"]) {
    const remount = mode === "remounted";
    it.each([
      { Form: SignIn, path: "/sign-in", slug: "reset-password" },
      { Form: SignUp, path: "/sign-up", slug: "verify-email-code" },
    ])(`replaces $slug on activation and leaves no editable completed factor on Back (${routing}, ${mode})`, async ({ Form, path, slug }) => {
      const signingIn = Form === SignIn;
      const id = signingIn ? signIn.id : signUp.id;
      const start = signingIn ? path : path + "?__orbit_ticket=inv";
      const query = (signingIn ? "" : "__orbit_ticket=inv&") + "__orbit_attempt=" + id;
      const first = { ...signIn, status: "needs_first_factor", supported_first_factors: [{ strategy: "password" }] };
      let client: object = empty;
      const attempt = vi.fn((endpoint: string) => {
        const done = endpoint.endsWith(signingIn ? "/reset_password" : "/attempt_verification");
        const response = done ? { id, status: "complete", created_session_id: session.id }
          : !signingIn ? signUp : endpoint.endsWith("/attempt_first_factor") ? required : first;
        client = done ? active : { ...empty, [signingIn ? "sign_in" : "sign_up"]: response };
        return Response.json({ response, client });
      });
      window.history.replaceState(null, "", start);
      const { instance, navigate, sdk } = await loadSdk(() => client, attempt);
      navigate.mockImplementation(navigateHistory);
      const mount = () => renderWithProvider(<StrictMode><Form routing={routing} /></StrictMode>, { instance });
      let view = mount();
      fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: signIn.identifier } });
      if (signingIn) await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Sign in" })));
      fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: signingIn ? "Continue" : "Create account" })));
      expect(window.location.href).toBe(window.location.origin + url(path, slug, query));
      navigate.mockClear();
      await act(async () => signingIn ? submitPassword() : enterOtp("123456"));
      expect(sdk.session?.status).toBe("active");
      const success = url(path, "success", signingIn ? "" : "__orbit_ticket=inv");
      expect(navigate).toHaveBeenCalledExactlyOnceWith(success, { replace: true });
      expect(screen.getAllByText(/You're signed in|Your account is ready/).length).toBeGreaterThan(0);
      attempt.mockClear();

      for (const previous of signingIn ? [url(path, "factor-one", query), start] : [start]) {
        if (remount) view.unmount();
        await historyBack();
        if (remount) {
          resetStepTransitions();
          view = mount();
        }
        expect(window.location.href).toBe(window.location.origin + previous);
        expect(screen.queryByLabelText(/^New password/)).toBeNull();
        expect(document.querySelector("input[data-input-otp]")).toBeNull();
        if (previous !== start) {
          expect(screen.queryByLabelText(/^Password/)).toBeNull();
          expect(screen.getByRole("button", { name: "Start over" })).toBeEnabled();
        }
        expect(sdk.session?.status).toBe("active");
        expect(attempt).not.toHaveBeenCalled();
      }
    });

    it.each([
      { Form: SignIn, path: "/sign-in", slug: "reset-password", initial: { sign_in: required } },
      { Form: SignIn, path: "/sign-in", slug: "email-link", initial: {
        sign_in: { ...signIn, status: "needs_first_factor", first_factor_verification: sent("email_link") },
      } },
      { Form: SignUp, path: "/sign-up", slug: "verify-email-code", initial: { sign_up: signUp } },
      { Form: SignUp, path: "/sign-up", slug: "verify-email-link", initial: {
        sign_up: { ...signUp, verifications: { email_address: sent("email_link") } },
      } },
    ])(`restores enrollment on Back to $slug (${routing}, ${mode})`, async ({ Form, path, slug, initial }) => {
      const query = Form === SignIn ? redirect : invitation;
      const id = Form === SignIn ? signIn.id : signUp.id;
      const link = slug.endsWith("-link");
      let client: object = { ...empty, ...initial };
      const complete = vi.fn(() => {
        client = enrolling;
        return Response.json({ response: { id, status: "complete", created_session_id: pending.id }, client });
      });
      window.history.replaceState({ router: 1 }, "", url(path, slug, `${query}&__orbit_attempt=${id}`));
      const { instance, navigate, sdk } = await loadSdk(() => client, complete);
      navigate.mockImplementation(navigateHistory);
      const mount = () => renderWithProvider(<StrictMode><Form routing={routing} /></StrictMode>, { instance });
      const view = mount();
      await act(async () => {
        if (link) {
          client = enrolling;
          fireEvent.click(screen.getByRole("button", { name: /already clicked/ }));
        } else if (Form === SignIn) submitPassword();
        else enterOtp("123456");
      });
      const setup = url(path, "setup-mfa", `${query}&__orbit_session=${pending.id}`);
      expect(navigate).toHaveBeenCalledExactlyOnceWith(setup, { replace: false });
      expect(sdk.session?.status).toBe("pending");
      const qr = screen.getByTestId("setup-two-factor-qr");
      navigate.mockClear();

      if (remount) view.unmount();
      await historyBack();
      if (remount) {
        expect(window.history.state.router).toBe(1);
        expect(window.location.href).toBe(window.location.origin + url(path, slug, query));
        resetStepTransitions();
        await act(async () => { mount(); });
      }
      expect(navigate).toHaveBeenCalledExactlyOnceWith(setup, { replace: true });
      const restored = screen.getByTestId("setup-two-factor-qr");
      if (!remount) expect(restored).toBe(qr);
      expect(complete).toHaveBeenCalledOnce();
    });

    it.each(["email_code", "email_link", "phone_code"])(`replaces verified %s on Back (${routing}, ${mode})`, async (strategy) => {
      const phoneFirst = strategy === "phone_code";
      const slug = (method: string) => `verify-${method.replace("_", "-")}`;
      const query = `${invitation}&__orbit_attempt=${signUp.id}`;
      const next = phoneFirst ? "email_code" : "phone_code";
      const both = {
        ...signUp, phone_number: "+15551234567", unverified_fields: ["email_address", "phone_number"],
        verifications: { email_address: sent(phoneFirst ? next : strategy), phone_number: sent("phone_code") },
      };
      const verified = { strategy, status: "verified" };
      const confirmed = {
        ...both, unverified_fields: [phoneFirst ? "email_address" : "phone_number"],
        verifications: phoneFirst ? { email_address: sent(next), phone_number: verified }
          : { email_address: verified, phone_number: { strategy: next, status: "unverified" } },
      };
      let sign_up: object = both;
      const attempt = vi.fn((path: string) => {
        sign_up = path.endsWith("/prepare_verification")
          ? { ...confirmed, verifications: { ...confirmed.verifications, phone_number: sent(next) } }
          : confirmed;
        return Response.json({ response: sign_up, client: { ...empty, sign_up } });
      });
      window.history.replaceState(null, "", url("/sign-up", slug(strategy), query));
      const { instance, navigate } = await loadSdk(() => ({ ...empty, sign_up }), attempt);
      navigate.mockImplementation(navigateHistory);
      const mount = () => renderWithProvider(<StrictMode><SignUp routing={routing} /></StrictMode>, { instance });
      const view = mount();
      await act(async () => {
        if (strategy === "email_link") {
          sign_up = confirmed;
          fireEvent.click(screen.getByRole("button", { name: /already clicked/ }));
        } else enterOtp("123456");
      });
      const destination = url("/sign-up", slug(next), query);
      expect(navigate).toHaveBeenCalledExactlyOnceWith(destination, { replace: false });
      expect(attempt.mock.calls.filter(([path]) => path.endsWith("/prepare_verification"))).toHaveLength(phoneFirst ? 0 : 1);
      attempt.mockClear();
      navigate.mockClear();
      if (remount) view.unmount();
      await historyBack();
      if (remount) await act(async () => { mount(); });
      expect(navigate).toHaveBeenCalledExactlyOnceWith(destination, { replace: true });
      expect(screen.getByText(phoneFirst ? /member@example.com/ : /5551234567/)).toBeInTheDocument();
      expect(attempt).not.toHaveBeenCalled();
    });

    it(`asks for the changed password on Back to both consumed recovery steps (${routing}, ${mode})`, async () => {
      window.history.replaceState(null, "", recoveryUrl("reset-password-code"));
      let sign_in: object = { ...signIn, status: "needs_first_factor", first_factor_verification: sent("reset_password_email_code") };
      const attempt = vi.fn((path: string) => {
        sign_in = path.endsWith("/attempt_first_factor") ? { ...recovery, status: "needs_new_password" } : {
          ...signIn, status: "needs_first_factor", supported_first_factors: [{ strategy: "password" }],
          first_factor_verification: { strategy: "password", status: "unverified", error: { code: "needs_second_factor" } },
        };
        return Response.json({ response: sign_in, client: { ...empty, sign_in } });
      });
      const { instance, navigate } = await loadSdk(() => ({ ...empty, sign_in }), attempt);
      navigate.mockImplementation(navigateHistory);
      let view = renderWithProvider(form, { instance });
      await act(async () => enterOtp("123456"));
      await act(async () => submitPassword());
      expect(screen.getByLabelText(/^Password/)).toBeEnabled();
      for (const slug of ["reset-password", "reset-password-code"]) {
        navigate.mockClear();
        if (remount) view.unmount();
        await historyBack();
        if (remount) {
          expect(window.location.href).toBe(window.location.origin + recoveryUrl(slug));
          view = renderWithProvider(form, { instance });
        }
        expect(navigate).toHaveBeenCalledExactlyOnceWith(recoveryUrl("factor-one"), { replace: true });
        expect(screen.getByLabelText(/^Password/)).toBeEnabled();
      }
      expect(attempt).toHaveBeenCalledTimes(2);
    });
  }

  it.each([
    { Form: SignIn, path: "/sign-in", slug: "email-link" },
    { Form: SignUp, path: "/sign-up", slug: "verify-email-link" },
  ])(`does not claim a pending session from an unowned $slug URL (${routing})`, async ({ Form, path, slug }) => {
    window.history.replaceState(null, "", url(path, slug, "redirect_url=%2Fhome"));
    const { instance, navigate } = await loadSdk(() => enrolling);
    await act(async () => { renderWithProvider(<Form routing={routing} />, { instance }); });
    expect(screen.getByRole("button", { name: /already clicked/ })).toBeEnabled();
    expect(screen.queryByTestId("setup-two-factor-qr")).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  for (const mode of ["in place", "remounted"]) {
    it.each([
      { Form: SignIn, path: "/sign-in", slug: "reset-password", outcome: "replaced" },
      { Form: SignIn, path: "/sign-in", slug: "reset-password", outcome: "completed" },
      { Form: SignIn, path: "/sign-in", slug: "reset-password", outcome: "success" },
      { Form: SignUp, path: "/sign-up", slug: "verify-email-code", outcome: "success" },
      { Form: SignIn, path: "/sign-in", slug: "reset-password", outcome: "restarted" },
      { Form: SignUp, path: "/sign-up", slug: "verify-email-code", outcome: "restarted" },
    ])(`keeps enrollment closed on Back to $slug after $outcome (${routing}, ${mode})`, async ({ Form, path, slug, outcome }) => {
      const query = outcome === "success" ? "" : Form === SignIn ? redirect : invitation;
      const id = Form === SignIn ? signIn.id : signUp.id;
      const form = <StrictMode><Form routing={routing} /></StrictMode>;
      window.history.replaceState(null, "", url(path, slug, (query ? query + "&" : "") + "__orbit_attempt=" + id));
      let client: object = { ...empty, ...(Form === SignIn ? { sign_in: required } : { sign_up: signUp }) };
      const { instance, navigate, sdk } = await loadSdk(() => client, () => {
        client = enrolling;
        return Response.json({ response: { id, status: "complete", created_session_id: pending.id }, client });
      });
      navigate.mockImplementation((to, options) => {
        if (to !== accept) navigateHistory(to, options);
      });
      const view = renderWithProvider(form, { instance });
      await act(async () => Form === SignIn ? submitPassword() : enterOtp("123456"));
      expect(screen.getByTestId("setup-two-factor-qr")).toBeInTheDocument();
      const other = { ...pending, id: "sess_other" };
      const replacement = { ...empty, sessions: [other], last_active_session_id: other.id };
      if (outcome === "completed" || outcome === "success") {
        await act(async () => enterOtp("123456"));
        client = active;
        await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Continue" })));
        const target = outcome === "success" ? url(path, "success", query) : accept;
        expect(navigate).toHaveBeenLastCalledWith(target, { replace: true });
      } else if (outcome === "restarted") {
        client = replacement;
        await act(async () => enterOtp("123456"));
        fireEvent.click(screen.getByRole("button", { name: "Start over" }));
        expect(screen.getByLabelText(/Email address/)).toBeEnabled();
      }
      if (mode === "remounted") view.unmount();
      else if (outcome === "replaced") {
        client = replacement;
        await act(async () => { await sdk.refreshClient(); });
      } else if (outcome === "restarted") {
        client = enrolling;
        await act(async () => { await sdk.refreshClient(); });
      }
      navigate.mockClear();
      await historyBack();
      expect(window.location.href).toBe(window.location.origin + url(path, slug, query));
      // Even a stale client snapshot of the original pending session cannot undo Start over or completion.
      if (mode === "remounted") {
        client = outcome === "replaced" ? replacement : enrolling;
        const restored = await loadSdk(() => client);
        await act(async () => { renderWithProvider(form, { instance: restored.instance }); });
        expect(restored.navigate).not.toHaveBeenCalled();
      }
      expect(screen.queryByTestId("setup-two-factor-qr")).toBeNull();
      expect(screen.queryByLabelText(/^New password/)).toBeNull();
      expect(screen.getByText(/attempt has expired or been replaced/)).toBeInTheDocument();
      expect(navigate).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Start over" })).toBeEnabled();
    });
  }

  it(`keeps the email recovery attempt through Back after each factor with ${routing} routing`, async () => {
    window.history.replaceState(null, "", recoveryUrl("reset-password-code"));
    const sign_in = {
      ...signIn, status: "needs_first_factor",
      first_factor_verification: { strategy: "reset_password_email_code", status: "unverified", expire_at: Date.now() + 60_000 },
    };
    const attempt = vi.fn((path: string) => {
      const response = path.endsWith("/attempt_first_factor") ? { ...recovery, status: "needs_new_password" } : second;
      return Response.json({ response, client: { ...empty, sign_in: response } });
    });
    const { instance, navigate, sdk } = await loadSdk(() => ({ ...empty, sign_in }), attempt);
    navigate.mockImplementation(navigateHistory);
    renderWithProvider(form, { instance });
    await act(async () => enterOtp("123456"));
    expect(sdk.signIn.status).toBe("needs_new_password");
    navigate.mockClear();
    back(recoveryUrl("reset-password-code"));
    expect(navigate).toHaveBeenCalledExactlyOnceWith(recoveryUrl("reset-password"), { replace: true });

    await act(async () => submitPassword());
    expect(sdk.signIn.status).toBe("needs_second_factor");
    expect(screen.getByText("Verify your identity")).toBeInTheDocument();
    for (const slug of ["reset-password", "reset-password-code"]) {
      navigate.mockClear();
      back(recoveryUrl(slug));
      expect(navigate).toHaveBeenCalledExactlyOnceWith(recoveryUrl("factor-two"), { replace: true });
      expect(screen.getByText("Verify your identity")).toBeInTheDocument();
    }
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it.each(["reset-password", "reset-password-code"])(`resumes TOTP on a ${routing} reload of %s after recovery`, async (slug) => {
    window.history.replaceState(null, "", recoveryUrl(slug));
    const { instance, navigate } = await loadSdk(() => ({ ...empty, sign_in: second }));
    navigate.mockImplementation(navigateHistory);
    renderWithProvider(form, { instance });
    expect(navigate).toHaveBeenCalledExactlyOnceWith(recoveryUrl("factor-two"), { replace: true });
    expect(screen.getByText("Verify your identity")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
}
