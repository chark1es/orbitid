import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { createAuthObject, redirectTo, toInitialAuthState, type AuthObject, type InitialAuthState } from "./auth-state";
import { clientFor } from "./backend-client";
import { getServerEnv, toAbsoluteUrl } from "./env";
import { buildAuthUrl } from "./public-env";
import { requestState } from "./request-state";

export type { AuthObject, AuthStatus, InitialAuthState, ProtectParams } from "./auth-state";

/** Accept a Fetch Request, including requests outside Start's middleware pipeline. */
export async function getAuth(request: Request): Promise<AuthObject> {
  const { state, env } = await requestState(request);
  return createAuthObject({
    ...state,
    env,
    getTokenOverride: async (opts) => {
      if (!opts?.template) return state.token;
      const sessionId = state.claims?.sid;
      if (!sessionId || !state.token) return null;
      const { jwt } = await clientFor(env).sessions.getToken(sessionId, {
        template: opts.template,
        sessionToken: state.token,
      });
      return jwt;
    },
  });
}

export async function auth(): Promise<AuthObject> {
  setResponseHeader("cache-control", "no-store");
  return getAuth(getRequest());
}

/** Only the snapshot should cross a loader or server function boundary. */
export async function initialAuthState(): Promise<InitialAuthState> {
  const session = await auth();
  const { state } = await requestState(getRequest());
  return toInitialAuthState(session, state.status, state.reason);
}

export function redirectToSignIn(opts: { returnBackUrl?: string } = {}): never {
  redirectTo(buildAuthUrl(toAbsoluteUrl(getServerEnv().signInUrl, getRequest().url), opts.returnBackUrl));
}

export function redirectToSignUp(opts: { returnBackUrl?: string } = {}): never {
  redirectTo(buildAuthUrl(toAbsoluteUrl(getServerEnv().signUpUrl, getRequest().url), opts.returnBackUrl));
}
