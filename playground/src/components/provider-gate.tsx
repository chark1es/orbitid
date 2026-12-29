import { SetupRequired } from "./setup-required";
import { useSuspenseQuery } from "@tanstack/react-query";
import { shellQuery } from "@/lib/shell";

/** Guard for pages that need the browser SDK. Rendering hooks without a key throws. */
export function ProviderGate({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  const { data: { status } } = useSuspenseQuery(shellQuery);
  if (!status.publishableKey) {
    return <SetupRequired title={title} description={description} missing="VITE_ORBITID_PUBLISHABLE_KEY is not set" />;
  }
  if (!status.publishableKeyValid) {
    return (
      <SetupRequired
        title={title}
        description={description}
        missing="VITE_ORBITID_PUBLISHABLE_KEY is not a valid pk_test or pk_live key"
      />
    );
  }
  return <>{children}</>;
}
