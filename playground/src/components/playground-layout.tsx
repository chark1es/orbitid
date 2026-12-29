import { useSuspenseQuery } from "@tanstack/react-query";
import { shellQuery } from "@/lib/shell";
import { AppShell } from "./app-shell";
import { PlaygroundProvider } from "./playground-provider";

export function PlaygroundLayout({ children }: { children: React.ReactNode }) {
  const {
    data: { status, initialState },
  } = useSuspenseQuery(shellQuery);
  const publishableKey = status.publishableKeyValid ? status.publishableKey : null;
  const shell = (
    <AppShell status={status} hasProvider={Boolean(publishableKey)}>
      {children}
    </AppShell>
  );
  return publishableKey ? (
    <PlaygroundProvider publishableKey={publishableKey} initialState={initialState}>
      {shell}
    </PlaygroundProvider>
  ) : (
    shell
  );
}
