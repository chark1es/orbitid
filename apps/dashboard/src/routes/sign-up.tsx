import { createFileRoute } from "@tanstack/react-router";
import { publicSearch } from "../lib/search";
import LoginPage from "../pages/login";

/** Where invitation links land when the instance itself is the application's home. */
export const Route = createFileRoute("/sign-up")({
  ssr: false,
  validateSearch: publicSearch,
  component: SignUpPage,
});

function SignUpPage() {
  // A provider login that started on this page's sign-in form returns to that form.
  const { form } = Route.useSearch();
  return <LoginPage initialForm={form === "sign-in" ? "sign-in" : "sign-up"} />;
}
