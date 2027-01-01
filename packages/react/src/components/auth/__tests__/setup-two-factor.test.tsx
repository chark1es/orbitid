import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { SetupTwoFactor } from "../setup-two-factor";
import { authEnvironment, authUser, enterOtp, renderAuth, setupAuth, SESSION_ID } from "./fake-auth";
import { fakeSession } from "../../../__tests__/helpers";

const BACKUP_CODES = Array.from({ length: 10 }, (_, index) => `CODE-${index}0`);

function pendingHarness(options: { user?: ReturnType<typeof authUser> } = {}) {
  const harness = setupAuth();
  const session = fakeSession({ id: SESSION_ID, status: "pending" });
  harness.instance.session = session;
  harness.instance.client = {
    id: "client_1",
    sessions: [session],
    lastActiveSessionId: SESSION_ID,
  } as typeof harness.instance.client;
  if (options.user) harness.instance.user = options.user;
  harness.instance.emit();
  return harness;
}

function totpUser() {
  return authUser({
    createTOTP: vi.fn(async () => ({
      secret: "JBSWY3DPEHPK3PXP",
      uri: "otpauth://totp/x",
      qrCode: "data:image/png;base64,AAAA",
    })),
    verifyTOTP: vi.fn(async () => ({ verified: true, backupCodes: BACKUP_CODES })),
  });
}

describe("<SetupTwoFactor />", () => {
  it("starts TOTP, verifies the code, shows the backup codes and activates the pending session", async () => {
    const user = totpUser();
    const harness = pendingHarness({ user });
    renderAuth(<SetupTwoFactor redirectUrl="/dashboard" />, harness);

    expect(await screen.findByText("Set up two-factor authentication")).toBeTruthy();
    expect(user.createTOTP).toHaveBeenCalledTimes(1);
    expect((await screen.findByTestId("setup-two-factor-qr")).getAttribute("src")).toBe(
      "data:image/png;base64,AAAA",
    );
    expect(screen.getByTestId("setup-two-factor-secret").textContent).toBe("JBSWY3DPEHPK3PXP");
    expect(screen.getByRole("button", { name: "Copy secret key" })).toBeTruthy();
    expect(harness.instance.setActiveCalls).toHaveLength(0);

    act(() => enterOtp("123456"));
    await waitFor(() => expect(user.verifyTOTP).toHaveBeenCalledWith({ code: "123456" }));

    const codes = await screen.findAllByTestId("setup-two-factor-code");
    expect(codes).toHaveLength(10);
    expect(codes[0]?.textContent).toBe(BACKUP_CODES[0]);
    expect(screen.getByRole("button", { name: "Download codes" })).toBeTruthy();

    const session = harness.instance.session!;
    let release!: () => void;
    const synced = new Promise<void>((resolve) => { release = resolve; });
    const getToken = vi.spyOn(session, "getToken").mockImplementation(async () => {
      await synced;
      return "active-token";
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(harness.instance.setActiveCalls).toHaveLength(1));
    const activated = harness.instance.setActiveCalls[0]?.session;
    expect(typeof activated === "string" ? activated : activated?.id).toBe(SESSION_ID);
    expect(harness.instance.navigations).toEqual([]);
    expect(getToken).not.toHaveBeenCalled();
    session.status = "active";
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(getToken).toHaveBeenCalledOnce());
    expect(harness.instance.navigations).toEqual([]);
    await act(async () => release());
    await waitFor(() => expect(harness.instance.navigations.at(-1)?.to).toBe("/dashboard"));
  });

  it("finishes without verifying TOTP again when the response was lost after activation", async () => {
    const user = totpUser();
    const harness = pendingHarness({ user });
    const { instance } = harness;
    const refreshClient = vi.fn(async () => {});
    Object.assign(instance, { refreshClient });
    user.verifyTOTP = vi.fn(async () => {
      refreshClient.mockImplementationOnce(async () => {
        instance.session!.status = "active";
        instance.user = authUser({ totpEnabled: true });
        instance.emit();
      });
      throw new TypeError("Failed to fetch");
    });
    renderAuth(<SetupTwoFactor redirectUrl="/home" />, harness);
    await screen.findByTestId("setup-two-factor-qr");
    act(() => enterOtp("123456"));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(instance.navigations.map(({ to }) => to)).toEqual(["/home"]));
    expect(user.verifyTOTP).toHaveBeenCalledOnce();
  });

  it("keeps a wrong code on the setup step with a localized error", async () => {
    const user = totpUser();
    user.verifyTOTP = vi.fn(async () => {
      throw { errors: [{ code: "form_code_incorrect", message: "Incorrect code" }] };
    });
    const harness = pendingHarness({ user });
    renderAuth(<SetupTwoFactor />, harness);

    expect(await screen.findByTestId("setup-two-factor-qr")).toBeTruthy();
    act(() => enterOtp("000000"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Incorrect code. Please try again.");
    expect(screen.queryAllByTestId("setup-two-factor-code")).toHaveLength(0);
    expect(harness.instance.setActiveCalls).toHaveLength(0);
  });

  it("reports an expired verification and keeps the step open", async () => {
    const user = totpUser();
    user.verifyTOTP = vi.fn(async () => {
      throw { errors: [{ code: "verification_expired", message: "Expired" }] };
    });
    const harness = pendingHarness({ user });
    renderAuth(<SetupTwoFactor />, harness);

    expect(await screen.findByTestId("setup-two-factor-qr")).toBeTruthy();
    act(() => enterOtp("123456"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/expired/i);
    expect(harness.instance.setActiveCalls).toHaveLength(0);
  });

  it("offers the phone option only when the environment supports phone second factors", async () => {
    const user = totpUser();

    const withoutPhone = pendingHarness({ user });
    const first = renderAuth(<SetupTwoFactor />, withoutPhone);
    expect(await screen.findByTestId("setup-two-factor-qr")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use a phone number instead" })).toBeNull();
    first.unmount();

    const environment = authEnvironment();
    environment.userSettings.attributes.phoneNumber = {
      enabled: true,
      required: false,
      usedForFirstFactor: false,
      usedForSecondFactor: true,
      verifications: ["phone_code"],
      verifyAtSignUp: false,
    };
    const harness = pendingHarness({ user });
    harness.instance.environment = environment;
    harness.instance.emit();
    renderAuth(<SetupTwoFactor />, harness);

    await screen.findByTestId("setup-two-factor-qr");
    fireEvent.click(screen.getByRole("button", { name: "Use a phone number instead" }));
    expect(await screen.findByLabelText("Phone number", { selector: "input" })).toBeTruthy();
  });

  it.each(["unverified", "verified", "replaced session"])("resumes phone enrollment after remount (%s)", async (scenario) => {
    const environment = authEnvironment();
    environment.userSettings.attributes.phoneNumber = {
      ...environment.userSettings.attributes.emailAddress!,
      usedForSecondFactor: true,
      verifications: ["phone_code"],
    };
    const phone = {
      id: "idn_p1",
      phoneNumber: "+14155550123",
      prepareVerification: vi.fn(),
      attemptVerification: vi.fn(),
      makeDefaultSecondFactor: vi.fn(),
    };
    const createPhoneNumber = vi.fn(async () => phone);
    const refreshClient = vi.fn(async () => {});
    const harness = pendingHarness({ user: authUser({ createPhoneNumber }) });
    const { instance } = harness;
    Object.assign(instance, { environment, refreshClient });
    async function openPhoneForm() {
      const view = renderAuth(<SetupTwoFactor sessionId={SESSION_ID} redirectUrl="/home" />, harness);
      await screen.findByTestId("setup-two-factor-qr");
      fireEvent.click(screen.getByRole("button", { name: "Use a phone number instead" }));
      fireEvent.change(screen.getByLabelText("Phone number", { selector: "input" }), {
        target: { value: "(415) 555-0123" },
      });
      return view;
    }

    const first = await openPhoneForm();
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByLabelText("Enter the code we sent to your phone");
    expect(phone.prepareVerification).toHaveBeenCalledOnce();
    if (scenario === "verified") {
      phone.makeDefaultSecondFactor.mockRejectedValueOnce(new Error("Offline"));
      act(() => enterOtp("123456"));
      await screen.findByRole("alert");
      expect(phone.attemptVerification).toHaveBeenCalledOnce();
    }
    first.unmount();

    await openPhoneForm();
    const saved = {
      id: phone.id,
      prepareVerification: vi.fn(),
      attemptVerification: vi.fn(),
      setReservedForSecondFactor: vi.fn(),
    };
    refreshClient.mockImplementationOnce(async () => {
      instance.user = scenario === "verified"
        ? authUser({ createPhoneNumber, phone_numbers: [{
            ...saved, phone_number: phone.phoneNumber, verification: { status: "verified" },
          }] })
        : authUser({ createPhoneNumber, phoneNumbers: [{ ...saved, phoneNumber: "415-555-0123" }] });
      if (scenario === "replaced session") instance.client!.lastActiveSessionId = "sess_other";
      instance.emit();
    });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Send code" })));
    expect(createPhoneNumber).toHaveBeenCalledExactlyOnceWith({ phoneNumber: phone.phoneNumber });
    if (scenario === "unverified") {
      expect(saved.prepareVerification).toHaveBeenCalledExactlyOnceWith({ strategy: "phone_code" });
      act(() => enterOtp("654321"));
      await waitFor(() => expect(saved.attemptVerification).toHaveBeenCalledExactlyOnceWith({ code: "654321" }));
    } else {
      expect(saved.prepareVerification).not.toHaveBeenCalled();
      expect(saved.attemptVerification).not.toHaveBeenCalled();
    }
    if (scenario === "replaced session") {
      await screen.findByRole("button", { name: "Start over" });
      expect(saved.setReservedForSecondFactor).not.toHaveBeenCalled();
      expect(instance.setActiveCalls).toHaveLength(0);
      return;
    }
    const done = await screen.findByRole("button", { name: "Continue" });
    expect(saved.setReservedForSecondFactor).toHaveBeenCalledExactlyOnceWith({ reserved: true });
    instance.session!.status = "active";
    fireEvent.click(done);
    await waitFor(() => expect(instance.navigations.at(-1)?.to).toBe("/home"));
  });

  it.each(["unchanged", "edited"])("retries an %s number after the post-creation refresh fails", async (number) => {
    const environment = authEnvironment();
    environment.authConfig.verificationCodeLength = 4;
    environment.userSettings.attributes.phoneNumber = {
      ...environment.userSettings.attributes.emailAddress!,
      usedForSecondFactor: true,
      verifications: ["phone_code"],
    };
    const phone = { id: "idn_p1", phoneNumber: "+14155550123", prepareVerification: vi.fn() };
    const edited = { id: "idn_p2", phoneNumber: "+14155550456", prepareVerification: vi.fn() };
    const refreshClient = vi.fn(async () => {});
    const createPhoneNumber = vi.fn(async ({ phoneNumber }: { phoneNumber: string }) => {
      if (phoneNumber === edited.phoneNumber) return edited;
      refreshClient.mockRejectedValueOnce(new Error("Offline"));
      return phone;
    });
    const harness = pendingHarness({ user: authUser({ createPhoneNumber }) });
    Object.assign(harness.instance, { environment, refreshClient });
    renderAuth(<SetupTwoFactor />, harness);
    await screen.findByTestId("setup-two-factor-qr");
    fireEvent.click(screen.getByRole("button", { name: "Use a phone number instead" }));
    const input = screen.getByLabelText("Phone number", { selector: "input" });
    fireEvent.change(input, { target: { value: "4155550123" } });
    const send = screen.getByRole("button", { name: "Send code" });
    fireEvent.click(send);
    await screen.findByRole("alert");
    expect(phone.prepareVerification).not.toHaveBeenCalled();
    refreshClient.mockClear();
    if (number === "edited") fireEvent.change(input, { target: { value: "4155550456" } });
    await act(async () => void fireEvent.click(send));
    const target = number === "edited" ? edited : phone;
    const expectedCalls = number === "edited" ? 2 : 1;
    expect(createPhoneNumber).toHaveBeenCalledTimes(expectedCalls);
    expect(createPhoneNumber).toHaveBeenLastCalledWith({ phoneNumber: target.phoneNumber });
    expect(refreshClient).toHaveBeenCalledTimes(expectedCalls);
    expect(target.prepareVerification).toHaveBeenCalledExactlyOnceWith({ strategy: "phone_code" });
    expect(screen.getByLabelText("Enter the code we sent to your phone").getAttribute("maxlength")).toBe("4");
  });

  it.each(["success", "refresh failure", "default failure", "session change", "lost response", "other phone"])("enrols a phone number after verification (%s)", async (scenario) => {
    const environment = authEnvironment();
    environment.userSettings.attributes.phoneNumber = {
      enabled: true,
      required: false,
      usedForFirstFactor: false,
      usedForSecondFactor: true,
      verifications: ["phone_code"],
      verifyAtSignUp: false,
    };
    const refreshClient = vi.fn(async () => {});
    const phone = {
      id: "idn_p1",
      phoneNumber: "+14155550123",
      prepareVerification: vi.fn(async () => phone),
      attemptVerification: vi.fn(async () => {
        if (scenario === "refresh failure" || scenario === "session change") refreshClient.mockRejectedValueOnce(new Error("Offline"));
        return phone;
      }),
      makeDefaultSecondFactor: vi.fn(async () => phone),
    };
    const committed = scenario === "lost response" || scenario === "other phone";
    if (scenario === "default failure" || committed) {
      phone.makeDefaultSecondFactor.mockRejectedValueOnce(new Error("Offline"));
    }
    const user = authUser({ createPhoneNumber: vi.fn(async () => phone) });
    const harness = pendingHarness({ user });
    Object.assign(harness.instance, { environment, refreshClient });
    harness.instance.emit();

    renderAuth(<SetupTwoFactor redirectUrl="/home" />, harness);
    await screen.findByTestId("setup-two-factor-qr");
    fireEvent.click(screen.getByRole("button", { name: "Use a phone number instead" }));
    fireEvent.change(screen.getByLabelText("Phone number", { selector: "input" }), {
      target: { value: "4155550123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));

    await waitFor(() => expect(user.createPhoneNumber).toHaveBeenCalledWith({ phoneNumber: "+14155550123" }));
    act(() => enterOtp("654321"));
    if (scenario !== "success") {
      await screen.findByRole("alert");
      expect(screen.queryByLabelText("Enter the code we sent to your phone")).toBeNull();
      if (scenario === "session change") {
        refreshClient.mockImplementationOnce(async () => { harness.instance.client!.lastActiveSessionId = "other"; });
      }
      if (committed) {
        refreshClient.mockImplementationOnce(async () => {
          harness.instance.session!.status = "active";
          harness.instance.user = authUser({ phoneNumbers: [{
            ...phone, id: scenario === "lost response" ? phone.id : "other",
            verification: { status: "verified", strategy: "phone_code" },
            reservedForSecondFactor: true, defaultSecondFactor: true,
          }] });
          harness.instance.emit();
        });
      }
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      if (committed) {
        if (scenario === "lost response") {
          await waitFor(() => expect(harness.instance.navigations.map(({ to }) => to)).toEqual(["/home"]));
        } else {
          await screen.findByRole("button", { name: "Start over" });
          expect(harness.instance.setActiveCalls).toHaveLength(0);
        }
        expect(phone.attemptVerification).toHaveBeenCalledOnce();
        expect(phone.makeDefaultSecondFactor).toHaveBeenCalledOnce();
        return;
      }
    }
    if (scenario === "session change") {
      await screen.findByRole("button", { name: "Start over" });
      expect(phone.makeDefaultSecondFactor).not.toHaveBeenCalled();
      expect(harness.instance.setActiveCalls).toHaveLength(0);
      return;
    }
    const done = await screen.findByRole("button", { name: "Continue" });
    expect(phone.attemptVerification).toHaveBeenCalledExactlyOnceWith({ code: "654321" });
    expect(phone.makeDefaultSecondFactor).toHaveBeenCalledTimes(scenario === "default failure" ? 2 : 1);

    harness.instance.session!.status = "active";
    fireEvent.click(done);
    await waitFor(() => expect(harness.instance.setActiveCalls).toHaveLength(1));
    await waitFor(() => expect(harness.instance.navigations.at(-1)?.to).toBe("/home"));
  });
});
