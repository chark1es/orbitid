import type { Session } from "../resources/session";

export function isLiveSession(session: Session | null): boolean {
  return session?.status === "active" || session?.status === "pending";
}

export function completedEnrollment(previous: Session | null, current: Session | null): boolean {
  return previous?.status === "pending" && current?.status === "active" && current.id === previous.id;
}

/**
 * True when `candidate` is still this tab's current session.
 *
 * Objects are rebuilt from every client envelope (`applyClient`), so identity is the wrong test: a refresh-client
 * broadcast or a fapi response would otherwise make a live refresh look stale. A change of status,
 * though, invalidates a pending mint even if the session id stays the same.
 */
export function isCurrentSession(current: Session | null, candidate: Session, allowPending: boolean): boolean {
  if (!current || current.id !== candidate.id || current.status !== candidate.status) return false;
  return current.status === "active" || (allowPending && current.status === "pending");
}
