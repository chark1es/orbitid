import { createFileRoute } from "@tanstack/react-router";

// The parent widget owns the step and stays mounted across path changes.
export const Route = createFileRoute("/_playground/sign-in/$")({});
