import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OrbitIDProvider } from "../../../provider";
import { SignUp } from "../index";
import { authEnvironment, authUser, coldLoad, enterOtp, makeSignIn, makeSignUp, transferableSignIn, renderAuth, setupAuth, verificationOf, SESSION_ID } from "./fake-auth";
import { resetStepTransitions } from "../_shared/use-step";

describe("SignUp opened from a link", () => {
  afterEach(() => {
    resetStepTransitions();
    window.history.replaceState(null, "", "/");
  });

  function renderStrict({ instance }: ReturnType<typeof setupAuth>, form: React.ReactNode) {
    return render(<StrictMode><OrbitIDProvider publishableKey={instance.publishableKey} orbit={instance}>{form}</OrbitIDProvider></StrictMode>);
  }

  /** A sign-up this browser left at the code step. */
  function unfinished(harness: ReturnType<typeof setupAuth>, emailAddress: string, sent = true) {
    const signUp = makeSignUp(harness.instance, {});
    return Object.assign(signUp, {
      status: "missing_requirements",
      emailAddress,
      unverifiedFields: ["email_address"],
      missingFields: [],
      verifications: { emailAddress: verificationOf("email_code", sent) },
    });
  }

  it("retries a failed transfer, then edits the same invited sign-up after Back", async () => {
    const harness = setupAuth({ signedIn: false });
    const signUp = unfinished(harness, "new@example.com", false);
    vi.mocked(signUp.create).mockRejectedValueOnce({ errors: [{ code: "invalid_input", message: "Try again" }] });
    signUp.update = vi.fn(async () => signUp);
    coldLoad(harness, "/sign-up?__orbit_ticket=tkt_2&transfer=1&__orbit_attempt=sia_1", { signIn: transferableSignIn(harness.instance) });
    renderAuth(<SignUp routing="virtual" />, harness);
    fireEvent.change(await screen.findByLabelText(/Email address/), { target: { value: "new@example.com" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await screen.findByText("Try again");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await screen.findByRole("button", { name: "Back" });
    expect(window.location.search).toBe("?__orbit_ticket=tkt_2&__orbit_attempt=sua_1");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByText(/Nobody here uses/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "new@example.com" } });
    fireEvent.change(screen.getByLabelText(/First name/), { target: { value: "Ada" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "An0ther-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await screen.findByRole("button", { name: "Verify email" });
    expect(signUp.create).toHaveBeenCalledTimes(2);
    expect(signUp.create).toHaveBeenLastCalledWith(expect.objectContaining({ ticket: "tkt_2", transfer: true, transferSignInId: "sia_1" }));
    expect(signUp.update).toHaveBeenCalledWith({ emailAddress: "new@example.com", firstName: "Ada", password: "An0ther-Secret!" });
    expect(signUp.prepareEmailAddressVerification).toHaveBeenCalledTimes(2);
  });

  it.each(["expired", "replaced"])("stops if the transferred sign-up is %s before a retry", async (reason) => {
    const harness = setupAuth({ signedIn: false });
    const signUp = unfinished(harness, "new@example.com", false);
    coldLoad(harness, "/sign-up?__orbit_ticket=tkt_2&transfer=1&identifier=new%40example.com&__orbit_attempt=sia_1", { signIn: transferableSignIn(harness.instance) });
    renderAuth(<SignUp routing="virtual" />, harness);
    fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    const current = makeSignUp(harness.instance);
    if (reason === "expired") current.abandonAt = Date.now() - 1000;
    else current.id = "sua_2";
    current.update = vi.fn(async () => current);
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "An0ther-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText(/reload the page/i)).toBeTruthy();
    expect(signUp.create).toHaveBeenCalledTimes(1);
    expect(current.create).not.toHaveBeenCalled();
    expect(current.update).not.toHaveBeenCalled();
  });

  it.each(["current", "expired", "replaced"])("keeps the transfer bound to Back across path remounts (%s)", async (state) => {
    const harness = setupAuth({ signedIn: false });
    const signUp = unfinished(harness, "new@example.com");
    signUp.externalAccountVerification = { ...verificationOf("oauth_google"), status: "verified" };
    const start = "/sign-up?__orbit_ticket=tkt_2&identifier=new%40example.com";
    coldLoad(harness, `${start}&transfer=1&__orbit_attempt=sia_1`, { signIn: transferableSignIn(harness.instance) });
    const submit = async () => {
      fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    };
    const first = renderAuth(<SignUp routing="path" />, harness);
    await submit();
    await screen.findByRole("button", { name: "Verify email" });
    expect(signUp.create).toHaveBeenCalledWith(expect.objectContaining({ ticket: "tkt_2", transfer: true, transferSignInId: "sia_1" }));
    first.unmount();

    window.history.replaceState(null, "", harness.instance.navigations.at(-1)!.to);
    harness.instance.client = { ...harness.instance.client!, signUp };
    const verify = renderAuth(<SignUp routing="path" />, harness);
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(harness.instance.navigations.at(-1)?.to).toBe(start);
    verify.unmount();

    const current = state === "replaced" ? makeSignUp(harness.instance) : signUp;
    if (state === "replaced") current.id = "sua_2";
    if (state === "expired") current.abandonAt = Date.now() - 1;
    current.update = vi.fn(async () => current);
    window.history.replaceState(null, "", start);
    harness.instance.client = { ...harness.instance.client!, signUp: current };
    renderAuth(<SignUp routing="path" />, harness);
    await submit();
    if (state === "current") {
      await screen.findByRole("button", { name: "Verify email" });
      expect(signUp.update).toHaveBeenCalledWith({ emailAddress: "new@example.com", password: "Sup3r-Secret!" });
    } else {
      expect(await screen.findByText(/reload the page/i)).toBeTruthy();
      expect(current.update).not.toHaveBeenCalled();
      if (state === "replaced") expect(current.create).not.toHaveBeenCalled();
    }
    expect(signUp.create).toHaveBeenCalledTimes(1);
  });

  it.each(["verified", "expired"])("does not resume a newer invitation from a superseded %s link", async (status) => {
    const harness = setupAuth({ signedIn: false });
    const signUp = unfinished(harness, "second@example.com", false);
    signUp.id = "sua_2";
    signUp.update = vi.fn(async () => signUp);
    const query = "__orbit_ticket=first&identifier=first%40example.com&redirect_url=%2Ffirst&__orbit_attempt=sua_1";
    coldLoad(harness, `/sign-up?${query}&__orbit_status=${status}`, { signUp });
    renderAuth(<SignUp />, harness);
    expect(await screen.findByText(/link has expired/i)).toBeTruthy();
    expect(screen.queryByText(/second@example.com/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(signUp.prepareEmailAddressVerification).not.toHaveBeenCalled();
    expect(signUp.update).not.toHaveBeenCalled();
    expect(harness.instance.navigations).toEqual([]);
  });

  it("checks the link again if the sign-up is replaced while editing the remaining fields", async () => {
    const harness = setupAuth({ signedIn: false });
    const signUp = unfinished(harness, "first@example.com");
    Object.assign(signUp, { missingFields: ["password"], unverifiedFields: [] });
    coldLoad(harness, "/sign-up?__orbit_status=verified&__orbit_attempt=sua_1", { signUp });
    renderAuth(<SignUp routing="virtual" />, harness);
    fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    const replacement = makeSignUp(harness.instance);
    replacement.id = "sua_2";
    replacement.update = vi.fn(async () => replacement);
    harness.instance.client!.signUp = replacement;
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(/link has expired/i)).toBeTruthy();
    expect(replacement.update).not.toHaveBeenCalled();
  });

  it("does not switch to another sign-up when the waiting tab polls or resends", async () => {
    const harness = setupAuth({ signedIn: false });
    const signUp = unfinished(harness, "first@example.com");
    signUp.verifications.emailAddress = verificationOf("email_link", true);
    harness.instance.client!.signUp = signUp;
    renderAuth(<SignUp routing="virtual" />, harness);
    const poll = await screen.findByRole("button", { name: /already clicked/ });
    const replacement = unfinished(harness, "second@example.com");
    replacement.id = "sua_2";
    harness.instance.client = { ...harness.instance.client!, signUp: replacement };
    fireEvent.click(poll);
    expect(await screen.findByText(/link has expired/i)).toBeTruthy();
    expect(screen.queryByText(/second@example.com/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Resend/ }));
    expect(replacement.prepareEmailAddressVerification).not.toHaveBeenCalled();
  });

  it("explains an expired email link and waits for an explicit resend", async () => {
    const harness = setupAuth({ signedIn: false });
    const signUp = unfinished(harness, "new@example.com");
    Object.assign(signUp, {
      verifications: { emailAddress: { ...verificationOf("email_link"), status: "expired", expireAt: Date.now() - 1000 } },
    });
    coldLoad(harness, "/sign-up?__orbit_ticket=tkt_2&__orbit_attempt=sua_1&__orbit_status=expired", { signUp });
    renderAuth(<SignUp routing="virtual" />, harness);
    const resend = await screen.findByRole("button", { name: /Resend/ });
    expect(screen.getByText(/has expired/)).toBeTruthy();
    expect(signUp.prepareEmailAddressVerification).not.toHaveBeenCalled();
    fireEvent.click(resend);
    await waitFor(() => expect(signUp.prepareEmailAddressVerification).toHaveBeenCalledTimes(1));
    expect(signUp.prepareEmailAddressVerification).toHaveBeenCalledWith({
      strategy: "email_link",
      redirectUrl: `${window.location.origin}/sign-up?__orbit_ticket=tkt_2`,
    });
    expect(screen.queryByText(/has expired/)).toBeNull();
  });

  it("starts a new invitation afresh, whatever this browser left unfinished", async () => {
    for (const loaded of [false, true]) {
      const harness = setupAuth({ signedIn: false });
      const signUp = unfinished(harness, "old@example.com");
      coldLoad(harness, "/sign-up?__orbit_ticket=tkt_2&identifier=new%40example.com", { signUp });
      harness.instance.loaded = loaded;
      harness.instance.client!.signUp = signUp;
      const view = renderAuth(<SignUp routing="virtual" />, harness);
      const email = (await screen.findByLabelText(/Email address/)) as HTMLInputElement;
      expect(email.value).toBe("new@example.com");
      fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
      await waitFor(() => expect(signUp.create).toHaveBeenCalledWith(expect.objectContaining({ ticket: "tkt_2" })));
      view.unmount();
    }
  });

  it("keeps the sign-up when a router remounts the page on a later step", async () => {
    window.history.replaceState(null, "", "/sign-up/verify-email-code?__orbit_ticket=tkt_2");
    const harness = setupAuth({ signedIn: false });
    harness.instance.client!.signUp = unfinished(harness, "new@example.com");
    renderAuth(<SignUp />, harness);
    expect(await screen.findByText(/new@example\.com/)).toBeTruthy();
  });

  it("continues the sign-up a provider returned to, and sends the code if nobody has", async () => {
    for (const sent of [false, true]) {
      const harness = setupAuth({ signedIn: false });
      const signUp = unfinished(harness, "new@example.com", sent);
      coldLoad(harness, "/sign-up?__orbit_ticket=tkt_2&__orbit_status=missing_requirements&__orbit_attempt=sua_1", { signUp });
      const view = renderAuth(<SignUp routing="virtual" />, harness);
      expect(await screen.findByRole("button", { name: "Verify email" })).toBeTruthy();
      await waitFor(() => expect(signUp.prepareEmailAddressVerification).toHaveBeenCalledTimes(sent ? 0 : 1));
      // A mistyped or outdated address is not a dead end.
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(await screen.findByRole("button", { name: "Create account" })).toBeTruthy();
      view.unmount();
    }
  });

  it("finishes an invited sign-up in a restricted app even if the page it returned through lost the ticket", async () => {
    const environment = authEnvironment();
    environment.authConfig.signUpMode = "restricted";
    for (const underWay of [true, false]) {
      const harness = setupAuth({ signedIn: false, environment });
      const signUp = unfinished(harness, "new@example.com");
      Object.assign(signUp, { missingFields: ["password"], unverifiedFields: [] });
      coldLoad(harness, `/sign-up${underWay ? "?__orbit_status=missing_requirements&__orbit_attempt=sua_1" : ""}`, { signUp });
      const view = renderAuth(<SignUp routing="virtual" />, harness);
      if (underWay) expect(await screen.findByLabelText(/^Password/)).toBeTruthy();
      else expect(await screen.findByText(/Sign up is restricted/)).toBeTruthy();
      view.unmount();
    }
  });

  it("leaves for the provider without calling that off", async () => {
    const environment = authEnvironment();
    environment.userSettings.social = {
      google: { enabled: true, name: "Google", strategy: "oauth_google", authenticatable: true, logoUrl: "" },
    };
    environment.authConfig.legalConsentRequired = true;
    const harness = setupAuth({ signedIn: false, environment });
    const signUp = makeSignUp(harness.instance, {});
    signUp.authenticateWithRedirect = vi.fn(async () => signUp);
    Object.assign(signUp, { status: "missing_requirements", missingFields: ["password"] });
    window.history.replaceState(null, "", "/sign-up?__orbit_ticket=tkt_2");
    renderAuth(<SignUp />, harness);
    const google = await screen.findByRole("button", { name: /Google/ });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(google);
    await waitFor(() =>
      expect(signUp.authenticateWithRedirect).toHaveBeenCalledWith(expect.objectContaining({ ticket: "tkt_2", legalAccepted: true })),
    );
    await waitFor(() => expect(screen.getByRole("button", { name: /Google/ }).hasAttribute("disabled")).toBe(false));
    expect(harness.instance.navigations).toEqual([]);
  });

  it("goes on to the next step once the emailed link was opened, and sends the next code unless another tab did", async () => {
    for (const sent of [false, true]) {
      const harness = setupAuth({ signedIn: false });
      const signUp = unfinished(harness, "new@example.com");
      signUp.preparePhoneNumberVerification = vi.fn(async () => signUp);
      Object.assign(signUp, { phoneNumber: "+15551234567", verifications: { emailAddress: verificationOf("email_link", true) } });
      coldLoad(harness, "/sign-up?__orbit_status=missing_requirements&__orbit_attempt=sua_1", { signUp });
      const refreshClient = vi.fn(async () => harness.instance.emit());
      Object.assign(harness.instance, { refreshClient });
      const view = renderAuth(<SignUp routing="virtual" />, harness);
      const clicked = await screen.findByRole("button", { name: /already clicked/ });
      fireEvent.click(clicked);
      await waitFor(() => expect(refreshClient).toHaveBeenCalledTimes(1));
      expect(signUp.preparePhoneNumberVerification).not.toHaveBeenCalled();
      // Asking is not sending: a link nobody has opened yet stays valid.
      expect(signUp.prepareEmailAddressVerification).not.toHaveBeenCalled();

      Object.assign(signUp, {
        unverifiedFields: ["phone_number"],
        verifications: {
          emailAddress: { status: "verified", strategy: "email_link", attempts: 1, expireAt: null },
          ...(sent ? { phoneNumber: verificationOf("phone_code", true) } : {}),
        },
      });
      await act(async () => void fireEvent.click(clicked));
      expect(await screen.findByText(/555/)).toBeTruthy();
      expect(signUp.preparePhoneNumberVerification).toHaveBeenCalledTimes(sent ? 0 : 1);
      view.unmount();
    }
  });

  it("sends the phone its code once the emailed one was entered, and shows that step even if sending fails", async () => {
    for (const fails of [false, true]) {
      const harness = setupAuth({ signedIn: false });
      const signUp = unfinished(harness, "new@example.com");
      signUp.attemptEmailAddressVerification = vi.fn(async () => {
        Object.assign(signUp, {
          phoneNumber: "+15551234567",
          unverifiedFields: ["phone_number"],
          verifications: { emailAddress: { status: "verified", strategy: "email_code", attempts: 1, expireAt: null } },
        });
        harness.instance.emit();
        return signUp;
      });
      signUp.preparePhoneNumberVerification = vi.fn(async () => {
        if (fails) throw { errors: [{ code: "sms_failed", message: "No SMS today" }] };
        return signUp;
      });
      coldLoad(harness, "/sign-up?__orbit_status=missing_requirements&__orbit_attempt=sua_1", { signUp });
      const view = renderAuth(<SignUp routing="virtual" />, harness);
      await screen.findByRole("button", { name: "Verify email" });
      act(() => enterOtp("424242"));
      fireEvent.click(screen.getByRole("button", { name: "Verify email" }));
      await waitFor(() => expect(signUp.preparePhoneNumberVerification).toHaveBeenCalledTimes(1));
      expect(await screen.findByText(/555/)).toBeTruthy();
      expect(Boolean(screen.queryByText("No SMS today"))).toBe(fails);
      view.unmount();
    }
  });

  it("lets a new account enrol its second factor in a closed app, with no ticket left in the URL", async () => {
    for (const mode of ["restricted", "waitlist"]) {
      const environment = authEnvironment();
      environment.authConfig.signUpMode = mode as "restricted";
      const harness = setupAuth({
        environment,
        user: authUser({ verifyTOTP: vi.fn(async () => ({ verified: true, backupCodes: ["A1B2-C3D4"] })) }),
      });
      harness.session.status = "pending";
      window.history.replaceState(null, "", "/sign-up");
      const view = renderAuth(<SignUp routing="virtual" />, harness);
      await screen.findByText("Set up two-factor authentication");
      await waitFor(() => expect(document.querySelector("input[data-input-otp]")).toBeTruthy());
      act(() => enterOtp("123456"));
      const done = await screen.findByRole("button", { name: "Continue" });
      act(() => {
        harness.session.status = "active";
        harness.instance.emit();
      });
      fireEvent.click(done);
      expect(await screen.findByText(/account is ready/i)).toBeTruthy();
      view.unmount();
    }
  });

  it("redirects a completed sign-up only once in Strict Mode", async () => {
    for (const [query, followed] of [["", undefined], ["&redirect_url=%2Fwelcome", "/welcome"]] as const) {
      const harness = setupAuth();
      window.history.replaceState(null, "", `/sign-up?__orbit_ticket=tkt_2${query}&__orbit_status=complete`);
      const view = renderStrict(harness, <SignUp />);
      expect(await screen.findByText(/account is ready/i)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
      expect(harness.instance.navigations.map(({ to }) => to)).toEqual(followed ? [followed] : []);
      view.unmount();
    }
  });

  it("sends a link where the instance verifies by link only, whatever the unsent verification says", async () => {
    const environment = authEnvironment();
    environment.userSettings.attributes.emailAddress!.verifications = ["email_link"];
    const harness = setupAuth({ signedIn: false, environment });
    const signUp = unfinished(harness, "new@example.com", false);
    Object.assign(signUp, { missingFields: ["password"] });
    signUp.update = vi.fn(async () => {
      Object.assign(signUp, { missingFields: [] });
      harness.instance.emit();
      return signUp;
    });
    coldLoad(harness, "/sign-up?__orbit_ticket=tkt_2&__orbit_status=missing_requirements&__orbit_attempt=sua_1", { signUp });
    renderAuth(<SignUp routing="virtual" />, harness);
    fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(signUp.prepareEmailAddressVerification).toHaveBeenCalledWith({
        strategy: "email_link",
        redirectUrl: `${window.location.origin}/sign-up?__orbit_ticket=tkt_2`,
      }),
    );
    expect(await screen.findByRole("button", { name: /already clicked/ })).toBeTruthy();
  });

  it("hands over the invitation's destination, not the app's default one", async () => {
    const harness = setupAuth({ signedIn: false });
    const buildSignInUrl = vi.fn(({ redirectUrl = "/default" }: { redirectUrl?: string } = {}) => `/sign-in?redirect_url=${encodeURIComponent(redirectUrl)}`);
    Object.assign(harness.instance, { buildSignInUrl });
    const signIn = Object.assign(makeSignIn(harness.instance), { status: "needs_second_factor" as const });
    coldLoad(harness, "/sign-up?redirect_url=%2Fwelcome&__orbit_status=needs_second_factor&__orbit_attempt=sia_1", { signIn });
    renderAuth(<SignUp routing="virtual" />, harness);
    await waitFor(() =>
      expect(harness.instance.navigations.at(-1)?.to).toBe("/sign-in?redirect_url=%2Fwelcome&__orbit_status=needs_second_factor&__orbit_attempt=sia_1"),
    );
  });

  it("opens a second invitation at the start, right after the first one moved on", async () => {
    window.history.replaceState(null, "", "/sign-up?__orbit_ticket=tkt_1&identifier=one%40example.com");
    const harness = setupAuth({ signedIn: false });
    const signUp = makeSignUp(harness.instance, {
      create: {
        status: "missing_requirements",
        emailAddress: "one@example.com",
        unverifiedFields: ["email_address"],
        missingFields: [],
        verifications: { emailAddress: verificationOf("email_code") },
      },
    });
    harness.instance.client!.signUp = signUp;
    const view = renderAuth(<SignUp />, harness);
    fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(harness.instance.navigations.at(-1)?.to).toContain("/sign-up/verify-email-code"));
    view.unmount();

    window.history.replaceState(null, "", "/sign-up?__orbit_ticket=tkt_2&identifier=two%40example.com");
    renderAuth(<SignUp />, harness);
    expect(((await screen.findByLabelText(/Email address/)) as HTMLInputElement).value).toBe("two@example.com");
  });

  it("asks for consent that is still missing, and sends it", async () => {
    const harness = setupAuth({ signedIn: false });
    const signUp = unfinished(harness, "new@example.com");
    signUp.update = vi.fn(async () => signUp);
    Object.assign(signUp, { missingFields: ["legal_accepted", "password"], unverifiedFields: [] });
    coldLoad(harness, "/sign-up?__orbit_ticket=tkt_2&__orbit_status=missing_requirements&__orbit_attempt=sua_1", { signUp });
    renderAuth(<SignUp routing="virtual" />, harness);
    fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(signUp.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(signUp.update).toHaveBeenCalledWith({ legalAccepted: true, password: "Sup3r-Secret!" }));
  });

  it("goes on from an older step's URL instead of verifying the address again", async () => {
    window.history.replaceState(null, "", "/sign-up/verify-email-code?__orbit_ticket=tkt_2");
    const harness = setupAuth({ signedIn: false });
    const signUp = unfinished(harness, "new@example.com");
    signUp.preparePhoneNumberVerification = vi.fn(async () => signUp);
    Object.assign(signUp, {
      phoneNumber: "+15551234567",
      unverifiedFields: ["phone_number"],
      verifications: { emailAddress: { status: "verified", strategy: "email_code", attempts: 1, expireAt: Date.now() - 1000 } },
    });
    harness.instance.client!.signUp = signUp;
    renderAuth(<SignUp />, harness);
    expect(await screen.findByText(/555/)).toBeTruthy();
    expect(signUp.prepareEmailAddressVerification).not.toHaveBeenCalled();
    expect(signUp.preparePhoneNumberVerification).toHaveBeenCalledTimes(1);
  });

  it("follows the invitation link afterwards, which leads on to a page elsewhere", async () => {
    const accept = "https://auth.example.com/v1/client/organization_invitations/accept?ticket=tkt_2&signed_in=1";
    window.history.replaceState(null, "", `/sign-up?__orbit_ticket=tkt_2&redirect_url=${encodeURIComponent(accept)}`);
    const harness = setupAuth({ signedIn: false });
    Object.assign(harness.instance, { fapi: { baseUrl: "https://auth.example.com" } });
    makeSignUp(harness.instance, { create: { status: "complete", createdSessionId: SESSION_ID } });
    renderAuth(<SignUp routing="virtual" />, harness);
    fireEvent.change(await screen.findByLabelText(/Email address/), { target: { value: "new@example.com" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(harness.instance.navigations.at(-1)?.to).toBe(accept));
  });

  it("starts over on a step whose sign-up is gone", async () => {
    const harness = setupAuth({ signedIn: false });
    coldLoad(harness, "/sign-up/continue?__orbit_ticket=tkt_2", { signUp: null });
    renderAuth(<SignUp />, harness);
    expect(await screen.findByRole("button", { name: "Create account" })).toBeTruthy();
  });

  it("says why a provider sign-up was refused, in its own words, and offers the form again", async () => {
    const harness = setupAuth({ signedIn: false });
    const signUp = unfinished(harness, "other@example.com");
    coldLoad(harness, "/sign-up?__orbit_ticket=tkt_2&__orbit_error=sign_up_restricted&__orbit_error_message=Call+555", { signUp });
    renderAuth(<SignUp routing="virtual" />, harness);
    expect(await screen.findByText(/Sign.?up is restricted/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create account" })).toBeTruthy();
    expect(screen.queryByText(/Call 555/)).toBeNull();
  });

  it.each(["needs_first_factor", "needs_new_password", "needs_second_factor"] as const)(
    "hands over %s to sign-in only once in Strict Mode", async (status) => {
      const harness = setupAuth({ signedIn: false });
      const signIn = Object.assign(makeSignIn(harness.instance), { status });
      coldLoad(harness, `/sign-up?redirect_url=%2Fwelcome&__orbit_status=${status}&__orbit_attempt=sia_1`, { signIn });
      renderStrict(harness, <SignUp routing="virtual" signInUrl="/login" />);
      await waitFor(() =>
        expect(harness.instance.navigations).toEqual([
          { to: `/login?redirect_url=%2Fwelcome&__orbit_status=${status}&__orbit_attempt=sia_1`, options: { replace: true } },
        ]),
      );
      expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
    },
  );
});
