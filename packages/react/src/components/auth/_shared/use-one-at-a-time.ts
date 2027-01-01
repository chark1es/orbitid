import { useCallback, useRef } from "react";

/**
 * Runs `check` unless it is still running, and then answers with that run. A timer, the window's focus and a button may
 * all ask whether an emailed link was opened; the answer must be acted on once.
 */
export function useOneAtATime(check: () => Promise<void>): () => Promise<void> {
  const running = useRef<Promise<void> | null>(null);
  return useCallback(() => {
    running.current ??= check().finally(() => {
      running.current = null;
    });
    return running.current;
  }, [check]);
}
