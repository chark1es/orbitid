import { createFileRoute } from "@tanstack/react-router";
import { PageOutlet } from "@/components/page-outlet";
import { PlaygroundLayout } from "@/components/playground-layout";

export const Route = createFileRoute("/_playground")({
  component: () => (
    <PlaygroundLayout>
      <PageOutlet />
    </PlaygroundLayout>
  ),
});
