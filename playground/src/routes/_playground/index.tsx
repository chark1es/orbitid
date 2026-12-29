import { createFileRoute, Link } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { setupQuery } from "@/lib/pages";
import { shellQuery } from "@/lib/shell";
import { PageHeader } from "@/components/page-header";
import { ConnectionPanel } from "@/components/connection-panel";
import { FeatureMatrix } from "@/components/feature-matrix";
import { SetupRequired } from "@/components/setup-required";
import { StatusChip } from "@/components/status-chip";

export const Route = createFileRoute("/_playground/")({
  loader: async ({ context }) => {
    await context.queryClient.query(setupQuery);
  },
  component: SetupPage,
});

function SetupPage() {
  const { data: { status } } = useSuspenseQuery(shellQuery);
  const { data: { matrix, error, hasSnapshot } } = useSuspenseQuery(setupQuery);

  return (
    <div className="space-y-8">
      <PageHeader
        title="Setup"
        description={
          status.publishableKey
            ? "What this instance supports, read from its public environment. Start a flow from any row."
            : "Connect an OrbitID instance. This page then lists what it supports and links each flow."
        }
        actions={
          status.publishableKey ? (
            <Link
              to="/sign-in"
              className="inline-flex h-8 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground"
            >
              Open sign-in
            </Link>
          ) : undefined
        }
      />

      <ConnectionPanel status={status} />

      {!status.publishableKey ? (
        <SetupRequired
          title="No instance connected"
          description="The test site reads the instance from the publishable key. Without it, no page can load the environment or start a sign-in."
          missing="VITE_ORBITID_PUBLISHABLE_KEY is not set"
        />
      ) : !status.publishableKeyValid ? (
        <SetupRequired
          title="The publishable key is not readable"
          description="The key must start with pk_test or pk_live and carry the Frontend API URL in its second segment."
          missing="VITE_ORBITID_PUBLISHABLE_KEY is not a valid OrbitID key"
        />
      ) : error !== null ? (
        <SetupRequired
          title="The instance did not answer"
          description={error}
          missing={status.apiUrl}
        />
      ) : (
        <>
          <section aria-labelledby="matrix-title" className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="matrix-title" className="text-lg">
                Feature matrix
              </h2>
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <StatusChip kind="success" label="Live from /v1/client/environment" />
                {hasSnapshot ? <span>Session settings read with the secret key.</span> : null}
              </div>
            </div>
            {matrix ? <FeatureMatrix sections={matrix} /> : null}
          </section>
        </>
      )}
    </div>
  );
}
