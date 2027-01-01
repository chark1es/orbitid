import { verifiedAttemptSession } from "@orbitid/shared";
import { Button, Card, CardContent, Skeleton } from "@orbitid/ui";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { OrbitIDOptionsContext } from "../../../provider";
import { apiOrigin, invitationApi, isTransferable } from "./api";
import { selectedSession } from "./api/session";
import { callbackStatus, continuesAttempt, isEmailLinkFailure, isTransfer, linkAttemptError, param } from "./callback";
import { FormError } from "./form-error";
import { ComponentRoot } from "./component-root";
import { EnrollmentContext, enrollmentOwner, pendingTransition, readSlug, restartForm, validEnrollment } from "./use-step";
import type { AuthRouting } from "./types";
import { useAuthRuntime } from "./w6";

/**
 * Shimmer placeholder shown until the SDK has loaded the environment and client. It renders inside the component
 * root, so a forced scheme, the branding and `appearance.variables` apply from the first frame.
 */
export function AuthLoadingScreen({ label = "Loading…" }: { label?: string }) {
  return (
    <ComponentRoot
      component="auth-loading"
      className="flex w-full items-center justify-center px-4 py-6"
      aria-busy="true"
      aria-label={label}
    >
      <Card className="w-[25rem] max-w-full gap-0 rounded-xl py-0 shadow-card">
        <CardContent className="flex flex-col gap-4 px-8 py-8">
          <Skeleton className="mx-auto size-9 rounded-full" />
          <Skeleton className="mx-auto h-5 w-40" />
          <Skeleton className="h-4 w-56 self-center" />
          <Skeleton className="mt-2 h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </CardContent>
      </Card>
    </ComponentRoot>
  );
}

/**
 * Mounts a form once the SDK has loaded the client, because a form picks its first step when it mounts. `resume` says
 * whether that step comes from the attempt the client holds, see {@link continuesAttempt}.
 */
interface FormProps {
  form: "sign_up" | "sign_in";
  routing?: AuthRouting;
  path: string;
  keepParams: readonly string[];
  children: (resume: boolean, finished: boolean) => ReactNode;
}

export { EnrollmentContext };

export function AfterLoad(props: FormProps) {
  const { loaded, orbit } = useAuthRuntime();
  const [resume] = useState(() => continuesAttempt(loaded, orbit));
  return loaded ? <InitialCheck {...props} resume={resume} /> : <AuthLoadingScreen />;
}

// Check before any step mounts. After that the form owns the attempt, even when completion removes it from the client.
function InitialCheck({ form, routing = "path", path, keepParams, children, resume }: FormProps & { resume: boolean }) {
  const { orbit, client, session, t, navigate } = useAuthRuntime();
  const { allowedRedirectOrigins } = useContext(OrbitIDOptionsContext);
  const [initial] = useState(() => {
    const transition = pendingTransition(routing, path, keepParams);
    const saved = routing !== "virtual" && enrollmentOwner(path);
    if (saved) {
      return validEnrollment(orbit, saved)
        ? { sessionId: saved }
        : { error: t("unstable__errors.attempt_superseded") };
    }
    const status = callbackStatus();
    // Let the SDK route callbacks that may belong to sign-up before the destination checks ownership.
    const forward = status === "verified" || isEmailLinkFailure(status) || status === "missing_requirements" ||
      ((status === "transferable" || status === "complete") && param("__orbit_ticket"));
    if (form === "sign_in" && forward && !transition && readSlug(routing, path, window.location) === "sso-callback") {
      return { resume: false };
    }
    const id = param("__orbit_attempt");
    const transfer = isTransfer();
    const provider = transfer || status?.startsWith("needs_") ? "sign_in"
      : status === "missing_requirements" ? "sign_up" : null;
    const attempt = client?.[provider ?? form];
    if (provider && (!id || attempt?.status === "complete" || (transfer && !isTransferable(client?.sign_in ?? null)))) {
      return { error: t("unstable__errors.attempt_superseded") };
    }
    if (status === "verified" && (!attempt || attempt.status === "complete")) {
      if (id && (!transition?.attemptId || transition.attemptId === id) && (!attempt || attempt.id === id)) {
        return { check: id };
      }
      return { error: t("unstable__errors.link_superseded") };
    }
    const error = linkAttemptError(t, attempt, transition?.attemptId);
    if (error) return { error: status && !provider ? error : t("unstable__errors.attempt_superseded") };
    // A handoff must never mount the other form's unfinished attempt.
    if (provider && provider !== form) return { resume: false };
    if (status === "complete") {
      const expected = param("__orbit_session");
      const selected = client?.sessions.find((candidate) => candidate.id === client.last_active_session_id);
      if (expected !== null || session?.status === "pending" || selected?.status === "pending") {
        return expected && selectedSession(orbit, expected)
          ? { sessionId: expected }
          : { error: t("unstable__errors.attempt_superseded") };
      }
      return { finished: session?.status === "active" };
    }
    return { resume: transition?.step !== "start" && (resume || !!id || !!transition?.attemptId) };
  });
  const [sessionId, setSessionId] = useState(initial.sessionId);
  const [restarts, setRestarts] = useState(0);
  const [phase, setPhase] = useState(initial.check ? "checking" : initial.error ? "expired" : "ready");
  useEffect(() => {
    if (phase !== "checking" || !initial.check) return;
    const controller = new AbortController();
    const { signal } = controller;
    verifiedAttemptSession(apiOrigin(orbit), form, initial.check, signal).then(
      (created) => {
        if (signal.aborted) return;
        const current = form === "sign_in" ? orbit.client?.signIn : orbit.client?.signUp;
        const matches = created && created.id === orbit.session?.id && created.status === orbit.session.status &&
          (!current || (current.id === initial.check && current.status === "complete"));
        if (!matches) setPhase("expired");
        else if (created.status === "active") setPhase("finished");
        else {
          setSessionId(created.id);
          setPhase("ready");
        }
      },
      () => { if (!signal.aborted) setPhase("retry"); },
    );
    return () => controller.abort();
  }, [phase, initial, form, orbit]);

  if (phase === "checking") return <AuthLoadingScreen />;
  if (phase === "retry") {
    return <FormError message={t("common.internalError")} onRetry={() => setPhase("checking")} />;
  }
  const restart = () => {
    const target = restartForm(routing, path, keepParams, invitationApi(orbit), allowedRedirectOrigins);
    setSessionId(undefined);
    setPhase("ready");
    // Remount the flow even if the router keeps this page mounted.
    setRestarts((count) => count + 1);
    if (target) navigate(target, { replace: true });
  };
  if (phase === "expired" || phase === "superseded") {
    const message = phase === "superseded" ? t("unstable__errors.attempt_superseded") : initial.error ?? t("unstable__errors.link_superseded");
    return (
      <ComponentRoot component="auth-error">
        <FormError message={message} />
        <Button type="button" onClick={restart}>{t("common.startOver")}</Button>
      </ComponentRoot>
    );
  }
  return (
    <EnrollmentContext.Provider key={restarts} value={{ sessionId, expire: () => setPhase("superseded"), restart }}>
      {restarts > 0 ? children(false, false) : children(Boolean(initial.resume), initial.finished || phase === "finished")}
    </EnrollmentContext.Provider>
  );
}
