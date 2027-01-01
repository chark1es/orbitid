import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { SignIn } from "../index";
import { resetStepTransitions } from "../_shared/use-step";
import { authEnvironment, coldLoad, enterOtp, makeSignIn, renderAuth, setupAuth, SESSION_ID, verificationOf } from "./fake-auth";

function renderSignIn(
  harness: ReturnType<typeof setupAuth>,
  props: Partial<Parameters<typeof SignIn>[0]> = {},
) {
  return renderAuth(<SignIn routing="virtual" {...props} />, harness);
}

describe("SignIn second factor", () => {
  const accept = "https://auth.example.com/v1/client/organization_invitations/accept?ticket=inv&signed_in=1";
  const sorted = `?__orbit_attempt=sia_1&redirect_url=${encodeURIComponent(accept)}`;
  it.each([
    ["path", undefined, "/sign-in/factor-two/?__orbit_attempt=sia_1"],
    ["path", "/sign-in/", "/sign-in/factor-two/?__orbit_attempt=sia_1"],
    ["path", "/", "/factor-two/?__orbit_attempt=sia_1"],
    ["path", "/sign-in", `/sign-in/factor-two${sorted}`],
    ["hash", "/sign-in", `/sign-in${sorted}#/factor-two`],
  ] as const)("resumes factor two without navigating after %s canonicalization at %s (%s)", async (routing, path, url) => {
    onTestFinished(() => {
      resetStepTransitions();
      window.history.replaceState(null, "", "/");
    });
    const page = setupAuth({ signedIn: false });
    const signIn = Object.assign(makeSignIn(page.instance), {
      status: "needs_second_factor" as const,
      supportedSecondFactors: [{ strategy: "totp" as const }],
    });
    coldLoad(page, url, { signIn });
    const first = renderAuth(<SignIn routing={routing} path={path} />, page);
    await screen.findByText("Verify your identity");
    first.unmount();
    renderAuth(<SignIn routing={routing} path={path} />, page);
    await screen.findByText("Verify your identity");
    expect(page.instance.navigations).toEqual([]);
  });

  it.each([
    ["hash", "/sign-in", "/sign-in?__orbit_attempt=sia_1#/factor-two"],
    ["hash", "/sign-in/", "/sign-in?__orbit_attempt=sia_1#/factor-two"],
    ["hash", "/", "/?__orbit_attempt=sia_1#/factor-two"],
    ["path", "/sign-in/", "/sign-in/factor-two?__orbit_attempt=sia_1"],
    ["path", "/", "/factor-two?__orbit_attempt=sia_1"],
  ] as const)("navigates only once to factor two with %s routing at %s", async (routing, path, target) => {
    onTestFinished(() => {
      resetStepTransitions();
      window.history.replaceState(null, "", "/");
    });
    const harness = setupAuth({ signedIn: false });
    const { instance } = harness;
    instance.client!.signIn = Object.assign(makeSignIn(instance), {
      status: "needs_second_factor" as const,
      supportedSecondFactors: [{ strategy: "totp" as const }],
    });
    window.history.replaceState(null, "", path);
    const first = renderSignIn(harness, { routing, path });
    expect(instance.navigations.map(({ to }) => to)).toEqual([target]);
    first.unmount();
    window.history.replaceState(null, "", target);
    renderSignIn(harness, { routing, path });
    await screen.findByText("Verify your identity");
    expect(instance.navigations.map(({ to }) => to)).toEqual([target]);
  });

  it("verifies a TOTP second factor", async () => {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance, {
      create: {
        status: "needs_second_factor",
        identifier: "ada@example.com",
        supportedSecondFactors: [{ strategy: "totp" }],
      },
      attemptSecondFactor: { status: "complete", createdSessionId: SESSION_ID },
    });
    renderSignIn(harness);

    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Verify your identity")).toBeTruthy();
    act(() => enterOtp("654321"));
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() => expect(signIn.attemptSecondFactor).toHaveBeenCalledWith(
      expect.objectContaining({ strategy: "totp", code: "654321" }),
    ));
    await waitFor(() => expect(harness.instance.setActiveCalls.length).toBe(1));
  });

  it("keeps the factor-two step when the router remounts before the URL catches up", async () => {
    // The Next.js App Router remounts the catch-all auth page before it updates window.location: the new
    // mount still sees the URL of the step it just left (/sign-in/factor-one). That stale slug must not
    // pull the flow back to the password form when the sign-in resource says needs_second_factor.
    window.history.pushState({}, "", "/sign-in/factor-one");
    try {
      const harness = setupAuth({ signedIn: false });
      const signIn = makeSignIn(harness.instance, {
        attemptFirstFactor: { status: "needs_second_factor", supportedSecondFactors: [{ strategy: "totp" }] },
        attemptSecondFactor: { status: "complete", createdSessionId: SESSION_ID },
      });
      Object.assign(signIn, {
        status: "needs_first_factor",
        identifier: "ada@example.com",
        supportedFirstFactors: [{ strategy: "password" }],
      });
      harness.instance.client!.signIn = signIn;

      const view = renderAuth(<SignIn routing="path" path="/sign-in" />, harness);
      fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "correct horse" } });
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      await waitFor(() => expect(harness.instance.navigations.at(-1)?.to).toBe("/sign-in/factor-two?__orbit_attempt=sia_1"));

      view.unmount();
      renderAuth(<SignIn routing="path" path="/sign-in" />, harness);

      expect(await screen.findByText("Verify your identity")).toBeTruthy();
      expect(screen.queryByLabelText(/^Password/)).toBeNull();
      expect(document.querySelector("input[data-input-otp]")).toBeTruthy();

      act(() => enterOtp("654321"));
      fireEvent.click(screen.getByRole("button", { name: "Verify" }));
      await waitFor(() =>
        expect(signIn.attemptSecondFactor).toHaveBeenCalledWith(
          expect.objectContaining({ strategy: "totp", code: "654321" }),
        ),
      );
      await waitFor(() => expect(harness.instance.setActiveCalls.length).toBe(1));
    } finally {
      window.history.pushState({}, "", "/");
    }
  });

  it("submits a backup code picked from the second-factor method list", async () => {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance, {
      create: {
        status: "needs_first_factor",
        supportedFirstFactors: [{ strategy: "password" }],
        identifier: "ada@example.com",
      },
      attemptFirstFactor: {
        status: "needs_second_factor",
        supportedSecondFactors: [{ strategy: "totp" }, { strategy: "backup_code" }],
      },
      attemptSecondFactor: { status: "complete", createdSessionId: SESSION_ID },
    });
    renderSignIn(harness);

    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "correct horse" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("Verify your identity")).toBeTruthy();

    fireEvent.click(screen.getByRole("combobox", { name: "Use another method" }));
    fireEvent.click(await screen.findByRole("option", { name: "Backup code" }));
    // A backup code is not a six-digit OTP: it needs a plain text field.
    expect(document.querySelector("input[data-input-otp]")).toBeNull();
    fireEvent.change(screen.getByLabelText("Verification code"), { target: { value: "ABCD1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() =>
      expect(signIn.attemptSecondFactor).toHaveBeenCalledWith(
        expect.objectContaining({ strategy: "backup_code", code: "ABCD1234" }),
      ),
    );
    await waitFor(() => expect(harness.instance.setActiveCalls.length).toBe(1));
  });

  it("uses six digits for TOTP and the configured length for a text-message second factor", async () => {
    const environment = authEnvironment();
    environment.authConfig.verificationCodeLength = 8;
    const harness = setupAuth({ signedIn: false, environment });
    const signIn = makeSignIn(harness.instance, {
      create: {
        status: "needs_first_factor",
        supportedFirstFactors: [{ strategy: "password" }],
        identifier: "ada@example.com",
      },
      attemptFirstFactor: {
        status: "needs_second_factor",
        supportedSecondFactors: [{ strategy: "totp" }, { strategy: "phone_code", phone_number_id: "idn_p1" }],
      },
      prepareSecondFactor: { status: "needs_second_factor" },
      attemptSecondFactor: { status: "complete", createdSessionId: SESSION_ID },
    });
    renderSignIn(harness);

    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "correct horse" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("Verify your identity")).toBeTruthy();

    expect(screen.getByLabelText("Verification code").getAttribute("maxlength")).toBe("6");
    fireEvent.click(screen.getByRole("combobox", { name: "Use another method" }));
    fireEvent.click(await screen.findByRole("option", { name: "Text message code" }));
    await waitFor(() =>
      expect(signIn.prepareSecondFactor).toHaveBeenCalledWith(
        expect.objectContaining({ strategy: "phone_code", phoneNumberId: "idn_p1" }),
      ),
    );
    act(() => enterOtp("11223344"));
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    await waitFor(() =>
      expect(signIn.attemptSecondFactor).toHaveBeenCalledWith(
        expect.objectContaining({ strategy: "phone_code", code: "11223344" }),
      ),
    );
  });

  it.each([
    ["phone_code", "phoneNumberId", "phone_a", "phone_b", "***1234", "***5678"],
    ["email_code", "emailAddressId", "email_a", "email_b", "a***@example.com", "b***@example.com"],
  ])("resends to the default %s target until another is selected", async (strategy, field, a, b, first, second) => {
    const errors = vi.spyOn(console, "error");
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance, {
      create: {
        status: "needs_second_factor",
        supportedSecondFactors: [
          { strategy, [field]: a, safeIdentifier: first },
          { strategy, [field]: b, safeIdentifier: second, default: true },
        ],
      },
      prepareSecondFactor: { secondFactorVerification: verificationOf(strategy, true) },
    });
    renderSignIn(harness);
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const resend = await screen.findByRole("button", { name: /Resend/ });
    expect(signIn.prepareSecondFactor).toHaveBeenNthCalledWith(1, { strategy, [field]: b });
    await act(async () => void fireEvent.click(resend));
    expect(signIn.prepareSecondFactor).toHaveBeenNthCalledWith(2, { strategy, [field]: b });

    const picker = screen.getByRole("combobox", { name: "Use another method" });
    expect(picker.textContent).toContain(second);
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole("option", { name: (label) => label.includes(first) }));
    await waitFor(() => expect(signIn.prepareSecondFactor).toHaveBeenNthCalledWith(3, { strategy, [field]: a }));
    expect(picker.textContent).toContain(first);
    expect(errors.mock.calls.some(([message]) => /same key|unique.*key/i.test(message))).toBe(false);
  });

  it("keeps the prepared non-default phone across a path remount and resend", async () => {
    onTestFinished(() => {
      resetStepTransitions();
      window.history.replaceState(null, "", "/");
    });
    const page = setupAuth({ signedIn: false });
    const signIn = Object.assign(makeSignIn(page.instance, {
      prepareSecondFactor: ({ phoneNumberId }) => ({
        secondFactorVerification: { ...verificationOf("phone_code", true), phoneNumberId: String(phoneNumberId) },
      }),
    }), {
      status: "needs_second_factor" as const,
      supportedSecondFactors: [
        { strategy: "phone_code", phoneNumberId: "phone_a", safeIdentifier: "***1234" },
        { strategy: "phone_code", phoneNumberId: "phone_b", safeIdentifier: "***5678", default: true },
      ],
      secondFactorVerification: verificationOf("phone_code", true),
    });
    coldLoad(page, "/sign-in/factor-two?__orbit_attempt=sia_1", { signIn });
    const first = renderSignIn(page, { routing: "path", path: "/sign-in" });
    fireEvent.click(await screen.findByRole("combobox"));
    fireEvent.click(await screen.findByRole("option", { name: /1234/ }));
    const target = { strategy: "phone_code", phoneNumberId: "phone_a" };
    await waitFor(() => expect(signIn.prepareSecondFactor).toHaveBeenCalledExactlyOnceWith(target));
    first.unmount();

    renderSignIn(page, { routing: "path", path: "/sign-in" });
    expect((await screen.findByRole("combobox")).textContent).toContain("***1234");
    expect(signIn.prepareSecondFactor).toHaveBeenCalledOnce();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Resend/ })));
    expect(signIn.prepareSecondFactor).toHaveBeenNthCalledWith(2, target);
  });

  it.each([
    ["phone_code", "phoneNumberId", "Text message code"],
    ["email_code", "emailAddressId", "Email code"],
  ])("prepares the remaining %s on reload when the previous target was removed", async (strategy, field, label) => {
    onTestFinished(() => {
      resetStepTransitions();
      window.history.replaceState(null, "", "/");
    });
    const page = setupAuth({ signedIn: false });
    const target = { strategy, [field]: "remaining" };
    const signIn = Object.assign(makeSignIn(page.instance), {
      status: "needs_second_factor" as const,
      supportedSecondFactors: [target],
      secondFactorVerification: { ...verificationOf(strategy, true), [field]: "removed" },
    });
    coldLoad(page, "/sign-in/factor-two?__orbit_attempt=sia_1", { signIn });
    renderSignIn(page, { routing: "path", path: "/sign-in" });
    await waitFor(() => expect(signIn.prepareSecondFactor).toHaveBeenCalledExactlyOnceWith(target));
    expect(screen.getByText(label)).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Resend/ })));
    expect(signIn.prepareSecondFactor).toHaveBeenNthCalledWith(2, target);
  });

  it("resumes a sent phone code on the default phone without sending another automatically", async () => {
    const harness = setupAuth({ signedIn: false });
    const signIn = Object.assign(makeSignIn(harness.instance), {
      status: "needs_second_factor" as const,
      supportedSecondFactors: [
        { strategy: "phone_code", phoneNumberId: "phone_a" },
        { strategy: "phone_code", phoneNumberId: "phone_b", default: true },
      ],
      secondFactorVerification: verificationOf("phone_code", true),
    });
    harness.instance.client!.signIn = signIn;
    renderSignIn(harness);
    const resend = await screen.findByRole("button", { name: /Resend/ });
    expect(signIn.prepareSecondFactor).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(resend));
    expect(signIn.prepareSecondFactor).toHaveBeenCalledExactlyOnceWith({ strategy: "phone_code", phoneNumberId: "phone_b" });
    expect(screen.getByRole("combobox").textContent).toBe("Text message code (2)");
  });

  it("offers email as a second factor and prepares the code", async () => {
    const harness = setupAuth({ signedIn: false });
    const signIn = makeSignIn(harness.instance, {
      create: {
        status: "needs_second_factor",
        identifier: "ada@example.com",
        supportedSecondFactors: [{ strategy: "totp" }, { strategy: "email_code", emailAddressId: "idn_e1" }],
      },
      prepareSecondFactor: { status: "needs_second_factor" },
      attemptSecondFactor: { status: "complete", createdSessionId: SESSION_ID },
    });
    renderSignIn(harness);

    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Verify your identity")).toBeTruthy();
    // The method picker lists the email option next to the authenticator app.
    fireEvent.click(screen.getByRole("combobox", { name: "Use another method" }));
    fireEvent.click(await screen.findByRole("option", { name: "Email code" }));

    await waitFor(() => expect(signIn.prepareSecondFactor).toHaveBeenCalledWith(
      expect.objectContaining({ strategy: "email_code", emailAddressId: "idn_e1" }),
    ));
    // The email method is selected: the code goes out to the account's address.
    expect(screen.getByRole("combobox", { name: "Use another method" }).textContent).toContain("Email code");
    act(() => enterOtp("112233"));
    await waitFor(() => expect(signIn.attemptSecondFactor).toHaveBeenCalledWith(
      expect.objectContaining({ strategy: "email_code", code: "112233" }),
    ));
  });

  it("shows the trust-this-browser checkbox only when the environment enables it", async () => {
    const environment = authEnvironment();
    environment.authConfig.trustedDevices = { enabled: true, days: 7 };
    const harness = setupAuth({ signedIn: false, environment });
    const signIn = makeSignIn(harness.instance, {
      create: {
        status: "needs_second_factor",
        identifier: "ada@example.com",
        supportedSecondFactors: [{ strategy: "totp" }],
      },
      attemptSecondFactor: { status: "complete", createdSessionId: SESSION_ID },
    });
    renderSignIn(harness);

    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const checkbox = await screen.findByLabelText("Trust this browser for 7 days");
    expect((checkbox as HTMLInputElement).checked).toBe(true);
    act(() => enterOtp("654321"));
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() => expect(signIn.attemptSecondFactor).toHaveBeenCalledWith(
      expect.objectContaining({ strategy: "totp", code: "654321", trustDevice: true }),
    ));
  });

  it("hides the trust checkbox when trusted devices are disabled", async () => {
    const harness = setupAuth({ signedIn: false });
    makeSignIn(harness.instance, {
      create: {
        status: "needs_second_factor",
        identifier: "ada@example.com",
        supportedSecondFactors: [{ strategy: "totp" }],
      },
    });
    renderSignIn(harness);

    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Verify your identity")).toBeTruthy();
    expect(screen.queryByLabelText(/Trust this browser/)).toBeNull();
  });
});
