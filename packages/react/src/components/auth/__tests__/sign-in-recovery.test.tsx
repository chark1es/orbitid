import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { resetStepTransitions } from "../_shared/use-step";
import { SignIn } from "../index";
import { authEnvironment, coldLoad, enterOtp, makeSignIn, renderAuth, setupAuth, verificationOf } from "./fake-auth";

/** Where the SDK sends its requests. */
const SERVER = "https://auth.example.com";

function renderSignIn(harness: ReturnType<typeof setupAuth>) {
  return renderAuth(<SignIn routing="virtual" />, harness);
}

describe("SignIn recovery and social providers", () => {
  afterEach(() => {
    resetStepTransitions();
    window.history.replaceState(null, "", "/");
  });

  it("returns to the password step with a notice when a reset cannot create a session", async () => {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance, {
      create: {
        status: "needs_first_factor",
        identifier: "ada@example.com",
        supportedFirstFactors: [{ strategy: "reset_password_email_code", emailAddressId: "idn_e1" }],
      },
      prepareFirstFactor: { status: "needs_first_factor" },
      attemptFirstFactor: (params) =>
        params.strategy === "reset_password_email_code"
          ? { status: "needs_new_password" }
          : {
              status: "needs_second_factor",
              supported_second_factors: [{ strategy: "totp" }],
              first_factor_verification: { status: "verified", strategy: "password" },
            },
      resetPassword: {
        status: "needs_first_factor",
        supported_first_factors: [{ strategy: "password" }],
        first_factor_verification: {
          status: "unverified",
          strategy: "password",
          error: {
            code: "needs_second_factor",
            message: "MFA is required. Sign in with your new password to complete a second factor.",
          },
        },
      },
    });
    renderSignIn(harness);

    fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
    fireEvent.change(await screen.findByLabelText(/Email address/), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reset code" }));

    await waitFor(() => expect(document.querySelector("input[data-input-otp]")).toBeTruthy());
    act(() => enterOtp("111111"));
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));

    fireEvent.change(await screen.findByLabelText(/New password/), { target: { value: "N3w-Password!23" } });
    fireEvent.change(screen.getByLabelText(/Confirm password/), { target: { value: "N3w-Password!23" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));

    // The reset form is replaced by the password step, which says why a fresh sign-in is needed.
    expect(await screen.findByLabelText(/^Password/)).toBeTruthy();
    expect(screen.queryByLabelText(/New password/)).toBeNull();
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Your password was changed");
    expect(notice.textContent).toContain("new password");

    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "N3w-Password!23" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("Verify your identity")).toBeTruthy();
    expect(signIn.attemptFirstFactor).toHaveBeenLastCalledWith({
      strategy: "password",
      password: "N3w-Password!23",
    });
  });

  it("asks for a new password after the second factor when the operator set a temporary one", async () => {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance, {
      create: {
        status: "needs_first_factor",
        identifier: "ada@example.com",
        supported_first_factors: [{ strategy: "password" }],
      },
      attemptFirstFactor: {
        status: "needs_second_factor",
        supported_second_factors: [{ strategy: "totp" }],
        first_factor_verification: { status: "verified", strategy: "password" },
      },
      attemptSecondFactor: { status: "needs_new_password" },
      resetPassword: { status: "complete", createdSessionId: "sess_1" },
    });
    renderSignIn(harness);

    fireEvent.change(await screen.findByLabelText(/Email address/), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "Temp0rary-pass!" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByText("Verify your identity");
    act(() => enterOtp("123456"));
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));

    fireEvent.change(await screen.findByLabelText(/New password/), { target: { value: "N3w-Password!23" } });
    // Nothing was forgotten here, so the copy explains why a new password is needed.
    expect(screen.getAllByText(/temporary password/)).toHaveLength(1);
    fireEvent.change(screen.getByLabelText(/Confirm password/), { target: { value: "N3w-Password!23" } });
    fireEvent.click(screen.getByRole("switch", { name: "Sign out of all other devices" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));

    await waitFor(() => expect(signIn.resetPassword).toHaveBeenCalledWith({
      password: "N3w-Password!23",
      signOutOfOtherSessions: false,
    }));
    await waitFor(() => expect(harness.instance.setActiveCalls.length).toBe(1));
  });

  it("continues where a provider left off: at the new password, and not at all on a page opened afresh", async () => {
    for (const [url, field] of [
      ["/sign-in?__orbit_status=needs_new_password&__orbit_attempt=sia_1", /New password/],
      ["/sign-in", /Email address/],
    ] as const) {
      const harness = setupAuth({ signedIn: false });
      const signIn = makeSignIn(harness.instance);
      signIn.status = "needs_new_password";
      coldLoad(harness, url, { signIn });
      const view = renderSignIn(harness);
      expect(await screen.findByLabelText(field)).toBeTruthy();
      view.unmount();
    }
  });

  it("sends the second-factor code once when a provider returns with that step to go", async () => {
    for (const sent of [false, true]) {
      const harness = setupAuth({ signedIn: false });
      const signIn = makeSignIn(harness.instance, { attemptSecondFactor: { status: "needs_new_password" } });
      Object.assign(signIn, {
        status: "needs_second_factor",
        supportedSecondFactors: [{ strategy: "email_code", emailAddressId: "idn_e1" }],
        secondFactorVerification: verificationOf("email_code", sent),
      });
      coldLoad(harness, "/sign-in?__orbit_status=needs_second_factor&__orbit_attempt=sia_1", { signIn });
      const view = renderAuth(
        <StrictMode>
          <SignIn routing="virtual" />
        </StrictMode>,
        harness,
      );
      await screen.findByText("Verify your identity");
      await waitFor(() => expect(signIn.prepareSecondFactor).toHaveBeenCalledTimes(sent ? 0 : 1));
      // Whoever did not get it can ask again.
      await waitFor(() => expect(screen.getByRole("button", { name: /Resend/ }).hasAttribute("disabled")).toBe(false));
      act(() => enterOtp("123456"));
      expect(await screen.findByLabelText(/New password/)).toBeTruthy();
      expect(signIn.prepareSecondFactor).toHaveBeenCalledTimes(sent ? 0 : 1);
      view.unmount();
    }
  });

  it("sends a new code when the one on its way was used up", async () => {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance);
    Object.assign(signIn, {
      status: "needs_second_factor",
      supportedSecondFactors: [{ strategy: "email_code", emailAddressId: "idn_e1" }],
      secondFactorVerification: { ...verificationOf("email_code", true), status: "failed" },
    });
    coldLoad(harness, "/sign-in?__orbit_status=needs_second_factor&__orbit_attempt=sia_1", { signIn });
    renderSignIn(harness);
    await waitFor(() => expect(signIn.prepareSecondFactor).toHaveBeenCalledTimes(1));
  });

  it("asks for the code that is on its way, whatever the default method is", async () => {
    for (const [factors, sent] of [
      [[{ strategy: "totp" }, { strategy: "phone_code", phoneNumberId: "idn_p1" }], "phone_code"],
      [[{ strategy: "phone_code", phoneNumberId: "idn_p1", default: true }, { strategy: "email_code", emailAddressId: "idn_e1" }], "email_code"],
    ] as const) {
      const harness = setupAuth({ signedIn: false });
      const signIn = makeSignIn(harness.instance, { attemptSecondFactor: { status: "needs_new_password" } });
      Object.assign(signIn, {
        status: "needs_second_factor",
        supportedSecondFactors: factors,
        secondFactorVerification: verificationOf(sent, true),
      });
      coldLoad(harness, "/sign-in?__orbit_status=needs_second_factor&__orbit_attempt=sia_1", { signIn });
      const view = renderSignIn(harness);
      await screen.findByText("Verify your identity");
      act(() => enterOtp("123456"));
      await waitFor(() => expect(signIn.attemptSecondFactor).toHaveBeenCalledWith(expect.objectContaining({ strategy: sent })));
      expect(signIn.prepareSecondFactor).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it("shows the step a provider's answer asks for, not the one the visitor left from", async () => {
    for (const [slug, status, text] of [
      ["choose-strategy", "needs_new_password", "Choose a new password"],
      ["enterprise-sso", "needs_second_factor", "Verify your identity"],
    ] as const) {
      const harness = setupAuth({ signedIn: false });
      const signIn = makeSignIn(harness.instance);
      Object.assign(signIn, { status, supportedSecondFactors: [{ strategy: "totp" }] });
      coldLoad(harness, `/sign-in/${slug}?__orbit_status=${status}&__orbit_attempt=sia_1`, { signIn });
      const view = renderAuth(<SignIn />, harness);
      expect(await (status === "needs_new_password" ? screen.findByLabelText(/New password/) : screen.findByText(text))).toBeTruthy();
      view.unmount();
    }
  });

  it("does not ask to sign in again once the provider's answer finished it", async () => {
    const harness = setupAuth();
    window.history.replaceState(null, "", "/sign-in?__orbit_status=complete");
    renderAuth(<SignIn />, harness);
    expect((await screen.findAllByText(/You're signed in|signed in to/i)).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText(/Email address/)).toBeNull();
  });

  it("leaves the answer to the callback step when the provider returns there", async () => {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance);
    signIn.status = "needs_new_password";
    coldLoad(harness, "/sign-in/sso-callback?__orbit_status=needs_new_password&__orbit_attempt=sia_1", { signIn });
    renderAuth(<SignIn />, harness);
    await waitFor(() => expect(harness.instance.redirectCallbackCalls).toHaveLength(1));
  });

  it("lets the SDK take a refused invitee back from the callback step, and explains other refusals itself", async () => {
    for (const [query, handled] of [["__orbit_ticket=inv&", true], ["", false]] as const) {
      const harness = setupAuth({ signedIn: false });
      makeSignIn(harness.instance);
      coldLoad(harness, `/sign-in/sso-callback?${query}__orbit_error=oauth_callback_error`, {});
      const view = renderAuth(<SignIn />, harness);
      if (handled) await waitFor(() => expect(harness.instance.redirectCallbackCalls).toHaveLength(1));
      else expect(await screen.findByRole("button", { name: "Back" })).toBeTruthy();
      expect(harness.instance.redirectCallbackCalls).toHaveLength(handled ? 1 : 0);
      view.unmount();
    }
  });

  it("does not redeem an invitation on the callback step, which would end the sign-in to finish", async () => {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance);
    signIn.status = "needs_new_password";
    coldLoad(harness, "/sign-in/sso-callback?__orbit_ticket=inv&__orbit_status=needs_new_password&__orbit_attempt=sia_1", { signIn });
    renderAuth(<SignIn />, harness);
    await waitFor(() => expect(harness.instance.redirectCallbackCalls).toHaveLength(1));
    expect(signIn.create).not.toHaveBeenCalled();
  });

  it("starts over on a step whose attempt is gone", async () => {
    for (const [slug, message] of [["reset-password", true], ["factor-one", false]] as const) {
      const harness = setupAuth({ signedIn: false });
      makeSignIn(harness.instance);
      coldLoad(harness, `/sign-in/${slug}`, { signIn: null });
      const view = renderAuth(<SignIn />, harness);
      expect(await screen.findByLabelText(/Email address/)).toBeTruthy();
      expect(Boolean(screen.queryByText("This password reset is no longer valid. Sign in again."))).toBe(message);
      view.unmount();
    }
  });

  it.each([SERVER, "/issuer"])("opens an invitation at %s afresh even with a loaded SDK", async (base) => {
    const accept = `${base}/v1/client/organization_invitations/accept?ticket=tkt_1&signed_in=1`;
    window.history.replaceState(null, "", `/sign-in?redirect_url=${encodeURIComponent(accept)}`);
    const environment = authEnvironment();
    environment.userSettings.attributes.passkey = { ...environment.userSettings.attributes.emailAddress!, verifications: [] };
    environment.userSettings.passkeySettings = { allowAutofill: false, showSignInButton: true };
    const harness = setupAuth({ signedIn: false, environment });
    Object.assign(harness.instance, { fapi: { baseUrl: new URL(base, window.location.origin).href } });
    const signIn = makeSignIn(harness.instance);
    signIn.status = "needs_new_password";
    harness.instance.client!.signIn = signIn;
    renderSignIn(harness);
    expect(await screen.findByLabelText(/Email address/)).toBeTruthy();
    // A passkey starts afresh there too, instead of going on with that attempt.
    fireEvent.click(screen.getByRole("button", { name: /passkey/i }));
    await waitFor(() => expect(signIn.authenticateWithPasskey).toHaveBeenCalledTimes(1));
    expect(signIn.create).toHaveBeenCalledWith({ strategy: "passkey" });
  });

  it("offers passkey autofill without ending a sign-in that is open in another tab", async () => {
    vi.stubGlobal("PublicKeyCredential", Object.assign(() => {}, { isConditionalMediationAvailable: async () => true }));
    // The attempt autofill itself left on an earlier page load is not one to keep.
    for (const held of ["another sign-in", "its own leftover", "nothing"]) {
      const open = held === "another sign-in";
      const environment = authEnvironment();
      environment.userSettings.attributes.passkey = { ...environment.userSettings.attributes.emailAddress!, verifications: [] };
      environment.userSettings.passkeySettings = { allowAutofill: true, showSignInButton: true };
      const harness = setupAuth({ signedIn: false, environment });
      const signIn = makeSignIn(harness.instance);
      signIn.status = open ? "needs_new_password" : "needs_first_factor";
      signIn.firstFactorVerification = verificationOf(open ? "password" : "passkey");
      coldLoad(harness, "/sign-in", { signIn: held === "nothing" ? null : signIn });
      const view = renderSignIn(harness);
      await screen.findByLabelText(/Email address/);
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
      expect(signIn.create).toHaveBeenCalledTimes(open ? 0 : 1);
      expect(signIn.authenticateWithPasskey).toHaveBeenCalledTimes(open ? 0 : 1);
      view.unmount();
    }
    vi.unstubAllGlobals();
  });

  it("brings an emailed link back to the form, whichever step asked for it", async () => {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance);
    Object.assign(signIn, { status: "needs_first_factor", firstFactorVerification: verificationOf("email_link", true) });
    harness.instance.client!.signIn = signIn;
    window.history.replaceState(null, "", "/sign-in/email-link?redirect_url=%2Fa");
    renderAuth(<SignIn />, harness);
    fireEvent.click(await screen.findByRole("button", { name: /Resend/ }));
    await waitFor(() =>
      expect(signIn.prepareFirstFactor).toHaveBeenCalledWith({
        strategy: "email_link",
        redirectUrl: `${window.location.origin}/sign-in?redirect_url=%2Fa`,
      }),
    );
  });

  it("goes on from an emailed link in a tab of its own", async () => {
    // Something is left to do, everything is done, or the link was no good.
    for (const [status, held, session, expected] of [
      ["verified", "needs_new_password", false, /^New password/],
      ["verified", null, true, null],
      ["expired", null, false, /Email address/],
    ] as const) {
      const harness = setupAuth({ signedIn: session });
      const signIn = makeSignIn(harness.instance);
      if (held) signIn.status = held;
      if (session) {
        vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({
          response: { id: signIn.id, status: "complete", created_session_id: harness.session.id },
          client: { last_active_session_id: harness.session.id, sessions: [harness.session] },
        }));
      }
      const owner = status === "verified" ? `&__orbit_attempt=${signIn.id}` : "";
      coldLoad(harness, `/sign-in?__orbit_status=${status}${owner}`, { signIn: held ? signIn : null });
      const view = renderAuth(<SignIn />, harness);
      if (expected) expect(await screen.findByLabelText(expected)).toBeTruthy();
      else expect((await screen.findAllByText(/signed in/i)).length).toBeGreaterThan(0);
      expect(Boolean(screen.queryByText(/has expired/))).toBe(status === "expired");
      view.unmount();
      resetStepTransitions();
    }
  });

  it.each(["", "&__orbit_ticket=inv&redirect_url=%2Fwelcome"])("takes a provider without an address along to sign-up (%s)", async (invitation) => {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance);
    Object.assign(signIn, {
      status: "needs_first_factor",
      firstFactorVerification: { ...verificationOf("oauth_github"), status: "transferable" },
    });
    coldLoad(harness, `/sign-in?__orbit_status=transferable&__orbit_attempt=sia_1${invitation}`, { signIn });
    renderAuth(<SignIn routing="virtual" signUpUrl="/sign-up" />, harness);
    fireEvent.click(await screen.findByRole("button", { name: "Continue to sign up" }));
    expect(signIn.create).not.toHaveBeenCalled();
    expect(harness.instance.navigations.at(-1)?.to).toBe(`/sign-up?transfer=1&__orbit_attempt=sia_1${invitation}`);
  });

  it("offers a way out of the new-password step", async () => {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance);
    signIn.status = "needs_new_password";
    coldLoad(harness, "/sign-in?redirect_url=%2Fa&__orbit_status=needs_new_password&__orbit_attempt=sia_1", { signIn });
    renderSignIn(harness);
    fireEvent.click(await screen.findByRole("button", { name: "Back to sign in" }));
    expect(await screen.findByLabelText(/Email address/)).toBeTruthy();
    // Nor does a reload lead back to it.
    expect(window.location.search).toBe("?redirect_url=%2Fa");
  });

  it("stays at the start after leaving the new-password step with hash routing", async () => {
    window.history.replaceState(null, "", "/sign-in#/reset-password");
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance);
    signIn.status = "needs_new_password";
    harness.instance.client!.signIn = signIn;
    renderAuth(<SignIn routing="hash" />, harness);
    fireEvent.click(await screen.findByRole("button", { name: "Back to sign in" }));
    act(() => {
      window.history.replaceState(null, "", harness.instance.navigations.at(-1)!.to);
      fireEvent(window, new HashChangeEvent("hashchange"));
    });
    expect(await screen.findByLabelText(/Email address/)).toBeTruthy();
    expect(screen.queryByLabelText(/New password/)).toBeNull();
  });

  it("returns a second provider round trip to a clean URL", async () => {
    const environment = authEnvironment();
    environment.userSettings.social = {
      google: { enabled: true, name: "Google", strategy: "oauth_google", authenticatable: true, logoUrl: "" },
    };
    const harness = setupAuth({ signedIn: false, environment });
    const signIn = makeSignIn(harness.instance);
    signIn.status = "needs_first_factor";
    coldLoad(harness, "/sign-in?redirect_url=%2Fa&__orbit_error=oauth_callback_error&__orbit_error_message=x", {});
    renderAuth(<SignIn />, harness);
    fireEvent.click(await screen.findByRole("button", { name: /Google/ }));
    await waitFor(() =>
      expect(signIn.authenticateWithRedirect).toHaveBeenCalledWith(
        expect.objectContaining({ redirectUrl: `${window.location.origin}/sign-in?redirect_url=%2Fa` }),
      ),
    );
    // The SDK is on its way to the provider. Another navigation now would call that one off.
    await waitFor(() => expect(screen.getByRole("button", { name: /Google/ }).hasAttribute("disabled")).toBe(false));
    expect(harness.instance.navigations).toEqual([]);
  });

  it("starts over when the password was already replaced in another browser", async () => {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance);
    signIn.status = "needs_new_password";
    signIn.resetPassword = async () => {
      throw { errors: [{ code: "client_state_invalid", message: "This password was already changed." }] };
    };
    coldLoad(harness, "/sign-in?__orbit_status=needs_new_password&__orbit_attempt=sia_1", { signIn });
    renderSignIn(harness);
    fireEvent.change(await screen.findByLabelText(/New password/), { target: { value: "N3w-Password!23" } });
    fireEvent.change(screen.getByLabelText(/Confirm password/), { target: { value: "N3w-Password!23" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    expect(await screen.findByLabelText(/Email address/)).toBeTruthy();
    expect(screen.getByText("This password reset is no longer valid. Sign in again.")).toBeTruthy();
  });

  it("asks the server whether an emailed link was opened, and continues with what is left", async () => {
    for (const status of ["needs_new_password", "needs_second_factor"] as const) {
      const harness = setupAuth({ signedIn: false });
      const signIn = makeSignIn(harness.instance);
      Object.assign(signIn, { status: "needs_first_factor", firstFactorVerification: verificationOf("email_link", true) });
      harness.instance.client!.signIn = signIn;
      const refreshClient = vi.fn(async () => {
        Object.assign(signIn, {
          status,
          supportedSecondFactors: [{ strategy: "email_code", emailAddressId: "idn_e1" }],
          secondFactorVerification: verificationOf("email_code"),
        });
        harness.instance.emit();
      });
      Object.assign(harness.instance, { refreshClient });
      const view = renderSignIn(harness);
      fireEvent.click(await screen.findByRole("button", { name: /already clicked/ }));
      // Coming back to the tab asks as well; the code must still go out once.
      fireEvent.focus(window);
      if (status === "needs_new_password") expect(await screen.findByLabelText(/New password/)).toBeTruthy();
      else expect(await screen.findByText("Verify your identity")).toBeTruthy();
      expect(refreshClient).toHaveBeenCalledTimes(1);
      expect(signIn.prepareSecondFactor).toHaveBeenCalledTimes(status === "needs_second_factor" ? 1 : 0);
      view.unmount();
    }
  });

  it("returns to the invitation link on the OrbitID server after signing in, and to no other page there", async () => {
    const accept = `${SERVER}/v1/client/organization_invitations/accept?ticket=tkt_1&signed_in=1`;
    for (const [target, followed] of [
      [accept, accept],
      [`${SERVER}/v1/client/elsewhere`, undefined],
      [accept.replace(SERVER, "https://evil.example"), undefined],
    ] as const) {
      window.history.replaceState(null, "", `/sign-in?redirect_url=${encodeURIComponent(target)}`);
      const harness = setupAuth({ signedIn: false });
      Object.assign(harness.instance, { fapi: { baseUrl: SERVER } });
      makeSignIn(harness.instance, { create: { status: "complete", createdSessionId: "sess_1" } });
      const view = renderSignIn(harness);
      fireEvent.change(await screen.findByLabelText(/Email address/), { target: { value: "ada@example.com" } });
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
      await waitFor(() => expect(harness.instance.setActiveCalls.length).toBe(1));
      expect(harness.instance.navigations.at(-1)?.to).toBe(followed);
      view.unmount();
    }
  });

  it("marks the last-used provider in the icon-only variant", async () => {
    const environment = authEnvironment();
    environment.userSettings.social = {
      google: { enabled: true, name: "Google", strategy: "oauth_google", authenticatable: true, logoUrl: "" },
      github: { enabled: true, name: "GitHub", strategy: "oauth_github", authenticatable: true, logoUrl: "" },
      gitlab: { enabled: true, name: "GitLab", strategy: "oauth_gitlab", authenticatable: true, logoUrl: "" },
      bitbucket: { enabled: true, name: "Bitbucket", strategy: "oauth_bitbucket", authenticatable: true, logoUrl: "" },
    };
    const harness = setupAuth({ signedIn: false, environment });
    harness.instance.lastUsedStrategy = "oauth_github";
    makeSignIn(harness.instance);
    renderSignIn(harness);

    const github = await screen.findByTestId("social-button-github");
    // No room for a text badge on an icon button: a dot plus an accessible name keeps the feature.
    expect(github.getAttribute("aria-label")).toBe("GitHub, Last used");
    expect(within(github).getByTestId("social-last-used-github")).toBeTruthy();
    const google = screen.getByTestId("social-button-google");
    expect(google.getAttribute("aria-label")).toBe("Google");
    expect(within(google).queryByTestId("social-last-used-google")).toBeNull();
  });
});
