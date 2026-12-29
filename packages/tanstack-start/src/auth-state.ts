import { redirect, notFound } from "@tanstack/react-router";
import type {
  AuthObject as BaseAuthObject,
  ReverificationConfig,
  SessionClaims,
} from "@orbitid/shared";
import { toAbsoluteUrl, type ResolvedServerEnv } from "./env";
import type { AUTH_REASONS, AuthStatus } from "./status";
import { buildAuthUrl } from "./public-env";

export type { AuthStatus } from "./status";

export type AuthReason = (typeof AUTH_REASONS)[keyof typeof AUTH_REASONS] | (string & {});

/** Internal, verified auth state attached to the request by `orbitIdMiddleware`. */
export interface RequestAuthState {
  status: AuthStatus;
  /** Raw `__session` JWT. Omitted for `handshake` so the client refreshes it. */
  token: string | null;
  reason?: AuthReason;
  message?: string;
  claims: SessionClaims | null;
  /** Absolute request URL, used for `redirect_url` on sign-in redirects. */
  url: string;
}

export interface ProtectParams {
  role?: string;
  permission?: string;
  feature?: string;
  /** Escape hatch for arbitrary checks; receives the same `AuthObject`. */
  has?: (auth: BaseAuthObject) => boolean;
  /** Signed-out handling. Default `redirect`; `throw` raises instead of navigating. */
  unauthenticated?: "redirect" | "throw";
  /** Signed-in-but-unauthorized handling. Default `notFound`. */
  unauthorized?: "notFound" | "redirect" | "throw";
  /** Signed-in-but-unauthorized redirect target (overrides `unauthorized`). */
  unauthorizedUrl?: string;
  /** Sign-in redirect override. */
  redirectUrl?: string;
  returnBackUrl?: string;
}

export interface AuthObject extends BaseAuthObject {
  /** Throws/redirects unless the caller satisfies the checks; returns itself when allowed. */
  protect: (params?: ProtectParams) => Promise<AuthObject>;
  redirectToSignIn: (opts?: { returnBackUrl?: string }) => never;
  redirectToSignUp: (opts?: { returnBackUrl?: string }) => never;
}

export interface CreateAuthObjectParams extends RequestAuthState {
  env: ResolvedServerEnv;
  /** Overrides the default `__session` token, e.g. for custom JWT templates. */
  getTokenOverride?: (opts?: { template?: string }) => Promise<string | null>;
}

const REVERIFICATION_PRESETS = {
  strict_mfa: { level: "multi_factor", afterMinutes: 10 },
  strict: { level: "first_factor", afterMinutes: 10 },
  moderate: { level: "first_factor", afterMinutes: 60 },
  lax: { level: "first_factor", afterMinutes: 1440 },
} as const;

function reverificationSatisfied(
  config: ReverificationConfig,
  factorVerificationAge: [number, number] | undefined,
  sessionStatus: "active" | "pending" | null,
): boolean {
  if (sessionStatus === "pending") return false;
  const resolved = typeof config === "string" ? REVERIFICATION_PRESETS[config] : config;
  if (!factorVerificationAge) return false;
  const [firstFactorAge, secondFactorAge] = factorVerificationAge;
  const firstOk = firstFactorAge >= 0 && firstFactorAge <= resolved.afterMinutes;
  const secondOk = secondFactorAge >= 0 && secondFactorAge <= resolved.afterMinutes;
  switch (resolved.level) {
    case "first_factor":
      return firstOk;
    case "second_factor":
      return secondOk;
    case "multi_factor":
      return firstOk && secondOk;
    default:
      return false;
  }
}

function featureList(claims: SessionClaims): string[] {
  const raw = claims.fea ?? claims.features;
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === "string");
  if (raw && typeof raw === "object") {
    return Object.entries(raw)
      .filter(([, enabled]) => Boolean(enabled))
      .map(([feature]) => feature);
  }
  return [];
}

/** Instance role keys (`app:...`) from the token; the union of their permissions is `role_permissions`. */
function instanceRoleKeys(claims: SessionClaims | null): string[] {
  const raw = claims?.roles;
  return Array.isArray(raw) ? raw.filter((role): role is string => typeof role === "string") : [];
}

function instanceRolePermissions(claims: SessionClaims | null): string[] {
  const raw = claims?.role_permissions;
  return Array.isArray(raw) ? raw.filter((permission): permission is string => typeof permission === "string") : [];
}

/** True when a granted list covers `requested`, honouring a `prefix:*` wildcard grant. */
function grantsPermission(granted: string[], requested: string): boolean {
  return granted.some((permission) => permission === requested || (permission.endsWith(":*") && requested.startsWith(permission.slice(0, -1))));
}

/** Build the public `has()` predicate from verified claims. */
export function createHasChecker(
  claims: SessionClaims | null,
  sessionStatus: "active" | "pending" | null,
): BaseAuthObject["has"] {
  return (check) => {
    if (!claims) return false;
    if (sessionStatus === "pending") return false;
    // `has({})` asks nothing; answering `true` would let a gate built from missing parameters pass. `protect()`
    // with no checks is unaffected: it calls `has()` only for the checks the caller actually passed.
    if (
      check.role === undefined &&
      check.permission === undefined &&
      check.feature === undefined &&
      check.reverification === undefined
    ) {
      return false;
    }
    if (check.role !== undefined) {
      // Instance roles (`app:...`) are independent of the organization role; `{ role }` matches either.
      const owned = new Set(instanceRoleKeys(claims));
      if (typeof claims.org_role === "string") owned.add(claims.org_role);
      if (!owned.has(check.role)) return false;
    }
    if (check.permission !== undefined) {
      if (
        !grantsPermission(claims.org_permissions ?? [], check.permission) &&
        !grantsPermission(instanceRolePermissions(claims), check.permission)
      ) {
        return false;
      }
    }
    if (check.feature !== undefined) {
      if (!featureList(claims).includes(check.feature)) return false;
    }
    if (check.reverification !== undefined) {
      return reverificationSatisfied(check.reverification, claims.fva, sessionStatus);
    }
    return true;
  };
}

export function satisfiesProtectChecks(auth: BaseAuthObject, params: ProtectParams): boolean {
  if (params.role !== undefined && !auth.has({ role: params.role })) return false;
  if (params.permission !== undefined && !auth.has({ permission: params.permission })) return false;
  if (params.feature !== undefined && !auth.has({ feature: params.feature })) return false;
  if (params.has && !params.has(auth)) return false;
  return true;
}

/** Router's not-found, with the status a server route needs because it has no not-found page to render. */
export function denied() {
  return Object.assign(notFound(), { statusCode: 404 });
}

export function redirectTo(href: string): never {
  throw redirect({ href, headers: { "cache-control": "no-store" } });
}

export function createAuthObject(params: CreateAuthObjectParams): AuthObject {
  const { token, status } = params;
  const claims = status === "signed-in" ? params.claims : null;
  const { env, url } = params;
  const sessionStatus = claims?.sts ?? (status === "signed-in" ? "active" : null);
  const userToken = params.getTokenOverride ?? (async () => token);
  // A pending session (e.g. required MFA not yet set up) is not a signed-in user.
  const authenticated = sessionStatus === "pending" ? null : claims;

  const auth: AuthObject = {
    userId: authenticated?.sub ?? null,
    sessionId: claims?.sid ?? null,
    orgId: authenticated?.org_id ?? null,
    orgRole: authenticated?.org_role ?? null,
    orgSlug: authenticated?.org_slug ?? null,
    orgPermissions: authenticated?.org_permissions ?? null,
    // Instance-wide roles (`app:...`) are separate from the organization role; a pending session has neither.
    roles: instanceRoleKeys(authenticated),
    rolePermissions: instanceRolePermissions(authenticated),
    actor: authenticated?.act ?? null,
    sessionClaims: claims,
    sessionStatus,
    isAuthenticated: status === "signed-in" && authenticated !== null,
    getToken: userToken,
    has: createHasChecker(claims, sessionStatus),
    redirectToSignIn(opts?: { returnBackUrl?: string }): never {
      redirectTo(buildAuthUrl(toAbsoluteUrl(env.signInUrl, url), opts?.returnBackUrl ?? url));
    },
    redirectToSignUp(opts): never {
      redirectTo(buildAuthUrl(toAbsoluteUrl(env.signUpUrl, url), opts?.returnBackUrl ?? url));
    },
    async protect(protectParams: ProtectParams = {}) {
      if (auth.isAuthenticated && satisfiesProtectChecks(auth, protectParams)) return auth;

      if (!auth.isAuthenticated) {
        if (protectParams.unauthenticated === "throw") {
          throw new Error(
            `Not authenticated: ${params.reason ?? "no-session"}${params.message ? ` (${params.message})` : ""}`,
          );
        }
        if (protectParams.redirectUrl !== undefined) {
          redirectTo(toAbsoluteUrl(protectParams.redirectUrl, url));
        }
        return auth.redirectToSignIn(protectParams);
      }

      if (protectParams.unauthorizedUrl) {
        redirectTo(toAbsoluteUrl(protectParams.unauthorizedUrl, url));
      }
      if (protectParams.unauthorized === "redirect") {
        redirectTo(toAbsoluteUrl(protectParams.redirectUrl ?? env.signInUrl, url));
      }
      if (protectParams.unauthorized === "throw") {
        throw new Error("Not authorized");
      }
      throw denied();
    },
  };

  return auth;
}

// JWT payloads are JSON. Hide the open unknown index signatures from Start's strict
// serializer type while preserving every custom claim in the snapshot at runtime.
type KnownFields<T> = { [K in keyof T as string extends K ? never : number extends K ? never : K]: T[K] };
type SnapshotClaims = Omit<KnownFields<SessionClaims>, "act"> & {
  act?: KnownFields<NonNullable<SessionClaims["act"]>>;
};

/** Auth state forwarded to the client provider for SSR hydration. */
export interface InitialAuthState {
  status: AuthStatus;
  userId: string | null;
  sessionId: string | null;
  orgId: string | null;
  orgRole: string | null;
  orgSlug: string | null;
  orgPermissions: string[] | null;
  sessionStatus: BaseAuthObject["sessionStatus"];
  sessionClaims: SnapshotClaims | null;
  reason?: string;
}

export function toInitialAuthState(auth: BaseAuthObject, status: AuthStatus, reason?: string): InitialAuthState {
  return {
    status,
    userId: auth.userId,
    sessionId: auth.sessionId,
    orgId: auth.orgId,
    orgRole: auth.orgRole,
    orgSlug: auth.orgSlug,
    orgPermissions: auth.orgPermissions,
    sessionStatus: auth.sessionStatus,
    // React falls back to claims.sub during SSR. A pending session must not appear active.
    sessionClaims: auth.sessionStatus === "pending" ? null : auth.sessionClaims,
    reason,
  };
}
