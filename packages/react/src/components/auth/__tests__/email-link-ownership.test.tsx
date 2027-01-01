import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { SignIn, SignUp } from "../index";
import { authUser, coldLoad, enterOtp, makeSignIn, makeSignUp, renderAuth, setupAuth, verificationOf } from "./fake-auth";
import { resetStepTransitions } from "../_shared/use-step";

afterEach(() => {
  resetStepTransitions();
  window.history.replaceState(null, "", "/");
});

describe.each(["signIn", "signUp"] as const)("%s email link polling", (form) => {
  async function waitingTab(status = "incomplete", expired = false) {
    const harness = setupAuth({ signedIn: false });
    const { instance } = harness;
    const sent = expired
      ? { ...verificationOf("email_link"), status: "expired" }
      : verificationOf("email_link", true);
    const attempt = form === "signIn"
      ? Object.assign(makeSignIn(instance), { status: "needs_first_factor", firstFactorVerification: sent })
      : Object.assign(makeSignUp(instance), { unverifiedFields: ["email_address"], verifications: { emailAddress: sent } });
    const reload = vi.fn(async () => {
      if (status === "missing") throw { status: 404 };
      if (status === "gone") throw { status: 410 };
      if (status === "not found") throw { errors: [{ code: "resource_not_found" }] };
      if (status !== "incomplete") Object.assign(attempt, { status, createdSessionId: "sess_original" });
      return attempt;
    });
    Object.assign(attempt, { reload });
    if (expired) {
      coldLoad(harness, `/?__orbit_status=expired&__orbit_attempt=${attempt.id}`, { [form]: attempt });
    } else Object.assign(instance.client!, { [form]: attempt });
    const refreshClient = vi.fn(async () => instance.emit());
    Object.assign(instance, { refreshClient });
    const Form = form === "signIn" ? SignIn : SignUp;
    renderAuth(<Form routing="virtual" forceRedirectUrl="/first" />, harness);
    const button = await screen.findByRole("button", { name: /already clicked/ });
    const poll = () => act(async () => void fireEvent.click(button));
    const otherSession = () => {
      instance.client = { ...instance.client!, [form]: null, sessions: [harness.session], lastActiveSessionId: harness.session.id };
      instance.session = harness.session;
      act(() => instance.emit());
    };
    return { instance, attempt, refreshClient, poll, otherSession, reload };
  }

  it("stops polling when replaced, even after the replacement completes", async () => {
    const { instance, attempt, refreshClient, poll, otherSession } = await waitingTab();
    instance.client = { ...instance.client!, [form]: { ...attempt, id: "another" } };
    await poll();
    expect(await screen.findByText(/link has expired/i)).toBeTruthy();
    otherSession();
    fireEvent.focus(window);
    await poll();
    expect(refreshClient).toHaveBeenCalledTimes(1);
    expect(instance.setActiveCalls).toEqual([]);
    expect(instance.navigations).toEqual([]);
  });

  it("confirms the original resource after resending an expired link", async () => {
    const { instance, attempt, otherSession, poll, reload } = await waitingTab("complete", true);
    expect(screen.getByText(/has expired/i)).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Resend/ })));
    expect(form === "signIn" ? attempt.prepareFirstFactor : attempt.prepareEmailAddressVerification).toHaveBeenCalledOnce();
    otherSession();
    await poll();
    expect(reload).toHaveBeenCalledOnce();
    expect(screen.queryByText(/has expired/i)).toBeNull();
    expect(instance.setActiveCalls).toEqual([{ session: "sess_original" }]);
    expect(instance.navigations.map(({ to }) => to)).toEqual(["/first"]);
    expect(window.location.search).toBe("");
  });

  it.each([true, false])("requires server selection before enrolling MFA on a multi-session client (selected: %s)", async (selected) => {
    const { instance, otherSession, poll } = await waitingTab("complete");
    const other = authUser();
    const own = authUser();
    otherSession();
    instance.user = other;
    instance.session!.status = "pending";
    const created = { ...instance.session!, id: "sess_original" };
    instance.client!.sessions.push(created);
    const select = vi.spyOn(instance, "setActive").mockImplementation(async () => {
      if (selected) instance.client!.lastActiveSessionId = created.id;
      instance.session = created;
      instance.user = own;
      instance.emit();
    });
    await poll();
    expect(select).toHaveBeenCalledWith({ session: expect.objectContaining({ id: created.id }) });
    if (selected) await waitFor(() => expect(own.createTOTP).toHaveBeenCalledOnce());
    else {
      expect(await screen.findByRole("button", { name: "Start over" })).toBeTruthy();
      expect(own.createTOTP).not.toHaveBeenCalled();
    }
    expect(other.createTOTP).not.toHaveBeenCalled();
    expect(instance.navigations).toEqual([]);
  });

  it("keeps the link retryable until its own session activates", async () => {
    const { instance, attempt, otherSession, poll } = await waitingTab("complete", true);
    otherSession();
    let reject!: (error: Error) => void;
    const failure = new Promise<never>((_, fail) => { reject = fail; });
    const activate = vi.spyOn(instance, "setActive").mockReturnValueOnce(failure);
    await poll();
    await act(async () => void fireEvent.focus(window));
    await act(async () => reject(new TypeError("Failed to fetch")));
    expect(activate).toHaveBeenCalledOnce();
    expect(instance.navigations).toEqual([]);
    expect(new URLSearchParams(window.location.search).get("__orbit_attempt")).toBe(attempt.id);
    await poll();
    await act(async () => void fireEvent.focus(window));
    expect(activate).toHaveBeenCalledTimes(2);
    expect(instance.setActiveCalls).toEqual([{ session: "sess_original" }]);
    expect(instance.navigations.map(({ to }) => to)).toEqual(["/first"]);
    expect(window.location.search).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("retries transient reload errors on focus and on a manual check", async () => {
    const { instance, otherSession, poll, reload } = await waitingTab("complete");
    reload.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce({ status: 503 });
    otherSession();
    await poll();
    await act(async () => void fireEvent.focus(window));
    expect(reload).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/link has expired/i)).toBeNull();
    await poll();
    expect(reload).toHaveBeenCalledTimes(3);
    expect(instance.setActiveCalls).toEqual([{ session: "sess_original" }]);
    expect(instance.navigations.map(({ to }) => to)).toEqual(["/first"]);
  });

  it.each(["abandoned", "missing", "gone", "not found", "incomplete", "complete"])("checks the original resource when it disappears (%s)", async (status) => {
    const { instance, otherSession, poll, reload } = await waitingTab(status);
    otherSession();
    if (form === "signIn") makeSignIn(instance).id = "other";
    else makeSignUp(instance).id = "other";
    await poll();
    expect(reload).toHaveBeenCalledTimes(1);
    if (status === "complete") {
      expect(instance.setActiveCalls).toEqual([{ session: "sess_original" }]);
      expect(instance.navigations.map(({ to }) => to)).toEqual(["/first"]);
    } else {
      expect(await screen.findByText(/link has expired/i)).toBeTruthy();
      await act(async () => void fireEvent.focus(window));
      expect(reload).toHaveBeenCalledTimes(1);
      expect(instance.setActiveCalls).toEqual([]);
      expect(instance.navigations).toEqual([]);
    }
  });
});

describe("email-link routing", () => {
  it("keeps the original waiting tab bound to the sign-in through password reset", async () => {
    const harness = setupAuth({ signedIn: false });
    const { instance } = harness;
    const signIn = makeSignIn(instance);
    Object.assign(signIn, { status: "needs_first_factor", firstFactorVerification: verificationOf("email_link", true) });
    instance.client!.signIn = signIn;
    renderAuth(<SignIn routing="virtual" />, harness);
    const poll = await screen.findByRole("button", { name: /already clicked/ });
    instance.client = { ...instance.client!, signIn: { ...signIn, status: "needs_new_password" } };
    fireEvent.click(poll);
    fireEvent.change(await screen.findByLabelText(/New password/), { target: { value: "N3w-Password!23" } });
    const user = authUser();
    act(() => {
      harness.session.status = "pending";
      Object.assign(instance, { session: harness.session, user });
      instance.emit();
    });
    expect(screen.getByLabelText(/New password/)).toBeTruthy();
    expect(user.createTOTP).not.toHaveBeenCalled();
    const replacement = makeSignIn(instance);
    Object.assign(replacement, { id: "sia_2", status: "needs_new_password" });
    instance.client!.signIn = replacement;
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    expect(await screen.findByText(/link has expired/i)).toBeTruthy();
    expect(replacement.resetPassword).not.toHaveBeenCalled();
  });

  it("rejects a replacement after the waiting tab advances to phone verification", async () => {
    const harness = setupAuth({ signedIn: false });
    const { instance } = harness;
    const signUp = makeSignUp(instance);
    Object.assign(signUp, { unverifiedFields: ["email_address"], verifications: { emailAddress: verificationOf("email_link", true) } });
    instance.client!.signUp = signUp;
    renderAuth(<SignUp routing="virtual" />, harness);
    const poll = await screen.findByRole("button", { name: /already clicked/ });
    const phone = Object.assign(makeSignUp(instance), {
      phoneNumber: "+15551234567", unverifiedFields: ["phone_number"],
      verifications: {
        emailAddress: { ...verificationOf("email_link"), status: "verified" },
        phoneNumber: verificationOf("phone_code", true),
      },
    });
    instance.client = { ...instance.client!, signUp: phone };
    fireEvent.click(poll);
    await screen.findByText(/555/);
    const user = authUser();
    act(() => {
      harness.session.status = "pending";
      Object.assign(instance, { session: harness.session, user });
      instance.emit();
    });
    expect(screen.getByText(/555/)).toBeTruthy();
    expect(user.createTOTP).not.toHaveBeenCalled();
    const replacement = makeSignUp(instance);
    replacement.id = "sua_2";
    replacement.attemptPhoneNumberVerification = vi.fn(async () => replacement);
    replacement.preparePhoneNumberVerification = vi.fn(async () => replacement);
    instance.client!.signUp = replacement;
    act(() => enterOtp("123456"));
    expect(await screen.findByText(/link has expired/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Resend/ }));
    expect(replacement.attemptPhoneNumberVerification).not.toHaveBeenCalled();
    expect(replacement.preparePhoneNumberVerification).not.toHaveBeenCalled();
  });

  it.each(["before", "after"])("checks the waiting tab's owner on remount %s the URL updates", async (when) => {
    const harness = setupAuth({ signedIn: false });
    const { instance } = harness;
    const signIn = makeSignIn(instance);
    Object.assign(signIn, { status: "needs_first_factor", firstFactorVerification: verificationOf("email_link", true) });
    instance.client!.signIn = signIn;
    window.history.replaceState(null, "", "/sign-in/email-link?redirect_url=%2Ffirst");
    const view = renderAuth(<SignIn />, harness);
    const poll = await screen.findByRole("button", { name: /already clicked/ });
    instance.client = {
      ...instance.client!,
      signIn: { ...signIn, status: "needs_second_factor", supportedSecondFactors: [{ strategy: "totp" }] },
    };
    await act(async () => void fireEvent.click(poll));
    const next = instance.navigations.at(-1)!.to;
    expect(next).toBe("/sign-in/factor-two?redirect_url=%2Ffirst&__orbit_attempt=sia_1");
    view.unmount();
    if (when === "after") resetStepTransitions();
    const page = setupAuth({ signedIn: false });
    const replacement = makeSignIn(page.instance);
    Object.assign(replacement, { id: "sia_2", status: "needs_second_factor", supportedSecondFactors: [{ strategy: "phone_code" }] });
    coldLoad(page, when === "after" ? next : window.location.href, { signIn: replacement });
    renderAuth(<SignIn />, page);
    expect(await screen.findByText(/attempt has expired/i)).toBeTruthy();
    expect(replacement.prepareSecondFactor).not.toHaveBeenCalled();
  });

  it.each(["replacement", "completion"])("keeps the owner on factor two until %s", async (outcome) => {
    const harness = setupAuth({ signedIn: false });
    const { instance } = harness;
    const signIn = makeSignIn(instance);
    Object.assign(signIn, { status: "needs_second_factor", supportedSecondFactors: [{ strategy: "totp" }] });
    coldLoad(harness, "/sign-in?redirect_url=%2Ffirst&__orbit_status=verified&__orbit_attempt=sia_1", { signIn });
    const view = renderAuth(<SignIn />, harness);
    const next = "/sign-in/factor-two?redirect_url=%2Ffirst&__orbit_attempt=sia_1";
    await waitFor(() => expect(instance.navigations.at(-1)?.to).toBe(next));
    view.unmount();
    resetStepTransitions();
    const page = setupAuth({ signedIn: false });
    const current = makeSignIn(page.instance, { attemptSecondFactor: { status: "complete", createdSessionId: "sess_original" } });
    Object.assign(current, {
      status: "needs_second_factor",
      id: outcome === "replacement" ? "sia_2" : "sia_1",
      supportedSecondFactors: [{ strategy: outcome === "replacement" ? "phone_code" : "totp" }],
    });
    coldLoad(page, next, { signIn: current });
    renderAuth(<SignIn />, page);
    if (outcome === "replacement") {
      expect(await screen.findByText(/attempt has expired/i)).toBeTruthy();
      expect(current.prepareSecondFactor).not.toHaveBeenCalled();
    } else {
      await screen.findByText("Verify your identity");
      act(() => enterOtp("123456"));
      await waitFor(() => expect(page.instance.navigations.at(-1)?.to).toBe("/first"));
      expect(window.location.search).toBe("?redirect_url=%2Ffirst");
    }
  });

  it("keeps the sign-up owner on phone verification and drops it on Back", async () => {
    const harness = setupAuth({ signedIn: false });
    const signUp = makeSignUp(harness.instance);
    Object.assign(signUp, { unverifiedFields: ["phone_number"], phoneNumber: "+15551234567" });
    coldLoad(harness, "/sign-up?__orbit_status=verified&__orbit_attempt=sua_1", { signUp });
    const view = renderAuth(<SignUp />, harness);
    const next = "/sign-up/verify-phone-code?__orbit_attempt=sua_1";
    await waitFor(() => expect(harness.instance.navigations.at(-1)?.to).toBe(next));
    view.unmount();
    resetStepTransitions();
    const page = setupAuth({ signedIn: false });
    page.instance.signUp = signUp;
    coldLoad(page, next, { signUp });
    renderAuth(<SignUp />, page);
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(page.instance.navigations.at(-1)?.to).toBe("/sign-up");
    expect(window.location.search).toBe("");
  });
});

const server = "https://auth.example.com";
const accept = `${server}/v1/client/organization_invitations/accept?ticket=inv&signed_in=1`;
const invitation = `redirect_url=${encodeURIComponent(accept)}`;

describe.each([
  { Form: SignIn, path: "/sign-in", id: "sia_1", slug: "factor-one" },
  { Form: SignUp, path: "/sign-up", id: "sua_1", slug: "verify-email-code" },
])("$path attempt ownership", ({ Form, path, id, slug }) => {
  it.each(["invitation", "restart"])("ignores another account's pending session on %s", async (entry) => {
    const user = authUser();
    const harness = setupAuth({ user });
    harness.session.status = "pending";
    Object.assign(harness.instance, { fapi: { baseUrl: server } });
    const query = entry === "restart" ? "__orbit_status=expired&__orbit_attempt=old"
      : Form === SignUp ? "__orbit_ticket=inv" : invitation;
    coldLoad(harness, `${path}?${query}`, {});
    await act(async () => { renderAuth(<Form routing="virtual" />, harness); });
    if (entry === "restart") fireEvent.click(await screen.findByRole("button", { name: "Start over" }));
    expect(screen.getByLabelText(/Email address/)).toBeTruthy();
    expect(user.createTOTP).not.toHaveBeenCalled();
    expect(harness.instance.navigations).toEqual([]);
  });

  it("keeps a restart isolated after a reload with another pending session", async () => {
    const harness = setupAuth({ signedIn: false });
    coldLoad(harness, `${path}/${slug}?__orbit_attempt=old`, {});
    const view = renderAuth(<Form />, harness);
    fireEvent.click(await screen.findByRole("button", { name: "Start over" }));
    view.unmount();
    resetStepTransitions();
    const user = authUser();
    const page = setupAuth({ user });
    page.session.status = "pending";
    coldLoad(page, harness.instance.navigations.at(-1)!.to, {});
    await act(async () => { renderAuth(<Form />, page); });
    expect(screen.getByLabelText(/Email address/)).toBeTruthy();
    expect(user.createTOTP).not.toHaveBeenCalled();
    expect(page.instance.navigations).toEqual([]);
  });

  it.each(["verified", "expired", "failed", "different_browser"])("rejects an ownerless link (%s) before resuming another attempt", async (status) => {
    const harness = setupAuth({ signedIn: false });
    const signIn = Object.assign(makeSignIn(harness.instance), {
      status: "needs_second_factor", supportedSecondFactors: [{ strategy: "email_code" }],
    });
    const signUp = Object.assign(makeSignUp(harness.instance), { unverifiedFields: ["email_address"] });
    coldLoad(harness, `${path}?__orbit_status=${status}`, { signIn, signUp });
    renderAuth(<Form routing="virtual" />, harness);
    expect(await screen.findByRole("button", { name: "Start over" })).toBeTruthy();
    expect(screen.getByText(status === "different_browser" ? /open the link in the browser/i : /link has expired/i)).toBeTruthy();
    expect(signIn.prepareSecondFactor).not.toHaveBeenCalled();
    expect(signUp.prepareEmailAddressVerification).not.toHaveBeenCalled();
    expect(harness.instance.navigations).toEqual([]);
  });

  it("keeps an explicitly owned attempt when the page loads with a different pending session", async () => {
    const user = authUser();
    const harness = setupAuth({ user });
    harness.session.status = "pending";
    const signIn = Object.assign(makeSignIn(harness.instance), { status: "needs_new_password" });
    const signUp = Object.assign(makeSignUp(harness.instance), { missingFields: ["password"] });
    coldLoad(harness, `${path}?__orbit_attempt=${id}`, { signIn, signUp });
    renderAuth(<Form routing="virtual" />, harness);
    expect(await screen.findByLabelText(path === "/sign-in" ? /New password/ : /^Password/)).toBeTruthy();
    expect(user.createTOTP).not.toHaveBeenCalled();
  });

  it.each([false, true])("enrols the pending session returned by the provider (invited: %s)", async (invited) => {
    const user = authUser();
    const harness = setupAuth({ user });
    harness.session.status = "pending";
    coldLoad(harness, `${path}?__orbit_status=complete&__orbit_session=${harness.session.id}${invited ? `&${invitation}` : ""}`, {});
    renderAuth(<Form routing="virtual" />, harness);
    await waitFor(() => expect(user.createTOTP).toHaveBeenCalledOnce());
    expect(harness.instance.navigations).toEqual([]);
  });

  it.each(["other", "matching", "pending", "retry"])("checks a completed callback against the current session (%s)", async (outcome) => {
    const user = authUser();
    const harness = setupAuth({ user });
    const { instance, session } = harness;
    if (outcome === "pending") session.status = "pending";
    const fetch = vi.spyOn(globalThis, "fetch");
    if (outcome === "retry") fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    fetch.mockResolvedValueOnce(Response.json({
      response: { id, status: "complete", created_session_id: outcome === "other" ? "sess_previous" : session.id },
      client: { last_active_session_id: session.id, sessions: [session] },
    }));
    coldLoad(harness, `${path}?__orbit_status=verified&__orbit_attempt=${id}&redirect_url=%2Fwelcome`, {});
    renderAuth(<Form routing="virtual" />, harness);
    if (outcome === "retry") {
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
      expect(window.location.search).toContain("__orbit_attempt");
    }
    if (outcome === "other") {
      expect(await screen.findByText(/link has expired/i)).toBeTruthy();
      expect(screen.queryByText(/account is ready|signed in/i)).toBeNull();
      expect(user.createTOTP).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Start over" }));
      expect(await screen.findByLabelText(/Email address/)).toBeTruthy();
      expect(window.location.search).toBe("");
      expect(instance.navigations).toEqual([]);
    } else if (outcome === "pending") {
      await waitFor(() => expect(user.createTOTP).toHaveBeenCalledOnce());
      expect(instance.navigations).toEqual([]);
    } else {
      await waitFor(() => expect(instance.navigations.map(({ to }) => to)).toEqual(["/welcome"]));
      expect(screen.getAllByText(/account is ready|signed in/i).length).toBeGreaterThan(0);
    }
    expect(fetch.mock.calls.at(-1)?.[0]).toContain(`/v1/client/${path.slice(1).replace("-", "_")}s/${id}`);
  });

  it.each(["expired", "replaced"])("restarts a regular %s step without adopting a different attempt", async (reason) => {
    const harness = setupAuth({ signedIn: false });
    const { instance } = harness;
    const signIn = Object.assign(makeSignIn(instance), { id: "sia_2", status: "needs_new_password" });
    const signUp = Object.assign(makeSignUp(instance), { id: "sua_2", unverifiedFields: ["email_address"] });
    coldLoad(harness, `${path}/${slug}?__orbit_attempt=${id}`, reason === "expired" ? {} : { signIn, signUp });
    renderAuth(<Form />, harness);
    expect(await screen.findByText(/attempt has expired/i)).toBeTruthy();
    expect(screen.queryByText(/link has expired/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(await screen.findByLabelText(/Email address/)).toBeTruthy();
    expect(instance.navigations.at(-1)?.to).toBe(path);
    expect(window.location.search).toBe("");
    expect(signUp.prepareEmailAddressVerification).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/New password/)).toBeNull();
  });
});

describe("restarting an invitation", () => {
  it.each(["virtual", "path", "hash"] as const)("waits for the new password login before accepting (%s)", async (routing) => {
    let harness = setupAuth({ signedIn: routing !== "virtual" });
    Object.assign(harness.instance, { fapi: { baseUrl: server } });
    const start = `/sign-in?${invitation}`;
    const expired = routing === "virtual" ? `${start}&__orbit_status=expired&__orbit_attempt=old`
      : routing === "path" ? `/sign-in/factor-one?${invitation}&__orbit_attempt=old`
      : `${start}&__orbit_attempt=old#/factor-one`;
    coldLoad(harness, expired, {});
    let view = renderAuth(<SignIn routing={routing} />, harness);
    fireEvent.click(await screen.findByRole("button", { name: "Start over" }));
    expect(window.location.search).toBe(`?${invitation}`);
    expect(await screen.findByLabelText(/Email address/)).toBeTruthy();
    if (routing !== "virtual") {
      expect(harness.instance.navigations.map(({ to }) => to)).toEqual([start]);
      view.unmount();
      if (routing === "path") {
        resetStepTransitions();
        harness = setupAuth();
        Object.assign(harness.instance, { fapi: { baseUrl: server } });
        coldLoad(harness, start, {});
      } else window.history.replaceState(null, "", start);
      view = renderAuth(<SignIn routing={routing} />, harness);
    }
    const { instance } = harness;
    const signIn = makeSignIn(instance, {
      create: { status: "needs_first_factor", supportedFirstFactors: [{ strategy: "password" }] },
      attemptFirstFactor: { status: "complete", createdSessionId: "sess_invited" },
    });
    fireEvent.change(await screen.findByLabelText(/Email address/), { target: { value: "new@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    if (routing === "path") {
      // A router can remount again before publishing the new attempt id in the address bar.
      await screen.findByLabelText(/^Password/);
      view.unmount();
      instance.client = { ...instance.client!, signIn };
      renderAuth(<SignIn routing={routing} />, harness);
    }
    fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "correct horse" } });
    expect(instance.navigations.map(({ to }) => to)).not.toContain(accept);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(instance.navigations.at(-1)?.to).toBe(accept));
    expect(instance.setActiveCalls).toEqual([{ session: "sess_invited" }]);
    expect(instance.navigations.filter(({ to }) => to === accept)).toHaveLength(1);
  });

  it.each([accept, "/welcome"])("keeps the sign-up ticket and destination %s on restart", async (target) => {
    const harness = setupAuth({ signedIn: false });
    const { instance } = harness;
    Object.assign(instance, { fapi: { baseUrl: server } });
    const signUp = makeSignUp(instance, { create: { status: "complete", createdSessionId: "sess_invited" } });
    const start = `/sign-up?__orbit_ticket=inv&redirect_url=${encodeURIComponent(target)}`;
    coldLoad(harness, `${start}&__orbit_status=expired&__orbit_attempt=old&transfer=1&__orbit_error=failed`, {});
    renderAuth(<SignUp routing="virtual" />, harness);
    fireEvent.click(await screen.findByRole("button", { name: "Start over" }));
    expect(window.location.pathname + window.location.search).toBe(start);
    fireEvent.change(await screen.findByLabelText(/Email address/), { target: { value: "new@example.com" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(instance.navigations.at(-1)?.to).toBe(target));
    expect(signUp.create).toHaveBeenCalledWith(expect.objectContaining({ ticket: "inv" }));
  });
});
