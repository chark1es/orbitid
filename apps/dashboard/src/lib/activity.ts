import type { AuditLogJSON, SessionJSON } from "@orbitid/shared";

/**
 * Mirrors the `ActivityRow` contract exported by `@orbitid/ui`. Kept here so the mapping can be
 * tested without rendering the board.
 */
export type ActivityMethod =
  | "password"
  | "email_code"
  | "email_link"
  | "sms"
  | "passkey"
  | "oauth"
  | "totp"
  | "backup_code"
  | "sso"
  | "ticket"
  | "unknown";

export interface ActivityRow {
  id: string;
  at: number | string | Date;
  method: ActivityMethod;
  who: string;
  whoSub?: string;
  where?: string;
  outcome: "success" | "failed" | "pending";
  detail?: string;
}

/** The overview omits the nested account, actor details and session lifecycle data. */
export type RecentSession = Pick<
  SessionJSON,
  "id" | "created_at" | "status" | "sign_in_method" | "second_factor_skipped_by_trusted_device" | "latest_activity"
> & {
  impersonated: boolean;
  public_user_data: Pick<NonNullable<SessionJSON["public_user_data"]>, "first_name" | "last_name" | "identifier" | "user_id">;
};

type ActivitySession = SessionJSON | RecentSession;

const STATUS_DETAIL: Record<string, string> = {
  active: "Active",
  pending: "First factor not finished",
  ended: "Ended",
  expired: "Expired",
  removed: "Removed",
  revoked: "Revoked",
  abandoned: "Abandoned",
  replaced: "Replaced",
};

function nameOf(session: ActivitySession): string {
  const data = session.public_user_data;
  if (!data) return "Unknown user";
  const name = [data.first_name, data.last_name].filter(Boolean).join(" ");
  return name || data.identifier || data.user_id;
}

function whereOf(session: ActivitySession): string | undefined {
  const activity = session.latest_activity;
  if (!activity) return undefined;
  const place = [activity.city, activity.country].filter(Boolean).join(", ");
  const client = [activity.browser_name, activity.device_type === "mobile" || activity.is_mobile ? "mobile" : ""]
    .filter(Boolean)
    .join(" ");
  const parts = [place, activity.ip_address].filter(Boolean);
  return [...parts, client].filter(Boolean).join(" · ") || undefined;
}

/** Maps a session to a board row. The line code is the method the session was created with. */
export function sessionActivityRow(session: ActivitySession): ActivityRow {
  const impersonated = "impersonated" in session ? session.impersonated : session.actor != null;
  const trustedSkip = session.second_factor_skipped_by_trusted_device === true;
  return {
    id: session.id,
    at: session.created_at,
    method: impersonated ? "ticket" : session.sign_in_method ?? "unknown",
    who: nameOf(session),
    whoSub: session.public_user_data?.identifier ?? session.public_user_data?.user_id,
    where: whereOf(session),
    outcome: session.status === "pending" ? "pending" : "success",
    detail: impersonated ? "Impersonation" : trustedSkip ? "Second factor skipped: trusted device" : STATUS_DETAIL[session.status],
  };
}

/** Maps an audit log entry to a board row: who did it, what it was, from where. */
export function auditActivityRow(log: AuditLogJSON): ActivityRow {
  const actor = !log.actor ? "System" : log.actor === "secret_key" ? "Secret key" : log.actor === "anonymous" ? "Anonymous" : log.actor;
  return {
    id: log.id,
    at: log.created_at,
    method: "unknown",
    who: actor,
    whoSub: log.target_id ?? log.target_type ?? undefined,
    where: log.ip ?? undefined,
    outcome: "success",
    detail: log.action,
  };
}

export function sessionActivityRows(sessions: ActivitySession[] | undefined): ActivityRow[] {
  return (sessions ?? []).map(sessionActivityRow);
}
