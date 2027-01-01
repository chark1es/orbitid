import type { ClientJSON, SessionJSON, SignInJSON, SignUpJSON } from "./resources";

/** A spent email link stays verified. Only its original attempt can identify the session it created. */
export async function verifiedAttemptSession(
  origin: string,
  form: "sign_in" | "sign_up",
  id: string,
  signal: AbortSignal,
): Promise<SessionJSON | null> {
  if (!/^[\w-]+$/.test(id)) return null;
  const result = await fetch(`${origin}/v1/client/${form}s/${id}`, { credentials: "include", cache: "no-store", signal });
  if (result.status === 404 || result.status === 410) return null;
  if (!result.ok) throw new Error("Could not check verification.");
  const { response, client }: { response: SignInJSON | SignUpJSON; client: ClientJSON } = await result.json();
  const sessionId = response.created_session_id;
  if (response.id !== id || response.status !== "complete" || !sessionId || sessionId !== client.last_active_session_id) {
    return null;
  }
  return client.sessions.find(({ id, status }) => id === sessionId && (status === "active" || status === "pending")) ?? null;
}
