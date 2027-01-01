import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { renderWithProvider } from "../../../__tests__/helpers";
import { resetStepTransitions } from "../_shared/use-step";
import { SignIn } from "../index";
import { accept, empty, loadSdk } from "./auth-sdk";

afterEach(() => {
  resetStepTransitions();
  window.history.replaceState(null, "", "/");
});

const query = `?redirect_url=${encodeURIComponent(accept)}&__orbit_attempt=sia_1`;
const attempt = {
  id: "sia_1", identifier: "member@example.com", abandon_at: Date.now() + 600_000,
  supported_first_factors: [{ strategy: "password" }],
};
const verified = { ...attempt, first_factor_verification: { strategy: "password", status: "verified" } };

for (const routing of ["path", "hash"] as const) {
  const url = (slug: string) => routing === "path" ? `/sign-in/${slug}${query}` : `/sign-in${query}#/${slug}`;
  const form = <StrictMode><SignIn routing={routing} /></StrictMode>;

  it.each([
    ["needs_new_password", "reset-password", "Choose a new password"],
    ["needs_second_factor", "factor-two", "Verify your identity"],
  ])(`replaces a completed first factor on Back with ${routing} routing (%s)`, async (status, slug, title) => {
    window.history.replaceState(null, "", url("factor-one"));
    const sign_in = { ...attempt, status: "needs_first_factor" };
    const response = { ...verified, status, supported_second_factors: [{ strategy: "totp" }] };
    const signIn = vi.fn(() => Response.json({ response, client: { ...empty, sign_in: response } }));
    const { instance, navigate, sdk } = await loadSdk(() => ({ ...empty, sign_in }), signIn);
    navigate.mockImplementation((to, options) => {
      if (options?.replace) window.history.replaceState(null, "", to);
      else window.history.pushState(null, "", to);
    });
    renderWithProvider(form, { instance });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "temporary password" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Continue" })));
    expect(sdk.signIn.status).toBe(status);
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(url(slug), { replace: false });
    navigate.mockClear();

    window.history.replaceState(null, "", url("factor-one"));
    fireEvent(window, routing === "hash" ? new HashChangeEvent("hashchange") : new PopStateEvent("popstate"));
    expect(navigate).toHaveBeenCalledExactlyOnceWith(url(slug), { replace: true });
    expect(screen.getByText(title)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Password/)).toBeNull();
    expect(signIn).toHaveBeenCalledOnce();
  });

  it(`resumes MFA once when the ${routing} router remounts before replacing the completed factor`, async () => {
    window.history.replaceState(null, "", url("factor-one"));
    const sign_in = { ...verified, status: "needs_second_factor", supported_second_factors: [{ strategy: "email_code" }] };
    const response = {
      ...sign_in,
      second_factor_verification: { strategy: "email_code", status: "unverified", expire_at: Date.now() + 60_000 },
    };
    const signIn = vi.fn(() => Response.json({ response, client: { ...empty, sign_in: response } }));
    const { instance, navigate } = await loadSdk(() => ({ ...empty, sign_in }), signIn);
    const first = renderWithProvider(form, { instance });
    await screen.findByText("Verify your identity");
    first.unmount();
    renderWithProvider(form, { instance });
    expect(screen.getByText("Verify your identity")).toBeInTheDocument();
    expect(signIn).toHaveBeenCalledExactlyOnceWith("/v1/client/sign_ins/sia_1/prepare_second_factor", { strategy: "email_code" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith(url("factor-two"), { replace: true });
  });

  it.each(["factor-one", "email-code", "phone-code", "email-link", "choose-strategy", "reset-password-code", "factor-two"])(
    `restores a required password update on a cold ${routing} load of %s`, async (slug) => {
      window.history.replaceState(null, "", url(slug));
      const sign_in = { ...verified, status: "needs_new_password" };
      const { instance, navigate } = await loadSdk(() => ({ ...empty, sign_in }));
      const first = renderWithProvider(form, { instance });
      expect(navigate).toHaveBeenCalledExactlyOnceWith(url("reset-password"), { replace: true });
      expect(screen.getByLabelText(/^New password/)).toBeEnabled();
      // The router can remount the page before it writes the replacement URL.
      first.unmount();
      renderWithProvider(form, { instance });
      expect(screen.getByLabelText(/^New password/)).toBeEnabled();
      expect(navigate).toHaveBeenCalledOnce();
    },
  );
}
