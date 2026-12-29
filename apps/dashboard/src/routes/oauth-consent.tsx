import { createFileRoute } from "@tanstack/react-router";
import { publicSearch } from "../lib/search";
import OAuthConsentPage from "../pages/oauth-consent";

export const Route = createFileRoute("/oauth-consent")({
  ssr: false,
  validateSearch: publicSearch,
  component: OAuthConsentPage,
});
