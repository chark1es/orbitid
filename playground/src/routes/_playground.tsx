import { createFileRoute, Outlet } from "@tanstack/react-router";
import Loading from "@/components/loading";
import { PlaygroundLayout } from "@/components/playground-layout";

// Hydrate the provider and its consumers together. If a nested boundary
// hydrates later the browser SDK may already have replaced the SSR snapshot.
export const Route = createFileRoute("/_playground")({
  pendingComponent: Loading,
  component: () => (
    <PlaygroundLayout>
      <Outlet />
    </PlaygroundLayout>
  ),
});
