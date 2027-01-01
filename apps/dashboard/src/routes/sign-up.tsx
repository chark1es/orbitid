import { createFileRoute } from "@tanstack/react-router";
import { publicSearch } from "../lib/search";
import LoginPage from "../pages/login";

/** Where invitation links land when the instance itself is the application's home. */
export const Route = createFileRoute("/sign-up")({
  ssr: false,
  validateSearch: publicSearch,
  component: () => <LoginPage initialForm="sign-up" />,
});
