"use client";

import * as React from "react";
import { useRouter } from "@tanstack/react-router";
import {
  OrbitIDProvider as ReactOrbitIDProvider,
  useOrbitID,
  getOrbitIDInstance,
  type OrbitIDProviderProps,
} from "@orbitid/react";
import type { InitialAuthState } from "./auth-state";
import { ENV_KEYS, frontendApiFromPublishableKey, getPublicEnv, readPublicEnv } from "./public-env";

export type ClientOrbitIDProviderProps = Omit<
  OrbitIDProviderProps,
  "publishableKey" | "initialState" | "signInUrl" | "signUpUrl"
> & {
  publishableKey?: string;
  signInUrl?: string;
  signUpUrl?: string;
  /** Deprecated alias for `signInFallbackRedirectUrl`. */
  afterSignInUrl?: string;
  /** Deprecated alias for `signUpFallbackRedirectUrl`. */
  afterSignUpUrl?: string;
  apiUrl?: string;
  /** Hydration snapshot returned by initialAuthState() in the root loader. */
  initialState?: InitialAuthState;
};

/** Re-run the active loaders once the browser SDK has a fresh token. */
export function HandshakeRefresher({ enabled = true }: { enabled?: boolean }) {
  const orbit = useOrbitID();
  const router = useRouter();
  const refreshed = React.useRef(false);

  React.useEffect(() => {
    if (!enabled || refreshed.current) return;
    let cancelled = false;

    const refreshWhenReady = async () => {
      if (cancelled || refreshed.current) return;
      let token: string | null = null;
      try {
        token = await orbit.session?.getToken?.() ?? null;
      } catch {
        token = null;
      }
      if (!token || cancelled || refreshed.current) return;
      refreshed.current = true;
      void router.invalidate();
    };

    void refreshWhenReady();
    const unsubscribe = orbit.addListener(() => {
      void refreshWhenReady();
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [enabled, orbit, router]);

  return null;
}

export function ClientOrbitIDProvider({
  children,
  publishableKey,
  signInUrl,
  signUpUrl,
  afterSignInUrl,
  afterSignUpUrl,
  initialState,
  apiUrl,
  ...rest
}: ClientOrbitIDProviderProps) {
  const router = useRouter();
  const env = getPublicEnv({ publishableKey, apiUrl, signInUrl, signUpUrl, afterSignInUrl, afterSignUpUrl });

  const apiOverride = apiUrl ?? readPublicEnv(ENV_KEYS.apiUrl);

  const push = React.useCallback((href: string) => router.navigate({ href }), [router]);
  const replace = React.useCallback((href: string) => router.navigate({ href, replace: true }), [router]);
  const routerPush = rest.routerPush ?? push;
  const routerReplace = rest.routerReplace ?? replace;
  // The React provider exposes the transport override through its instance factory.
  // Never populate that browser singleton during SSR.
  const orbit = rest.orbit ?? (typeof window !== "undefined" && env.publishableKey
    ? getOrbitIDInstance(env.publishableKey, {
        // Without an override the SDK reads the URL from the key itself, and reports a malformed one.
        frontendApi: apiOverride,
        // Tokens name the instance in the key, whichever URL requests go through.
        issuer: apiOverride ? frontendApiFromPublishableKey(env.publishableKey) ?? undefined : undefined,
        signInUrl: env.signInUrl,
        signUpUrl: env.signUpUrl,
        userProfileUrl: rest.userProfileUrl,
        organizationProfileUrl: rest.organizationProfileUrl,
        createOrganizationUrl: rest.createOrganizationUrl,
        afterSignOutUrl: rest.afterSignOutUrl,
        routerPush,
        routerReplace,
      })
    : undefined);

  return (
    <ReactOrbitIDProvider
      {...rest}
      orbit={orbit}
      publishableKey={env.publishableKey ?? ""}
      signInUrl={env.signInUrl}
      signUpUrl={env.signUpUrl}
      signInFallbackRedirectUrl={rest.signInFallbackRedirectUrl ?? env.afterSignInUrl}
      signUpFallbackRedirectUrl={rest.signUpFallbackRedirectUrl ?? env.afterSignUpUrl}
      routerPush={routerPush}
      routerReplace={routerReplace}
      initialState={initialState}
    >
      {children}
      {initialState?.status === "handshake" ? <HandshakeRefresher /> : null}
    </ReactOrbitIDProvider>
  );
}
