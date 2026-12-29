/** Request status shared by the middleware and the hydration snapshot. */
export type AuthStatus = "signed-in" | "signed-out" | "handshake";

export const AUTH_STATUS = {
  signedIn: "signed-in",
  signedOut: "signed-out",
  handshake: "handshake",
} as const satisfies Record<string, AuthStatus>;

export const AUTH_REASONS = {
  noSession: "no-session",
  noToken: "session-token-missing",
  expiredToken: "session-token-expired",
  invalidToken: "session-token-invalid",
  unverifiableKey: "session-token-unverifiable-key",
  missingKey: "session-token-unverifiable",
  unauthorizedParty: "unauthorized-party",
  handshake: "handshake",
} as const;
