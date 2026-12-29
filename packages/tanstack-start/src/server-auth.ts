import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { createAuthObject, redirectTo, toInitialAuthState, type AuthObject, type InitialAuthState } from "./auth-state";
import { clientFor } from "./backend-client";
import { toAbsoluteUrl } from "./env";
import { buildAuthUrl } from "./public-env";
import { requestContext, requestEnv } from "./request-state";

export type { AuthObject, AuthStatus, InitialAuthState, ProtectParams } from "./auth-state";

/** Accept a Fetch Request, including requests outside Start's middleware pipeline. */
export async function getAuth(request: Request): Promise<AuthObject> {
  const context = requestContext(request);
  const { env } = context;
  const state = await context.state;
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
  const state = await requestContext(getRequest()).state;
  return toInitialAuthState(session, state.status, state.reason);
}

export function redirectToSignIn(opts: { returnBackUrl?: string } = {}): never {
  const request = getRequest();
  redirectTo(buildAuthUrl(toAbsoluteUrl(requestEnv(request).signInUrl, request.url), opts.returnBackUrl));
}

export function redirectToSignUp(opts: { returnBackUrl?: string } = {}): never {
  const request = getRequest();
  redirectTo(buildAuthUrl(toAbsoluteUrl(requestEnv(request).signUpUrl, request.url), opts.returnBackUrl));
}
