import { useCallback, useEffect, useRef, useState } from "react";
import { invokeMethod, reloadOrbit, toAuthError } from "./api";
import { linkAttemptError } from "./callback";
import { isRecord } from "./guards";
import type { SignInResource, SignUpResource } from "./types";
import { useOneAtATime } from "./use-one-at-a-time";
import type { AuthRuntime, OrbitInstance } from "./w6";

/** A completed attempt leaves the client. Only its own resource can say which session it created. */
export function useLinkPoll<T extends SignInResource | SignUpResource>(
  { orbit, t }: AuthRuntime,
  attempt: T | null,
  pick: (orbit: OrbitInstance, raw: unknown) => T | null,
  setError: (message: string) => void,
  advance: (next: T) => Promise<void>,
  retryActivation?: () => Promise<void>,
) {
  const [stopped, setStopped] = useState<string>();
  const id = attempt?.id;
  const waiting = id && id !== stopped;
  const stopPolling = useCallback(() => setStopped(id), [id]);
  const owner = useRef(id);
  useEffect(() => {
    owner.current = waiting ? id : undefined;
    return () => { owner.current = undefined; };
  }, [id, waiting]);

  const poll = useOneAtATime(async () => {
    if (!waiting || !attempt) return;
    if (retryActivation) return retryActivation();
    await reloadOrbit(orbit);
    if (owner.current !== id) return;
    let next = pick(orbit, null);
    if (!next) {
      // The normalized view binds reload to the original SDK object, even after refreshClient replaced it.
      let raw: unknown;
      try {
        raw = await invokeMethod(attempt, ["reload"]);
      } catch (error) {
        // A failed request says nothing about the attempt. Retry unless the server says it is gone.
        const status = isRecord(error) ? error.status : undefined;
        if (status !== 404 && status !== 410 && toAuthError(error).code !== "resource_not_found") return;
      }
      if (owner.current !== id) return;
      // reload mutates the SDK object in place. Read a fresh snapshot even if the client emitted no change.
      if (isRecord(raw) && raw.id === id && raw.status === "complete") next = pick(orbit, { ...raw });
    }
    if (
      !next || next.id !== id || linkAttemptError(t, next, id) ||
      (next.status === "complete" && !next.created_session_id)
    ) {
      stopPolling();
      setError(t("unstable__errors.link_superseded"));
      return;
    }
    await advance(next);
  });

  useEffect(() => {
    if (!waiting) return;
    const check = () => void poll();
    const interval = window.setInterval(check, 4000);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", check);
    };
  }, [waiting, poll]);

  return { pollCompletion: poll, stopPolling };
}
