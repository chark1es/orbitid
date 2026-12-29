import { getOrbitIDInstance, getPublicEnv } from "@orbitid/tanstack-start";

/** Renew an expired token through the provider's browser SDK. False when no live session is left. */
export async function refreshSession(): Promise<boolean> {
  const { publishableKey } = getPublicEnv();
  if (!publishableKey) return false;
  try {
    return !!(await getOrbitIDInstance(publishableKey).session?.getToken({ skipCache: true }));
  } catch {
    return false;
  }
}
