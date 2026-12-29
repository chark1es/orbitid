import "@tanstack/react-start/server-only";

export {
  auth,
  getAuth,
  initialAuthState,
  redirectToSignIn,
  redirectToSignUp,
  type AuthObject,
  type AuthStatus,
  type InitialAuthState,
  type ProtectParams,
} from "./server-auth";

export { currentUser } from "./server-client";
export { orbitIdClient } from "./backend-client";

export {
  verifyWebhook,
  WebhookVerificationError,
  type WebhookRequestLike,
  type VerifyWebhookInput,
  type VerifyWebhookOptions,
} from "./webhooks";

export { orbitIdMiddleware } from "./middleware";
export type {
  ContentSecurityPolicy,
  ContentSecurityPolicyOptions,
  MiddlewareAuthObject,
  MiddlewareHandler,
  MiddlewareResult,
  OrbitIdMiddlewareOptions,
} from "./middleware";

export {
  HANDSHAKE_MARKER_COOKIE,
  buildHandshakeUrl,
  completeHandshake,
  isNavigationRequest,
  redirectToHandshake,
} from "./handshake";
export type { HandshakeOptions, HandshakeOutcome } from "./handshake";

export { compileRoutePattern, createRouteMatcher } from "./route-matcher";
export type {
  RouteMatcher,
  RouteMatcherParam,
  RouteMatcherPattern,
  RouteMatcherRequest,
} from "./route-matcher";
