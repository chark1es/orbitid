import { StrictMode } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OrbitID } from "@orbitid/js";
import { OrbitIDProvider } from "../../../provider";
import { SignIn, SignUp } from "../index";
import { authEnvironment, authUser, coldLoad, enterOtp, makeSignIn, makeSignUp, mockNavigation, renderAuth, setupAuth, transferableSignIn, verificationOf, SESSION_ID } from "./fake-auth";
import { resetStepTransitions } from "../_shared/use-step";
import { fakeSession } from "../../../__tests__/helpers";

describe("SignUp", () => {
  it.each(["0123", "424242", "01234567"])("submits the required fields and verifies the email with %s", async (code) => {
    const environment = authEnvironment();
    environment.authConfig.verificationCodeLength = code.length;
    const harness = setupAuth({ signedIn: false, environment });
    const signUp = makeSignUp(harness.instance, {
      create: {
        status: "missing_requirements",
        emailAddress: "new@example.com",
        unverifiedFields: ["email_address"],
        missingFields: [],
        verifications: {
          emailAddress: { status: "unverified", strategy: "email_code", attempts: 0, expireAt: null },
        },
      },
      prepareEmailAddressVerification: {
        status: "missing_requirements",
        unverifiedFields: ["email_address"],
      },
      attemptEmailAddressVerification: { status: "complete", createdSessionId: SESSION_ID },
    });
    renderAuth(<SignUp routing="virtual" forceRedirectUrl="/welcome" />, harness);

    fireEvent.change(await screen.findByLabelText(/First name/), { target: { value: "Grace" } });
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "new@example.com" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => expect(signUp.create).toHaveBeenCalled());
    expect(signUp.create).toHaveBeenCalledWith(
      expect.objectContaining({
        emailAddress: "new@example.com",
        password: "Sup3r-Secret!",
        firstName: "Grace",
      }),
    );

    await waitFor(() => expect(document.querySelector("input[data-input-otp]")).toBeTruthy());
    expect(signUp.prepareEmailAddressVerification).toHaveBeenCalledWith(
      expect.objectContaining({ strategy: "email_code" }),
    );
    enterOtp(code.slice(0, -1));
    expect(screen.getByRole("button", { name: "Verify email" }).hasAttribute("disabled")).toBe(true);
    expect(signUp.attemptEmailAddressVerification).not.toHaveBeenCalled();
    enterOtp(code);

    await waitFor(() => expect(signUp.attemptEmailAddressVerification).toHaveBeenCalledWith(expect.objectContaining({ code, strategy: "email_code" })));
    await waitFor(() => expect(harness.instance.setActiveCalls.length).toBe(1));
    expect(harness.instance.navigations.at(-1)?.to).toBe("/welcome");
  });

  it("marks a missing required field as invalid and ties its message to the input", async () => {
    const harness = setupAuth({ signedIn: false });
    const signUp = makeSignUp(harness.instance, {});
    renderAuth(<SignUp routing="virtual" />, harness);

    const email = await screen.findByLabelText(/Email address/);
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => expect(email.getAttribute("aria-invalid")).toBe("true"));
    const describedBy = email.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)?.getAttribute("role")).toBe("alert");
    expect(signUp.create).not.toHaveBeenCalled();
  });

  it("enrols a second factor when required MFA leaves the session pending", async () => {
    const harness = setupAuth({ signedIn: false });
    const user = authUser({
      verifyTOTP: vi.fn(async () => ({ verified: true, backupCodes: ["A1B2-C3D4"] })),
    });
    harness.instance.user = user;
    const signUp = makeSignUp(harness.instance, {
      create: {
        status: "missing_requirements",
        emailAddress: "new@example.com",
        unverifiedFields: ["email_address"],
        missingFields: [],
        verifications: {
          emailAddress: { status: "unverified", strategy: "email_code", attempts: 0, expireAt: null },
        },
      },
      prepareEmailAddressVerification: {
        status: "missing_requirements",
        unverifiedFields: ["email_address"],
      },
      attemptEmailAddressVerification: () => {
        const pending = fakeSession({ id: SESSION_ID, status: "pending" });
        harness.instance.session = pending;
        harness.instance.client = {
          id: "client_1",
          sessions: [pending],
          lastActiveSessionId: SESSION_ID,
        } as typeof harness.instance.client;
        return { status: "complete", createdSessionId: SESSION_ID };
      },
    });
    renderAuth(<SignUp routing="virtual" forceRedirectUrl="/welcome" />, harness);

    fireEvent.change(await screen.findByLabelText(/First name/), { target: { value: "Grace" } });
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "new@example.com" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => expect(document.querySelector("input[data-input-otp]")).toBeTruthy());
    act(() => enterOtp("424242"));

    expect(await screen.findByText("Set up two-factor authentication")).toBeTruthy();
    expect(await screen.findByTestId("setup-two-factor-qr")).toBeTruthy();
    expect(signUp.create).toHaveBeenCalled();
    expect(harness.instance.setActiveCalls).toHaveLength(0);
    expect(harness.instance.navigations.map((entry) => entry.to)).not.toContain("/welcome");

    act(() => enterOtp("123456"));
    await waitFor(() => expect(user.verifyTOTP).toHaveBeenCalledWith({ code: "123456" }));
    harness.instance.session!.status = "active";
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await waitFor(() => expect(harness.instance.setActiveCalls).toHaveLength(1));
    await waitFor(() => expect(harness.instance.navigations.at(-1)?.to).toBe("/welcome"));
  });

  it("requires first and last name when the instance settings do", async () => {
    const environment = authEnvironment();
    environment.userSettings.attributes.firstName!.required = true;
    environment.userSettings.attributes.lastName!.required = true;
    const harness = setupAuth({ signedIn: false, environment });
    const signUp = makeSignUp(harness.instance, {});
    renderAuth(<SignUp routing="virtual" />, harness);

    const firstName = await screen.findByLabelText("First name");
    const lastName = screen.getByLabelText("Last name");
    // Required fields carry no marker; only optional ones are labelled.
    expect(screen.queryByText("Optional")).toBeNull();
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "new@example.com" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => expect(firstName.getAttribute("aria-invalid")).toBe("true"));
    expect(lastName.getAttribute("aria-invalid")).toBe("true");
    expect(signUp.create).not.toHaveBeenCalled();
  });

  it("gives a lone name field the full width", async () => {
    const environment = authEnvironment();
    environment.userSettings.attributes.lastName!.enabled = false;
    const harness = setupAuth({ signedIn: false, environment });
    makeSignUp(harness.instance, {});
    renderAuth(<SignUp routing="virtual" />, harness);

    const firstName = await screen.findByLabelText("First name");
    expect(screen.queryByLabelText("Last name")).toBeNull();
    expect(firstName.closest(".grid-cols-2")).toBeNull();
  });

  it("shows a legal consent checkbox when required", async () => {
    const environment = authEnvironment();
    environment.authConfig.legalConsentRequired = true;
    environment.displayConfig.termsUrl = "https://example.com/terms";
    environment.displayConfig.privacyUrl = "https://example.com/privacy";
    const harness = setupAuth({ signedIn: false, environment });
    makeSignUp(harness.instance);
    renderAuth(<SignUp routing="virtual" />, harness);

    const consent = await screen.findByRole("checkbox", { name: /I agree to the/ });
    expect(consent).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: "new@example.com" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("This field is required.")).toBeTruthy();
  });

  it("renders the waitlist when the instance is in waitlist mode", async () => {
    const environment = authEnvironment();
    environment.authConfig.signUpMode = "waitlist";
    environment.userSettings.signUp = { mode: "waitlist", progressive: true };
    const harness = setupAuth({ signedIn: false, environment });
    renderAuth(<SignUp routing="virtual" />, harness);
    expect(await screen.findByText("Join the waitlist")).toBeTruthy();
    expect(screen.getByLabelText(/Email address/)).toBeTruthy();
  });

  it("renders the captcha slot when the environment enables it", async () => {
    const environment = authEnvironment();
    environment.displayConfig.captchaEnabled = true;
    environment.displayConfig.captchaProvider = "turnstile";
    environment.displayConfig.captchaSiteKey = "site-key";
    const harness = setupAuth({ signedIn: false, environment });
    makeSignUp(harness.instance);
    renderAuth(<SignUp routing="virtual" />, harness);
    await waitFor(() => expect(screen.getByTestId("captcha-widget")).toBeTruthy());
  });

  it("renders the restricted message in restricted mode", async () => {
    const environment = authEnvironment();
    environment.authConfig.signUpMode = "restricted";
    environment.userSettings.signUp = { mode: "restricted", progressive: true };
    const harness = setupAuth({ signedIn: false, environment });
    renderAuth(<SignUp routing="virtual" signInUrl="/login" />, harness);
    expect(await screen.findByText(/Sign up is restricted/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(harness.instance.navigations.at(-1)?.to).toBe("/login");
  });

  describe("from an invitation link", () => {
    afterEach(() => {
      vi.useRealTimers();
      resetStepTransitions();
      window.history.replaceState(null, "", "/");
    });

    it("keeps the completed invitation destination after the router updates the URL in Strict Mode", async () => {
      const { instance } = setupAuth();
      window.history.replaceState(null, "", "/sign-up?__orbit_ticket=inv&redirect_url=%2Fwelcome&__orbit_status=complete");
      const navigate = vi.spyOn(instance, "navigate").mockImplementation((to) => window.history.replaceState(null, "", to));
      render(
        <StrictMode>
          <OrbitIDProvider publishableKey={instance.publishableKey} orbit={instance}>
            <SignUp fallbackRedirectUrl="/dashboard" />
          </OrbitIDProvider>
        </StrictMode>,
      );
      await waitFor(() => expect(window.location.pathname).toBe("/welcome"));
      await act(async () => instance.emit());
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/welcome", { replace: true });
    });

    it("lets the SDK route a verified sign-up link through the SSO callback before checking ownership", async () => {
      const page = setupAuth();
      const { instance, session } = page;
      const client = { sessions: [session], last_active_session_id: session.id };
      const sdk = new OrbitID(instance.publishableKey, {
        frontendApi: "https://auth.example.com",
        fetch: async () => Response.json({ response: client }),
      });
      onTestFinished(() => sdk.dispose());
      vi.spyOn(sdk, "navigate").mockImplementation(instance.navigate.bind(instance));
      instance.handleRedirectCallback = sdk.handleRedirectCallback.bind(sdk);
      const check = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));
      const answer = "__orbit_status=verified&__orbit_attempt=sua_1";
      coldLoad(page, `/sign-in/sso-callback?${answer}`, {});
      const callback = renderAuth(<SignIn />, page);
      await waitFor(() => expect(instance.navigations.map(({ to }) => to)).toEqual([`/sign-up?${answer}`]));
      expect(check).not.toHaveBeenCalled();
      callback.unmount();

      window.history.replaceState(null, "", instance.navigations[0].to);
      check.mockResolvedValueOnce(Response.json({
        response: { id: "sua_1", status: "complete", created_session_id: session.id }, client,
      }));
      renderAuth(<SignUp fallbackRedirectUrl="/welcome" />, page);
      await waitFor(() => expect(instance.navigations.at(-1)?.to).toBe("/welcome"));
      expect(check).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/v1\/client\/sign_ups\/sua_1$/), expect.anything());
    });

    describe.each([
      { Form: SignUp, path: "/sign-up", id: "sua_old", query: "__orbit_ticket=inv&redirect_url=%2Fwelcome" },
      { Form: SignIn, path: "/sign-in", id: "sia_old", query: "redirect_url=%2Fwelcome" },
    ])("email links to $path through the SSO callback", ({ Form, path, id, query }) => {
      it.each(["expired", "failed", "different_browser"].flatMap((status) =>
        ["matching", "replaced", "absent"].map((state) => ({ status, state })),
      ))("checks the $state attempt on $status", async ({ status, state }) => {
        const page = setupAuth({ signedIn: false });
        const { instance } = page;
        const verification = { ...verificationOf("email_link"), status: "expired" };
        const signUp = Object.assign(makeSignUp(instance), {
          id: state === "matching" ? "sua_old" : "sua_new", unverifiedFields: ["email_address"], verifications: { emailAddress: verification },
        });
        const signIn = Object.assign(makeSignIn(instance), {
          id: state === "matching" ? "sia_old" : "sia_new", status: "needs_first_factor", firstFactorVerification: verification,
        });
        const sdk = new OrbitID(instance.publishableKey, {
          frontendApi: "https://auth.example.com",
          fetch: async () => Response.json({ response: { sessions: [] } }),
        });
        onTestFinished(() => sdk.dispose());
        vi.spyOn(sdk, "navigate").mockImplementation(instance.navigate.bind(instance));
        instance.handleRedirectCallback = sdk.handleRedirectCallback.bind(sdk);
        const answer = `?${query}&__orbit_status=${status}&__orbit_attempt=${id}`;
        const attempts = state === "absent" ? {} : Form === SignUp ? { signUp } : { signIn };
        coldLoad(page, `/sign-in/sso-callback${answer}`, attempts);
        const callback = renderAuth(<SignIn />, page);
        await waitFor(() => expect(instance.navigations.map(({ to }) => to)).toEqual([path + answer]));
        callback.unmount();
        window.history.replaceState(null, "", instance.navigations[0].to);
        renderAuth(<Form />, page);
        if (state === "matching" && status !== "different_browser") {
          expect(await screen.findByText(status === "expired" ? /verification has expired/i : /verification failed/i)).toBeTruthy();
          expect(screen.getByRole("button", { name: /Resend/ })).toBeTruthy();
        } else {
          expect(await screen.findByText(status === "different_browser" ? /open the link in the browser/i : /link has expired/i)).toBeTruthy();
          fireEvent.click(screen.getByRole("button", { name: "Start over" }));
          expect(instance.navigations.at(-1)?.to).toBe(`${path}?${query}`);
        }
        expect(signUp.prepareEmailAddressVerification).not.toHaveBeenCalled();
        expect(signIn.prepareFirstFactor).not.toHaveBeenCalled();
      });
    });

    it("keeps the configured sign-up destination when transferring without an invitation", async () => {
      const page = setupAuth({ signedIn: false });
      coldLoad(page, "/sign-in?__orbit_status=transferable&__orbit_attempt=sia_1", { signIn: transferableSignIn(page.instance) });
      renderAuth(<SignIn signUpUrl="/sign-up?redirect_url=%2Fonboard" />, page);
      fireEvent.click(await screen.findByRole("button", { name: "Continue to sign up" }));
      expect(page.instance.navigations.at(-1)?.to).toBe("/sign-up?redirect_url=%2Fonboard&transfer=1&__orbit_attempt=sia_1");
    });

    it("keeps the configured sign-in destination when handing off without an invitation", async () => {
      const page = setupAuth({ signedIn: false });
      const signIn = Object.assign(makeSignIn(page.instance), { status: "needs_new_password" as const });
      const answer = "__orbit_status=needs_new_password&__orbit_attempt=sia_1";
      coldLoad(page, `/sign-up?${answer}`, { signIn });
      renderAuth(<SignUp signInUrl="/sign-in?redirect_url=%2Fhome" />, page);
      await waitFor(() => expect(page.instance.navigations.at(-1)?.to).toBe(`/sign-in?redirect_url=%2Fhome&${answer}`));
    });

    const defaults = [
      "?redirect_url=%2Fhome&locale=fr#top",
      "?redirect_url=%2Fhome&locale=fr&__orbit_status=complete&__orbit_attempt=old&__orbit_session=old" +
        "&__orbit_error=old&__orbit_error_message=old&__orbit_ticket=old&transfer=0#top",
    ];
    it.each(defaults)("keeps the invitation destination when handing off to sign-in (%#)", async (query) => {
      const page = setupAuth({ signedIn: false });
      const signIn = Object.assign(makeSignIn(page.instance), { status: "needs_new_password" as const });
      const answer = "__orbit_status=needs_new_password&__orbit_attempt=sia_1";
      coldLoad(page, `/sign-up?__orbit_ticket=inv&redirect_url=%2Fwelcome&${answer}`, { signIn });
      renderAuth(<SignUp signInUrl={`/sign-in${query}`} />, page);
      await waitFor(() => expect(page.instance.navigations.at(-1)?.to).toBe(`/sign-in?locale=fr&redirect_url=%2Fwelcome&${answer}#top`));
    });

    it.each(defaults)("keeps the invitation destination when transferring to sign-up (%#)", async (query) => {
      const page = setupAuth({ signedIn: false });
      const invitation = "__orbit_ticket=inv&redirect_url=%2Fwelcome";
      coldLoad(page, `/sign-in?__orbit_status=transferable&__orbit_attempt=sia_1&${invitation}`, {
        signIn: transferableSignIn(page.instance),
      });
      renderAuth(<SignIn signUpUrl={`/sign-up${query}`} />, page);
      fireEvent.click(await screen.findByRole("button", { name: "Continue to sign up" }));
      expect(page.instance.navigations.at(-1)?.to).toBe(`/sign-up?locale=fr&transfer=1&__orbit_attempt=sia_1&${invitation}#top`);
    });

    it.each([
      { status: "missing_requirements", attempt: "sua_old", target: "welcome" },
      { status: "missing_requirements", attempt: "sua_old", signUpForceRedirectUrl: "/forced", target: "forced" },
      { status: "missing_requirements", attempt: "sua_old", forceRedirectUrl: "/custom", target: "custom" },
      { status: "transferable", attempt: "sia_old", target: "welcome" },
      { status: "complete", sessionId: "sess_old", target: "welcome" },
    ])("preserves the invitation and /$target on Start over from a stale $status SSO callback", async ({
      status, attempt, sessionId, signUpForceRedirectUrl, forceRedirectUrl, target,
    }) => {
      const page = setupAuth();
      const { instance, session } = page;
      session.status = "pending";
      const signUp = Object.assign(makeSignUp(instance), { emailAddress: "other@example.com", unverifiedFields: ["email_address"] });
      const sdk = new OrbitID(instance.publishableKey, {
        frontendApi: "https://auth.example.com",
        fetch: async () => Response.json({ response: { sessions: [session], last_active_session_id: session.id } }),
      });
      onTestFinished(() => sdk.dispose());
      vi.spyOn(sdk, "navigate").mockImplementation(instance.navigate.bind(instance));
      instance.handleRedirectCallback = sdk.handleRedirectCallback.bind(sdk);
      const owner = sessionId ? `__orbit_session=${sessionId}` : `__orbit_attempt=${attempt}`;
      const answer = `__orbit_status=${status}&${owner}`;
      coldLoad(page, `/sign-in/sso-callback?__orbit_ticket=inv&redirect_url=%2Fwelcome&${answer}`, { signUp, signIn: null });
      const callback = renderAuth(<SignIn forceRedirectUrl={forceRedirectUrl} />, page, {
        signUpFallbackRedirectUrl: "/dashboard", signUpForceRedirectUrl,
      });
      const invitation = `__orbit_ticket=inv&redirect_url=%2F${target}`;
      await waitFor(() => expect(instance.navigations.map(({ to }) => to)).toEqual([`/sign-up?${invitation}&${answer}`]));
      callback.unmount();

      window.history.replaceState(null, "", instance.navigations[0].to);
      renderAuth(<SignUp />, page);
      const restart = await screen.findByRole("button", { name: "Start over" });
      expect(screen.queryByText(/other@example.com/)).toBeNull();
      fireEvent.click(restart);
      await screen.findByRole("button", { name: "Create account" });
      expect(instance.navigations.at(-1)?.to).toBe(`/sign-up?${invitation}`);
      expect(signUp.prepareEmailAddressVerification).not.toHaveBeenCalled();
    });

    it.each(["https://app.example", "https://other.example"])("checks the invitation destination against the provider allowlist on restart (%s)", async (origin) => {
      const page = setupAuth({ signedIn: false });
      const start = "/sign-up?__orbit_ticket=inv";
      const redirect = `&redirect_url=${encodeURIComponent(origin + "/welcome")}`;
      coldLoad(page, `${start}${redirect}&__orbit_status=missing_requirements&__orbit_attempt=sua_old`, {});
      renderAuth(<SignUp />, page, { allowedRedirectOrigins: ["https://app.example"] });
      fireEvent.click(await screen.findByRole("button", { name: "Start over" }));
      expect(page.instance.navigations.at(-1)?.to).toBe(origin === "https://app.example" ? start + redirect : start);
    });

    it.each(["back", "hash", "slow", "slash", "reload", "expired", "stale", "unrelated", "spa", "missing entry"])("only edits the transfer on the first document after Back (%s)", async (visit) => {
      const routing = visit === "hash" ? "hash" : "path";
      const start = "/sign-up?__orbit_ticket=tkt_1&identifier=new%40example.com";
      const verify = setupAuth({ signedIn: false });
      const transfer = makeSignUp(verify.instance);
      Object.assign(transfer, {
        externalAccountVerification: { ...verificationOf("oauth_google"), status: "verified" },
        unverifiedFields: ["email_address"],
        verifications: { emailAddress: verificationOf("email_code", true) },
      });
      const url = routing === "hash" ? `${start}#/verify-email-code` : start.replace("/sign-up", "/sign-up/verify-email-code");
      coldLoad(verify, url, { signUp: transfer });
      const form = renderAuth(<SignUp routing={routing} />, verify);
      const back = await screen.findByRole("button", { name: "Back" });
      const at = Date.now();
      vi.setSystemTime(at);
      fireEvent.click(back);
      expect(verify.instance.navigations.at(-1)?.to).toBe(start);
      form.unmount();

      const openDocument = () => {
        resetStepTransitions();
        const page = setupAuth({ signedIn: false });
        const signUp = makeSignUp(page.instance);
        signUp.update = vi.fn(async () => signUp);
        if (visit === "spa" || visit === "missing entry") {
          window.history.replaceState(null, "", "/home");
          mockNavigation(visit === "spa" ? "/home" : null, at + 100);
          vi.setSystemTime(at + 600_000);
          window.history.pushState(null, "", start);
          page.instance.client!.signUp = signUp;
        } else {
          const destination = visit === "slash" ? start.replace("?", "/?") : start;
          coldLoad(page, visit === "unrelated" ? start.replace("tkt_1", "tkt_2") : destination, { signUp });
        }
        return { signUp, view: renderAuth(<SignUp routing={routing} />, page) };
      };
      if (visit === "reload") {
        const { view } = openDocument();
        await screen.findByLabelText(/^Password/);
        view.unmount();
      }
      if (visit === "slow" || visit === "hash" || visit === "slash" || visit === "stale") {
        mockNavigation(start, at + (visit === "stale" ? 6_000 : 100));
        vi.setSystemTime(at + 6_500);
      }
      if (visit === "expired") vi.setSystemTime(at + 6_000);
      const { signUp } = openDocument();
      fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
      const edits = visit === "back" || visit === "hash" || visit === "slow" || visit === "slash";
      await waitFor(() => expect(edits ? signUp.update : signUp.create).toHaveBeenCalledTimes(1));
      expect(edits ? signUp.create : signUp.update).not.toHaveBeenCalled();
    });

    it.each(["restricted", "waitlist"] as const)("lets the invitee choose a password in %s mode", async (mode) => {
      window.history.replaceState(null, "", "/sign-up?__orbit_ticket=tkt_1&identifier=new%40example.com&redirect_url=%2Fwelcome");
      const environment = authEnvironment();
      environment.authConfig.signUpMode = mode;
      environment.userSettings.signUp = { mode, progressive: true };
      const harness = setupAuth({ signedIn: false, environment });
      const signUp = makeSignUp(harness.instance, {
        create: { status: "missing_requirements", emailAddress: "new@example.com", unverifiedFields: ["email_address"] },
      });
      renderAuth(<SignUp />, harness);

      const email = await screen.findByLabelText<HTMLInputElement>(/Email address/);
      expect(email.value).toBe("new@example.com");
      fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));

      await waitFor(() =>
        expect(signUp.create).toHaveBeenCalledWith(
          expect.objectContaining({ emailAddress: "new@example.com", password: "Sup3r-Secret!", ticket: "tkt_1" }),
        ),
      );
      // The next step still knows the invitation after a remount, and where to go afterwards.
      await waitFor(() =>
        expect(harness.instance.navigations.at(-1)?.to).toBe(
          "/sign-up/verify-email-code?__orbit_ticket=tkt_1&identifier=new%40example.com&redirect_url=%2Fwelcome&__orbit_attempt=sua_1",
        ),
      );
    });
  });
});
