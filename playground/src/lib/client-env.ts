/** Browser-safe lookup from the public Vite environment. */
export function frontendApiUrl(): string | null {
  const key = import.meta.env.VITE_ORBITID_PUBLISHABLE_KEY?.trim();
  const match = key ? /^pk_(?:test|live)_([A-Za-z0-9_-]+)$/.exec(key) : null;
  if (match?.[1]) {
    try {
      const base64 = match[1].replace(/-/g, "+").replace(/_/g, "/");
      const decoded = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
      if (/^https?:\/\//.test(decoded)) return decoded.replace(/\/+$/, "");
    } catch {
      // Fall through to the explicit override.
    }
  }
  const explicit = import.meta.env.VITE_ORBITID_API_URL?.trim();
  return explicit ? explicit.replace(/\/+$/, "") : null;
}
