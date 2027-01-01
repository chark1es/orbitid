import { useContext, useEffect, useRef, useState } from "react";
import { Button } from "@orbitid/ui";
import { errorMessage, finishAuth, invokeMethod, toAuthError } from "./api";
import { selectedSession } from "./api/session";
import { AuthCard } from "./auth-card";
import { forgetCallback } from "./callback";
import { FormError } from "./form-error";
import { isRecord } from "./guards";
import { EnrollmentContext } from "./loading";
import type { SignInResource, SignUpResource } from "./types";
import type { StepRouting } from "./use-step";
import { useOneAtATime } from "./use-one-at-a-time";
import { useAuthRuntime, type AuthRuntime } from "./w6";

function sessionRejected(error: unknown): boolean {
  const status = isRecord(error) ? error.status : undefined;
  if (typeof status === "number") {
    if (status >= 500 || status === 408 || status === 429) return false;
    if ([401, 403, 404, 410].includes(status)) return true;
  }
  return [
    "authentication_invalid", "authorization_invalid", "client_state_invalid", "resource_not_found",
    "session_not_found", "session_invalid", "session_expired", "session_revoked", "session_ended",
  ].includes(toAuthError(error).code);
}

/** Completion consumes the attempt. Keep its exact session and destination until activation succeeds. */
export function useActivation<T extends SignInResource | SignUpResource>(
  runtime: AuthRuntime,
  flow: {
    redirectTarget?: string;
    setBusy: (busy: boolean) => void;
    setError: (error: string | null) => void;
    setStep: StepRouting<"setup-mfa" | "success">["setStep"];
    onComplete: (next: T, pendingSessionId: string | null) => void;
  },
) {
  const { orbit, t } = runtime;
  const enrollment = useContext(EnrollmentContext);
  const [retry, setRetry] = useState<{ run: () => Promise<void>; manualOnly?: boolean }>();
  const current = useRef<string | undefined>(undefined);
  useEffect(() => () => { current.current = undefined; }, [orbit]);

  const reset = () => {
    current.current = undefined;
    setRetry(undefined);
  };

  const activate = async (next: T) => {
    const id = next.created_session_id;
    if (!id) {
      flow.setError(t("common.internalError"));
      return;
    }
    if (current.current) return;
    current.current = id;
    const clientId = orbit.client?.id;
    const findSession = () => orbit.client?.sessions.find((session) => session.id === id);
    let known = !!findSession();
    const expire = () => {
      reset();
      enrollment?.expire();
    };
    const reconcile = async (rejection: unknown) => {
      if (current.current !== id) return;
      flow.setBusy(true);
      try {
        await invokeMethod([orbit, orbit.client], ["refreshClient", "reload"]);
      } catch (error) {
        if (current.current !== id) return;
        if (sessionRejected(error) || toAuthError(error).code === "not_supported") return expire();
        // Retry the client check first. The cached session cannot justify another touch.
        setRetry({ run: () => reconcile(rejection) });
        flow.setError(errorMessage(t, error));
        return;
      } finally {
        flow.setBusy(false);
      }
      if (current.current !== id) return;
      const session = findSession();
      if (orbit.client?.id !== clientId || (session?.status !== "active" && session?.status !== "pending") ||
        (orbit.client?.lastActiveSessionId && orbit.client.lastActiveSessionId !== id)) return expire();
      // A local lookup can miss a session created in another tab. Only retry automatically once it appears.
      const newlyFound = !known && toAuthError(rejection).code === "session_not_found";
      known = true;
      if (newlyFound) return attempt();
      // A live client contradicts the rejection. Let the user retry without polling a denied endpoint.
      setRetry({ run: attempt, manualOnly: true });
      flow.setError(errorMessage(t, rejection));
    };
    const attempt = async (): Promise<void> => {
      if (current.current !== id) return;
      // Some SDKs only supply an id. If we did see the session, never retry a removed or retired one.
      const session = findSession();
      if (orbit.client?.id !== clientId || (known && !session) ||
        (session && session.status !== "active" && session.status !== "pending")) return expire();
      flow.setBusy(true);
      let status;
      try {
        status = await finishAuth(runtime, id);
      } catch (caught) {
        if (current.current !== id) return;
        if (sessionRejected(caught)) return await reconcile(caught);
        setRetry({ run: attempt });
        flow.setError(errorMessage(t, caught));
        return;
      } finally {
        flow.setBusy(false);
      }
      if (current.current !== id) return;
      reset();
      if (status === "superseded" || (session && !selectedSession(orbit, id, true))) return enrollment?.expire();
      flow.onComplete(next, status === "pending" ? id : null);
      forgetCallback();
      flow.setError(null);
      if (status === "pending") flow.setStep("setup-mfa", id);
      else if (flow.redirectTarget) runtime.navigate(flow.redirectTarget, { replace: true });
      else flow.setStep("success", undefined, { replace: true });
    };
    await attempt();
  };

  const retryOnce = useOneAtATime(async () => retry?.run());
  return { activate, reset, retryActivation: retry && retryOnce, manualOnly: retry?.manualOnly };
}

export function ActivationRetry({ error, busy, retry }: {
  error: string | null;
  busy: boolean;
  retry: () => Promise<void>;
}) {
  const { t } = useAuthRuntime();
  const enrollment = useContext(EnrollmentContext);
  return (
    <AuthCard title={t("common.continue")}>
      <FormError message={error} />
      <Button type="button" disabled={busy} onClick={() => void retry()}>{t("common.tryAgain")}</Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={enrollment?.restart}>{t("common.startOver")}</Button>
    </AuthCard>
  );
}
