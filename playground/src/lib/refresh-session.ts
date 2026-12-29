import { getOrbitIDInstance, getPublicEnv, loadOrbitID } from "@orbitid/tanstack-start";

/** Renew an expired token through the provider's browser SDK. False when no live session is left. */
export async function refreshSession(): Promise<boolean> {
  const { publishableKey } = getPublicEnv();
  if (!publishableKey) return false;
  try {
    const orbit = getOrbitIDInstance(publishableKey);
    // The session is unknown until the SDK the provider started has loaded.
    await loadOrbitID(orbit);
    return !!(await orbit.session?.getToken({ skipCache: true }));
  } catch {
    return false;
  }
}
