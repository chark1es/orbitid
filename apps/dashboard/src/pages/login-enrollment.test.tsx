import { OrbitID } from "@orbitid/js";
import { encodePublishableKey } from "@orbitid/shared";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setApiUrl } from "../lib/api";
import { getRouter } from "../router";
import { TestRouter } from "../test/router";

// input-otp checks for password manager badges, which jsdom cannot hit-test.
document.elementFromPoint ??= () => null;

afterEach(() => {
  window.history.replaceState(null, "", "/");
  document.cookie = "__session=; Path=/; Max-Age=0";
  document.cookie = "__client_uat=; Path=/; Max-Age=0";
});

function renderLogin(page: string, destination = "/welcome") {
  const load = vi.spyOn(OrbitID.prototype, "load");
  const navigate = vi.fn(async () => {});
  const dashboard: typeof getRouter = (history) => {
    const router = getRouter(history);
    vi.spyOn(router, "navigate").mockImplementation(navigate);
    return router;
  };
  const url = new URL(page, window.location.origin);
  url.searchParams.set("redirect_url", destination);
  window.history.replaceState(null, "", url);
  const view = render(<TestRouter dashboard={dashboard} browser />);
  return {
    navigate,
    close() {
      view.unmount();
      for (const orbit of new Set(load.mock.contexts)) {
        if (orbit instanceof OrbitID) orbit.dispose();
      }
    },
  };
}

it("starts a fresh hosted sign-in and returns to the prefixed invitation after activation", async () => {
  const api = window.location.origin + "/issuer";
  setApiUrl(api);
  const accept = api + "/v1/client/organization_invitations/accept?ticket=t&signed_in=1";
  const old = { id: "sia_old", status: "needs_new_password", identifier: "other@example.com", abandon_at: Date.now() + 60_000 };
  const client = { object: "client", id: "client_1", sessions: [], sign_in: old };
  const attempt = {
    id: "sia_1", status: "needs_first_factor", identifier: "invitee@example.com", abandon_at: Date.now() + 60_000,
    supported_first_factors: [{ strategy: "password" }],
  };
  const session = { id: "sess_1", status: "active", user: { id: "user_1" } };
  const active = { ...client, sign_in: null, sessions: [session], last_active_session_id: session.id };
  const redirect = vi.spyOn(OrbitID.prototype, "navigate").mockImplementation(() => {});
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    switch (url.replace(api, "")) {
      case "/health": return Response.json({ publishable_key: encodePublishableKey(api) });
      case "/v1/operator_sessions/status": return Response.json({ operator_session: null, setup_required: false, user: null });
      case "/v1/client/environment": return Response.json({ response: { object: "environment" } });
      case "/v1/client": return Response.json({ response: client });
      case "/v1/client/sign_ins": return Response.json({ response: attempt, client: { ...client, sign_in: attempt } });
      case "/v1/client/sign_ins/sia_1/attempt_first_factor":
        return Response.json({ response: { id: attempt.id, status: "complete", created_session_id: session.id }, client: active });
      case "/v1/client/sessions/sess_1/touch": return Response.json({ response: session, client: active });
      case "/v1/client/sessions/sess_1/tokens": {
        const claims = { sid: session.id, iss: api, exp: Math.floor(Date.now() / 1000) + 60 };
        return Response.json({ jwt: `header.${btoa(JSON.stringify(claims))}.signature` });
      }
      default: throw new Error(`Unexpected request to ${url}`);
    }
  });
  const { close } = renderLogin("/sign-in", accept);
  try {
    const email = await screen.findByLabelText(/Email address/);
    expect(screen.queryByLabelText(/^New password/)).toBeNull();
    fireEvent.change(email, { target: { value: attempt.identifier } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(redirect).toHaveBeenCalledExactlyOnceWith(accept, { replace: true }));
  } finally {
    close();
  }
});

it.each([
  "/sign-up?__orbit_ticket=inv&__orbit_status=complete&__orbit_session=sess_1",
  "/login?__orbit_status=complete&__orbit_session=sess_1",
  "/login",
  "/sign-up",
])(
  "keeps enrollment mounted until the form follows the destination on %s",
  async (page) => {
    const user = { id: "user_1", email_address: "ada@example.com", console_access: false };
    const session = { id: "sess_1", status: "pending", user, expire_at: Date.now() + 60_000 };
    const client = { object: "client", id: "client_1", sessions: [session], last_active_session_id: session.id };
    let releaseTouch!: () => void;
    const touch = new Promise<void>((resolve) => { releaseTouch = resolve; });
    const touching = vi.fn();
    const status = vi.fn(() => Response.json({
      operator_session: null, setup_required: false, user: session.status === "active" ? user : null,
    }));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const path = new URL(String(input), window.location.origin).pathname;
      switch (path) {
        case "/v1/operator_sessions/status": return status();
        case "/health": return Response.json({ publishable_key: encodePublishableKey(window.location.origin) });
        case "/v1/client/environment": return Response.json({ response: { object: "environment" } });
        case "/v1/client": return Response.json({ response: client, client });
        case "/v1/client/me/totp": return Response.json({ response: { secret: "SECRET" } });
        case "/v1/client/me/totp/attempt_verification":
          session.status = "active";
          return Response.json({ response: { verified: true, backup_codes: ["BACKUP"] } });
        case "/v1/client/sessions/sess_1/tokens": {
          const claims = { sid: session.id, sts: session.status, exp: Math.floor(Date.now() / 1000) + 60 };
          return Response.json({ jwt: `header.${btoa(JSON.stringify(claims))}.signature` });
        }
        case "/v1/client/sessions/sess_1/touch":
          touching();
          await touch;
          return Response.json({ response: session, client });
        default: throw new Error(`Unexpected request to ${path}`);
      }
    });

    const { navigate, close } = renderLogin(page);
    try {
      fireEvent.change(await screen.findByLabelText(/6-digit code from your authenticator app/), { target: { value: "123456" } });
      await screen.findByText("BACKUP");
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      await waitFor(() => expect(touching).toHaveBeenCalledOnce());
      expect(status).toHaveBeenCalledOnce();
      expect(navigate).not.toHaveBeenCalled();
      expect(screen.getByText("BACKUP")).toBeTruthy();

      await act(async () => releaseTouch());
      await waitFor(() => expect(navigate).toHaveBeenCalledWith({ href: "/welcome", replace: true, reloadDocument: true }));
      expect(navigate).toHaveBeenCalledOnce();
    } finally {
      releaseTouch();
      close();
    }
  },
);

it.each(["/sign-up", "/login"])("retries only session activation after completing %s", async (page) => {
  const email = "ada@example.com";
  const session = { id: "sess_1", status: "active", user: { id: "user_1", email_address: email } };
  const client = { object: "client", id: "client_1", sessions: [], last_active_session_id: null };
  const signedIn = { ...client, sessions: [session], last_active_session_id: session.id };
  const abandon_at = Date.now() + 60_000;
  const signUp = {
    id: "sua_1", status: "missing_requirements", email_address: email, unverified_fields: ["email_address"], abandon_at,
  };
  const signIn = {
    id: "sia_1", status: "needs_first_factor", identifier: email, supported_first_factors: [{ strategy: "password" }], abandon_at,
  };
  const complete = vi.fn((id: string) => Response.json({
    response: { id, status: "complete", created_session_id: session.id }, client: signedIn,
  }));
  const status = vi.fn(() => Response.json({ operator_session: null, setup_required: false, user: null }));
  let touches = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = new URL(String(input), window.location.origin).pathname;
    switch (path) {
      case "/v1/operator_sessions/status": return status();
      case "/health": return Response.json({ publishable_key: encodePublishableKey(window.location.origin) });
      case "/v1/client/environment": return Response.json({ response: { object: "environment" } });
      case "/v1/client": return Response.json({ response: client, client });
      case "/v1/client/sign_ups":
      case "/v1/client/sign_ups/sua_1/prepare_verification":
        return Response.json({ response: signUp, client: { ...client, sign_up: signUp } });
      case "/v1/client/sign_ups/sua_1/attempt_verification": return complete(signUp.id);
      case "/v1/client/sign_ins": return Response.json({ response: signIn, client: { ...client, sign_in: signIn } });
      case "/v1/client/sign_ins/sia_1/attempt_first_factor": {
        const reset = { ...signIn, status: "needs_new_password", first_factor_verification: { strategy: "password", status: "verified" } };
        return Response.json({ response: reset, client: { ...client, sign_in: reset } });
      }
      case "/v1/client/sign_ins/sia_1/reset_password": return complete(signIn.id);
      case "/v1/client/sessions/sess_1/tokens": {
        const claims = { sid: session.id, sts: session.status, exp: Math.floor(Date.now() / 1000) + 60 };
        return Response.json({ jwt: `header.${btoa(JSON.stringify(claims))}.signature` });
      }
      case "/v1/client/sessions/sess_1/touch":
        if (++touches === 1) return Response.json({ errors: [{ code: "internal_server_error", message: "offline" }] }, { status: 503 });
        return Response.json({ response: session, client: signedIn });
      default: throw new Error(`Unexpected request to ${path}`);
    }
  });

  const { navigate, close } = renderLogin(page);
  try {
    fireEvent.change(await screen.findByLabelText(/Email address/), { target: { value: email } });
    if (page === "/sign-up") {
      fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "Sup3r-Secret!" } });
      fireEvent.click(screen.getByRole("button", { name: "Create account" }));
      fireEvent.change(await screen.findByLabelText("Verification code"), { target: { value: "123456" } });
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
      fireEvent.change(await screen.findByLabelText(/^Password/), { target: { value: "Temp0rary-pass!" } });
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      fireEvent.change(await screen.findByLabelText(/New password/), { target: { value: "N3w-Password!23" } });
      fireEvent.change(screen.getByLabelText(/Confirm password/), { target: { value: "N3w-Password!23" } });
      fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    }
    await screen.findByRole("alert");
    expect(touches).toBe(1);
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(touches).toBe(2));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ href: "/welcome", replace: true, reloadDocument: true }));
    expect(navigate).toHaveBeenCalledOnce();
    expect(status).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledOnce();
  } finally {
    close();
  }
});
