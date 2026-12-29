import { createFileRoute } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { seedQuery } from "@/lib/pages";
import { PageHeader } from "@/components/page-header";
import { SetupRequired } from "@/components/setup-required";
import { SeedManager } from "@/components/seed-manager";

export const Route = createFileRoute("/_playground/seed")({
  loader: async ({ context }) => {
    await context.queryClient.query(seedQuery);
  },
  component: SeedPage,
});

function SeedPage() {
  const { data: result } = useSuspenseQuery(seedQuery);
  if (!result) {
    return (
      <div className="space-y-8">
        <PageHeader
          title="Seed data"
          description="Create users and organizations through the Backend API."
        />
        <SetupRequired
          title="Seed data needs the secret key"
          description="Creating users and organizations calls the Backend API with the instance secret key. The publishable key is not enough."
          missing="ORBITID_SECRET_KEY is not set"
        />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Seed data"
        description="Create users and organizations through the Backend API, then remove exactly what this tool made."
      />
      <SeedManager
        users={result.users}
        loadError={result.ok ? undefined : result.error}
        scanned={result.ok ? result.scanned : undefined}
      />
    </div>
  );
}
