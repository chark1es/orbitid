import { AuthUIError } from "../_shared/api";
import type { OrbitUser, PhoneNumberResource } from "../_shared/w6";

// Match orbitid_identity::users::normalize_phone, including its default US country code.
function normalizedNumber(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  const number = !value.trim().startsWith("+") && digits.length === 10 ? `+1${digits}` : `+${digits}`;
  return /^\+[1-9]\d{6,14}$/.test(number) ? number : null;
}

export async function getOrCreatePhone(user: OrbitUser | null, value: string): Promise<PhoneNumberResource> {
  if (!user) throw new AuthUIError("client_state_invalid");
  const number = normalizedNumber(value);
  const existing = number && user.phone_numbers.find((phone) => normalizedNumber(phone.phone_number) === number);
  if (existing) return existing;
  if (!user.createPhoneNumber) throw new AuthUIError("not_supported");
  return user.createPhoneNumber({ phoneNumber: value });
}

/** Plaintext codes from `POST /me/totp/attempt_verification` (shape varies by SDK build). */
export function readBackupCodes(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const list =
    "backupCodes" in value ? value.backupCodes : "backup_codes" in value ? value.backup_codes : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item: unknown) => {
    if (typeof item === "string") return [item];
    if (item && typeof item === "object" && "code" in item && typeof item.code === "string") {
      return [item.code];
    }
    return [];
  });
}
