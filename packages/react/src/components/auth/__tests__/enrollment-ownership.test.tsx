import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { OrbitID } from "@orbitid/js";
import { SignIn, SignUp } from "../index";
import { resetStepTransitions } from "../_shared/use-step";
import { authUser, coldLoad, enterOtp, makeSignIn, makeSignUp, mockNavigation, renderAuth, setupAuth, SESSION_ID, transferableSignIn, verificationOf } from "./fake-auth";

afterEach(() => {
  resetStepTransitions();
  window.history.replaceState(null, "", "/");
});

const origin = "https://auth.example.com";
const accept = `${origin}/v1/client/organization_invitations/accept?ticket=inv&signed_in=1`;

function pending(id = SESSION_ID) {
  const user = authUser();
  const harness = setupAuth({ user });
  Object.assign(harness.session, { id, status: "pending" });
  harness.instance.client!.lastActiveSessionId = id;
  Object.assign(harness.instance, { fapi: { baseUrl: origin } });
  return { ...harness, user };
}

it("lets only the SSO callback redirect an active session", async () => {
  const page = setupAuth();
  const { instance } = page;
  const callback = vi.spyOn(instance, "handleRedirectCallback").mockImplementation(async (params) => {
    instance.navigate(params!.signInForceRedirectUrl!, { replace: true });
  });
  coldLoad(page, "/sign-in/sso-callback?redirect_url=%2Fwelcome&__orbit_status=complete", {});
  renderAuth(<SignIn />, page);
  await waitFor(() => expect(callback).toHaveBeenCalledOnce());
  expect(instance.navigations.map(({ to }) => to)).toEqual(["/welcome"]);
});

it("lets the SSO callback redirect an invitee to sign-up before starting MFA enrollment", async ({ onTestFinished }) => {
  const page = pending();
  const { instance, session, user } = page;
  const sdk = new OrbitID(instance.publishableKey, {
    frontendApi: origin,
    fetch: async () => Response.json({ response: { sessions: [session], last_active_session_id: session.id } }),
  });
  onTestFinished(() => sdk.dispose());
  vi.spyOn(sdk, "setActive").mockImplementation(async () => ({ session: sdk.session }));
  const navigate = vi.spyOn(sdk, "navigate").mockImplementation(instance.navigate.bind(instance));
  instance.handleRedirectCallback = sdk.handleRedirectCallback.bind(sdk);
  const query = `__orbit_ticket=inv&redirect_url=%2Fwelcome&__orbit_status=complete&__orbit_session=${session.id}`;
  coldLoad(page, `/sign-in/sso-callback?${query}`, {});
  const callback = renderAuth(<SignIn />, page);
  await waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  expect(instance.navigations.map(({ to }) => to)).toEqual([`/sign-up?${query}`]);
  expect(user.createTOTP).not.toHaveBeenCalled();
  callback.unmount();

  window.history.replaceState(null, "", instance.navigations[0].to);
  renderAuth(<SignUp />, page);
  await screen.findByTestId("setup-two-factor-qr");
  expect(instance.navigations.map(({ to }) => to)).toEqual([
    `/sign-up?${query}`,
    `/sign-up/setup-mfa?__orbit_ticket=inv&redirect_url=%2Fwelcome&__orbit_session=${session.id}`,
  ]);
});

it.each(["callback", "waiting"])("can verify the first QR in the %s tab after both tabs initialize enrollment", async (tab) => {
  const waiting = setupAuth({ signedIn: false });
  const attempt = Object.assign(makeSignUp(waiting.instance), {
    unverifiedFields: ["email_address"],
    verifications: { emailAddress: verificationOf("email_link", true) },
  });
  Object.assign(attempt, { reload: async () => ({ ...attempt, status: "complete", createdSessionId: SESSION_ID }) });
  waiting.instance.client!.signUp = attempt;
  const original = renderAuth(<SignUp routing="virtual" />, waiting);
  const poll = await screen.findByRole("button", { name: /already clicked/ });

  const callback = pending();
  const { session, user } = callback;
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({
    response: { id: attempt.id, status: "complete", created_session_id: session.id },
    client: { last_active_session_id: session.id, sessions: [session] },
  }));
  coldLoad(callback, `/sign-up?__orbit_status=verified&__orbit_attempt=${attempt.id}`, {});
  const opened = renderAuth(<SignUp routing="virtual" />, callback);
  const first = await screen.findByTestId("setup-two-factor-qr");
  const scanned = first.getAttribute("src");
  Object.assign(waiting.instance, { session, user, client: callback.instance.client });
  fireEvent.click(poll);
  const second = await within(original.container).findByTestId("setup-two-factor-qr");
  expect(user.createTOTP).toHaveBeenCalledTimes(2);
  expect(second.getAttribute("src")).toBe(scanned);
  expect(first.getAttribute("src")).toBe(scanned);
  const chosen = tab === "callback" ? opened : original;
  fireEvent.change(chosen.container.querySelector("input[data-input-otp]")!, { target: { value: "123456" } });
  await within(chosen.container).findByRole("button", { name: "Continue" });
  expect(user.verifyTOTP).toHaveBeenCalledExactlyOnceWith({ code: "123456" });
});

describe.each([
  { Form: SignIn, path: "/sign-in", query: `redirect_url=${encodeURIComponent(accept)}`, destination: accept },
  { Form: SignUp, path: "/sign-up", query: "__orbit_ticket=inv&redirect_url=%2Fwelcome", destination: "/welcome" },
])("$path enrollment ownership", ({ Form, path, query, destination }) => {
  async function begin(routing: "virtual" | "path" | "hash") {
    const first = pending();
    window.history.replaceState({ from: "/home" }, "", `${path}?${query}&__orbit_status=complete&__orbit_session=${SESSION_ID}`);
    const view = renderAuth(<Form routing={routing} />, first);
    await screen.findByTestId("setup-two-factor-qr");
    view.unmount();
    resetStepTransitions();
    expect(window.location.search).not.toContain("__orbit_status");
    return first.instance.navigations.at(-1)?.to;
  }

  it.each(["", `&__orbit_session=${SESSION_ID}`])("rejects a missing or replaced provider session on cold load (%s)", async (owner) => {
    const page = pending("sess_other");
    coldLoad(page, `${path}?${query}&__orbit_status=complete${owner}`, {});
    renderAuth(<Form routing="virtual" />, page);
    expect(await screen.findByRole("button", { name: "Start over" })).toBeTruthy();
    expect(page.user.createTOTP).not.toHaveBeenCalled();
    expect(page.instance.navigations).toEqual([]);
  });

  it("rejects an unbound pending callback even when this tab retains an active session", async () => {
    const page = pending();
    page.instance.session = { ...page.session, id: "sess_old", status: "active" };
    page.instance.client!.sessions.push(page.instance.session);
    coldLoad(page, `${path}?${query}&__orbit_status=complete`, {});
    renderAuth(<Form routing="virtual" />, page);
    expect(await screen.findByRole("button", { name: "Start over" })).toBeTruthy();
    expect(page.user.createTOTP).not.toHaveBeenCalled();
    expect(page.instance.navigations).toEqual([]);
  });

  it("keeps the owner through a router remount before the URL changes", async () => {
    const first = pending();
    window.history.replaceState(null, "", `${path}?${query}&__orbit_status=complete&__orbit_session=${SESSION_ID}`);
    const view = renderAuth(<Form />, first);
    await screen.findByTestId("setup-two-factor-qr");
    view.unmount();
    const other = pending("sess_other");
    renderAuth(<Form />, other);
    expect(await screen.findByRole("button", { name: "Start over" })).toBeTruthy();
    expect(other.user.createTOTP).not.toHaveBeenCalled();
  });

  it.each(["path", "hash"] as const)("refuses a different pending session on a %s remount", async (routing) => {
    const target = await begin(routing);
    expect(target).toContain("setup-mfa");
    expect(target).toContain(`__orbit_session=${SESSION_ID}`);
    window.history.replaceState(null, "", target);
    const other = pending("sess_other");
    renderAuth(<Form routing={routing} />, other);
    fireEvent.click(await screen.findByRole("button", { name: "Start over" }));
    expect(await screen.findByLabelText(/Email address/)).toBeTruthy();
    expect(other.user.createTOTP).not.toHaveBeenCalled();
    expect(other.instance.navigations.at(-1)?.to).toBe(`${path}?${query}`);
    expect(window.location.search).not.toContain("__orbit_session");
  });

  it.each(["path", "hash", "virtual"] as const)("resumes its own invitation on %s reload and clears ownership on completion", async (routing) => {
    const target = await begin(routing);
    if (routing === "virtual") {
      expect(target).toBeUndefined();
      expect(window.history.state.from).toBe("/home");
      expect(window.location.search).toBe(`?${query}`);
    } else window.history.replaceState(null, "", target);
    const next = pending();
    next.instance.loaded = false;
    renderAuth(<Form routing={routing} />, next);
    await screen.findByTestId("setup-two-factor-qr");
    act(() => enterOtp("123456"));
    const done = await screen.findByRole("button", { name: "Continue" });
    next.session.status = "active";
    fireEvent.click(done);
    await waitFor(() => expect(next.instance.navigations.at(-1)?.to).toBe(destination));
    expect(window.location.search).not.toContain("__orbit_session");
    expect(window.history.state?.__orbitMfa).toBeUndefined();
  });

  it("keeps virtual enrollment local to the history entry and clears it on restart", async () => {
    await begin("virtual");
    const state = window.history.state;
    const sameUrl = window.location.href;
    window.history.pushState(null, "", sameUrl);
    const other = pending("sess_other");
    const fresh = renderAuth(<Form routing="virtual" />, other);
    expect(await screen.findByLabelText(/Email address/)).toBeTruthy();
    fresh.unmount();
    window.history.replaceState(state, "", sameUrl);
    renderAuth(<Form routing="virtual" />, other);
    fireEvent.click(await screen.findByRole("button", { name: "Start over" }));
    expect(await screen.findByLabelText(/Email address/)).toBeTruthy();
    expect(window.history.state.__orbitMfa).toBeUndefined();
    expect(window.history.state.from).toBe("/home");
    expect(other.user.createTOTP).not.toHaveBeenCalled();
  });

  it.each(["gone", "active", "unbound"])("rejects %s enrollment on reload", async (state) => {
    const page = pending();
    if (state === "gone") page.instance.client!.sessions = [];
    if (state === "active") page.session.status = "active";
    const owner = state === "unbound" ? "" : `?__orbit_session=${SESSION_ID}`;
    window.history.replaceState(null, "", `${path}/setup-mfa${owner}`);
    renderAuth(<Form />, page);
    expect(await screen.findByRole("button", { name: "Start over" })).toBeTruthy();
    expect(page.user.createTOTP).not.toHaveBeenCalled();
  });

  it("hides backup codes and refuses activation if another session takes over", async () => {
    const page = pending();
    page.user.verifyTOTP = vi.fn(async () => ({ verified: true, backupCodes: ["ABCD-1234"] }));
    window.history.replaceState(null, "", path);
    renderAuth(<Form routing="virtual" />, page);
    await screen.findByTestId("setup-two-factor-qr");
    act(() => enterOtp("123456"));
    await screen.findByText("ABCD-1234");
    act(() => {
      page.instance.client!.lastActiveSessionId = "sess_other";
      page.instance.emit();
    });
    expect(await screen.findByRole("button", { name: "Start over" })).toBeTruthy();
    expect(screen.queryByText("ABCD-1234")).toBeNull();
    expect(page.instance.setActiveCalls).toEqual([]);
  });

  it("checks the server again before submitting even when the SDK keeps this tab's session", async () => {
    const page = pending();
    window.history.replaceState(null, "", path);
    renderAuth(<Form routing="virtual" />, page);
    await screen.findByTestId("setup-two-factor-qr");
    const refreshClient = vi.fn(async () => { page.instance.client!.lastActiveSessionId = "sess_other"; });
    Object.assign(page.instance, { refreshClient });
    act(() => enterOtp("123456"));
    expect(await screen.findByRole("button", { name: "Start over" })).toBeTruthy();
    expect(refreshClient).toHaveBeenCalledOnce();
    expect(page.user.verifyTOTP).not.toHaveBeenCalled();
    expect(page.instance.setActiveCalls).toEqual([]);
  });
});

describe.each(["signIn", "signUp"] as const)("%s activation retry", (form) => {
  const Form = form === "signIn" ? SignIn : SignUp;
  const path = form === "signIn" ? "/sign-in" : "/sign-up";

  async function failActivation(status: "active" | "pending", routing: "path" | "virtual" = "virtual") {
    const harness = setupAuth({ signedIn: false });
    const { instance, session } = harness;
    const complete = vi.fn(() => {
      session.status = status;
      instance[form] = undefined;
      instance.client = { ...instance.client!, [form]: null, sessions: [session], lastActiveSessionId: session.id };
      if (status === "active") instance.session = session;
      return { status: "complete" as const, createdSessionId: session.id };
    });
    const activate = vi.spyOn(instance, "setActive").mockRejectedValueOnce({ status: 503 }).mockImplementation(async () => {
      instance.session = session;
      instance.user = authUser();
      instance.emit();
    });
    const slug = form === "signIn" ? "reset-password" : "verify-email-code";
    window.history.replaceState(null, "", `${path}/${slug}?redirect_url=%2Fwelcome`);
    if (form === "signUp") {
      instance.client!.signUp = Object.assign(makeSignUp(instance, { attemptEmailAddressVerification: complete }), {
        unverifiedFields: ["email_address"], verifications: { emailAddress: verificationOf("email_code", true) },
      });
    } else {
      instance.client!.signIn = Object.assign(makeSignIn(instance, { resetPassword: complete }), {
        status: "needs_new_password" as const, firstFactorVerification: verificationOf("password"),
      });
    }
    const view = renderAuth(<Form routing={routing} />, harness);
    if (form === "signUp") {
      await screen.findByLabelText("Verification code");
      enterOtp("123456");
    } else {
      fireEvent.change(await screen.findByLabelText(/New password/), { target: { value: "N3w-Password!23" } });
      fireEvent.change(screen.getByLabelText(/Confirm password/), { target: { value: "N3w-Password!23" } });
      fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    }
    await screen.findByRole("alert");
    expect(activate).toHaveBeenCalledOnce();
    expect(instance.navigations).toEqual([]);
    return { instance, session, activate, complete, view };
  }

  it.each(["active", "pending"] as const)("retries only the completed attempt's %s session", async (status) => {
    const { instance, activate, complete } = await failActivation(status);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    if (status === "pending") {
      await screen.findByTestId("setup-two-factor-qr");
      expect(instance.navigations).toEqual([]);
    } else {
      await waitFor(() => expect(instance.navigations.map(({ to }) => to)).toEqual(["/welcome"]));
    }
    expect(complete).toHaveBeenCalledOnce();
    expect(activate).toHaveBeenCalledTimes(2);
    expect(activate).toHaveBeenLastCalledWith({ session: expect.objectContaining({ id: SESSION_ID }) });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("drops the completed attempt on an explicit restart", async () => {
    const { instance, activate } = await failActivation("active");
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    await screen.findByLabelText(/Email address/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(activate).toHaveBeenCalledOnce();
    expect(instance.navigations).toEqual([]);
  });

  it.each(["active", "pending"] as const)("ignores the previous %s session when Start over loads a slow document", async (status) => {
    const { instance, view } = await failActivation(status, "path");
    const at = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(at);
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    view.unmount();
    resetStepTransitions();

    mockNavigation(instance.navigations.at(-1)!.to, at + 100);
    now.mockReturnValue(at + 6_500);
    const user = authUser();
    const page = setupAuth({ user });
    page.session.status = status;
    coldLoad(page, instance.navigations.at(-1)!.to, {});
    await act(async () => { renderAuth(<Form />, page); });
    expect(page.instance.navigations).toEqual([]);
    expect(user.createTOTP).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Email address/)).toBeTruthy();
  });

  it.each(["active", "pending"] as const)("ignores the previous %s session on a path restart until a new attempt completes", async (status) => {
    const page = await failActivation(status, "path");
    const { instance, session, activate, view } = page;
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    const start = `${path}?redirect_url=%2Fwelcome`;
    expect(instance.navigations.map(({ to }) => to)).toEqual([start]);
    view.unmount();
    instance.session = session;
    window.history.replaceState(null, "", start);
    renderAuth(<Form routing="path" />, page);
    fireEvent.change(await screen.findByLabelText(/Email address/), { target: { value: "new@example.com" } });
    expect(instance.navigations.map(({ to }) => to)).toEqual([start]);

    const created = { ...session, status: "active", id: "sess_new" };
    const create = () => {
      instance.client = { ...instance.client!, sessions: [created], lastActiveSessionId: created.id };
      return { status: "complete" as const, createdSessionId: created.id };
    };
    activate.mockImplementationOnce(async () => { instance.session = created; });
    if (form === "signIn") makeSignIn(instance, { create });
    else {
      makeSignUp(instance, { create });
      fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    }
    fireEvent.click(screen.getByRole("button", { name: form === "signIn" ? "Sign in" : "Create account" }));
    await waitFor(() => expect(instance.navigations.map(({ to }) => to)).toEqual([start, "/welcome"]));
    expect(activate).toHaveBeenLastCalledWith({ session: expect.objectContaining({ id: created.id }) });
  });

  async function emailLinkActivation() {
    const harness = setupAuth({ signedIn: false });
    const { instance, session } = harness;
    const sent = verificationOf("email_link", true);
    const attempt = form === "signIn"
      ? Object.assign(makeSignIn(instance), { status: "needs_first_factor", firstFactorVerification: sent })
      : Object.assign(makeSignUp(instance), { unverifiedFields: ["email_address"], verifications: { emailAddress: sent } });
    Object.assign(instance.client!, { [form]: attempt });
    Object.assign(attempt, { reload: async () => ({ ...attempt, status: "complete", createdSessionId: session.id }) });
    // The first poll finds the session the link created. Subsequent refreshes reconcile a rejected touch.
    const refreshClient = vi.fn(async () => instance.emit()).mockImplementationOnce(async () => {
      instance.client = { ...instance.client!, [form]: null, sessions: [session], lastActiveSessionId: session.id };
      instance.session = session;
      instance.emit();
    });
    Object.assign(instance, { refreshClient });
    const activate = vi.spyOn(instance, "setActive");
    renderAuth(<Form routing="virtual" forceRedirectUrl="/welcome" />, harness);
    const button = await screen.findByRole("button", { name: /already clicked/ });
    const poll = () => act(async () => void fireEvent.click(button));
    return { instance, session, refreshClient, activate, poll };
  }

  it.each(["gone", "revoked", "ended", "replaced", "refresh unavailable"])("stops polling after a rejected email-link activation (%s)", async (outcome) => {
    const { instance, session, refreshClient, activate, poll } = await emailLinkActivation();
    activate.mockRejectedValue({ status: 401, errors: [{ code: "authentication_invalid" }] });
    if (outcome === "refresh unavailable") refreshClient.mockRejectedValueOnce({ status: 503 });
    refreshClient.mockImplementationOnce(async () => {
      const other = outcome === "replaced" ? { ...session, id: "other" } : null;
      const sessions = outcome === "revoked" || outcome === "ended" ? [{ ...session, status: outcome }] : [];
      if (other) sessions.push(other);
      instance.client = { ...instance.client!, sessions, lastActiveSessionId: other?.id ?? null };
      instance.session = other;
      instance.emit();
    });
    await poll();
    if (outcome === "refresh unavailable") expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    await act(async () => void fireEvent.focus(window));
    await act(async () => void fireEvent.focus(window));
    expect(activate).toHaveBeenCalledOnce();
    expect(refreshClient).toHaveBeenCalledTimes(outcome === "refresh unavailable" ? 3 : 2);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByRole("button", { name: "Start over" })).toBeTruthy();
    expect(instance.navigations).toEqual([]);
  });

  it.each(["transient", "still live"])("retries email-link activation automatically only on transient errors (%s)", async (outcome) => {
    const { instance, refreshClient, activate, poll } = await emailLinkActivation();
    activate.mockRejectedValueOnce(outcome === "transient" ? { status: 503 } : { code: "authentication_invalid" });
    await poll();
    const retry = screen.getByRole("button", { name: "Try again" });
    await act(async () => void fireEvent.focus(window));
    if (outcome === "still live") {
      expect(activate).toHaveBeenCalledOnce();
      expect(refreshClient).toHaveBeenCalledTimes(2);
      await act(async () => void fireEvent.click(retry));
    }
    expect(activate).toHaveBeenCalledTimes(2);
    expect(instance.navigations.map(({ to }) => to)).toEqual(["/welcome"]);
  });

  it.each(["replaced", "abandoned"])("rejects a session %s before retry", async (state) => {
    const { instance, session, activate } = await failActivation("active");
    const other = state === "replaced" ? { ...session, id: "sess_other" } : { ...session, status: "abandoned" };
    instance.session = other;
    instance.client = { ...instance.client!, sessions: [other], lastActiveSessionId: other.id };
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Try again" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    await screen.findByLabelText(/Email address/);
    expect(activate).toHaveBeenCalledOnce();
    expect(instance.navigations).toEqual([]);
  });
});

describe("unfinished provider callbacks", () => {
  it.each(["", "&__orbit_attempt=sua_old"])("rejects another sign-up without losing the invitation (%s)", async (owner) => {
    const page = setupAuth({ signedIn: false });
    const signUp = Object.assign(makeSignUp(page.instance), { emailAddress: "other@example.com", unverifiedFields: ["email_address"] });
    const start = "/sign-up?__orbit_ticket=inv&redirect_url=%2Fwelcome";
    coldLoad(page, `${start}&__orbit_status=missing_requirements${owner}`, { signUp });
    renderAuth(<SignUp routing="virtual" />, page);
    await screen.findByText(/This attempt has expired/);
    expect(screen.queryByText(/other@example.com/)).toBeNull();
    expect(signUp.prepareEmailAddressVerification).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start over" }));
    await screen.findByRole("button", { name: "Create account" });
    expect(window.location.pathname + window.location.search).toBe(start);
  });

  it.each(["needs_new_password", "needs_second_factor", "needs_first_factor", "transferable"] as const)(
    "rejects missing and replaced owners on either form for %s", async (status) => {
      for (const Form of [SignUp, SignIn]) {
        for (const owner of ["", "&__orbit_attempt=sia_old"]) {
          const page = setupAuth({ signedIn: false });
          const signIn = status === "transferable" ? transferableSignIn(page.instance)
            : Object.assign(makeSignIn(page.instance), { status, supportedSecondFactors: [{ strategy: "email_code" }] });
          coldLoad(page, `/?__orbit_status=${status}${owner}`, { signIn });
          const view = renderAuth(<Form routing="virtual" />, page);
          await screen.findByText(/This attempt has expired/);
          expect(screen.getByRole("button", { name: "Start over" })).toBeTruthy();
          expect(screen.queryByLabelText(/password/i)).toBeNull();
          expect(signIn.prepareSecondFactor).not.toHaveBeenCalled();
          expect(page.instance.navigations).toEqual([]);
          view.unmount();
        }
      }
    },
  );

  it("offers Start over when the server reports a replaced transfer on submit", async () => {
    const page = setupAuth({ signedIn: false });
    const signUp = makeSignUp(page.instance);
    vi.mocked(signUp.create).mockRejectedValueOnce({ code: "client_state_invalid" });
    coldLoad(page, "/sign-up?__orbit_status=transferable&__orbit_attempt=sia_1", { signIn: transferableSignIn(page.instance) });
    renderAuth(<SignUp routing="virtual" />, page);
    fireEvent.change(await screen.findByLabelText(/Email address/), { target: { value: "new@example.com" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await screen.findByRole("button", { name: "Start over" });
    expect(signUp.create).toHaveBeenCalledWith(expect.objectContaining({ transfer: true, transferSignInId: "sia_1" }));
  });

  it.each([accept, "/welcome"])("keeps %s when restarting a superseded converted sign-in", async (target) => {
    const page = setupAuth({ signedIn: false });
    const signIn = Object.assign(makeSignIn(page.instance), { status: "needs_new_password" as const });
    const query = `redirect_url=${encodeURIComponent(target)}&__orbit_status=needs_new_password&__orbit_attempt=sia_1`;
    Object.assign(page.instance, { fapi: { baseUrl: origin } });
    coldLoad(page, `/sign-up?__orbit_ticket=inv&${query}`, { signIn });
    const view = renderAuth(<SignUp />, page);
    await waitFor(() => expect(page.instance.navigations.map(({ to }) => to)).toEqual([`/sign-in?${query}`]));
    view.unmount();
    const next = setupAuth({ signedIn: false });
    Object.assign(next.instance, { fapi: { baseUrl: origin } });
    coldLoad(next, page.instance.navigations[0].to, { signIn: { ...signIn, id: "sia_other" } });
    renderAuth(<SignIn />, next);
    const restart = await screen.findByRole("button", { name: "Start over" });
    expect(screen.queryByLabelText(/New password/)).toBeNull();
    fireEvent.click(restart);
    expect(next.instance.navigations.at(-1)?.to).toBe(`/sign-in?redirect_url=${encodeURIComponent(target)}`);
  });
});
