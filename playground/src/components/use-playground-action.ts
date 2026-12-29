import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import type { ActionResult } from "@/lib/action-state";

type Action<T> = (options: { data: T }) => Promise<ActionResult>;

export function usePlaygroundAction<T>(action: Action<T>, path: "/seed" | "/webhooks" | "/device") {
  const run = useServerFn(action);
  const queryClient = useQueryClient();
  const { data, mutate, isPending, error } = useMutation({
    gcTime: 0,
    mutationFn: (input: T) => run({ data: input }),
    // A failed batch may have created some users, and a denied poll changes the log.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [path] }),
  });
  const state: ActionResult = data ?? { ok: false, message: error?.message ?? "" };
  return [state, mutate, isPending] as const;
}
