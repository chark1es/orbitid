import { createFileRoute } from "@tanstack/react-router";
import { publicSearch } from "../lib/search";
import LoginPage from "../pages/login";

export const Route = createFileRoute("/login")({
  ssr: false,
  validateSearch: publicSearch,
  component: LoginRoute,
});

function LoginRoute() {
  const { form } = Route.useSearch();
  return <LoginPage initialForm={form === "sign-up" ? "sign-up" : "sign-in"} />;
}
