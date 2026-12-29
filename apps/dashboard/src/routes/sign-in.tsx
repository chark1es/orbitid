import { createFileRoute, redirect } from "@tanstack/react-router";
import { publicSearch, firstParam } from "../lib/search";
import { oauthReturnUrl } from "../pages/_login/hosted-layout";
import HostedSignInPage from "../pages/hosted-sign-in";

export const Route = createFileRoute("/sign-in")({
  ssr: false,
  validateSearch: publicSearch,
  beforeLoad: ({ search }) => {
    const returnUrl = oauthReturnUrl(firstParam(search.redirect_url) ?? null);
    if (!returnUrl) throw redirect({ to: "/login", replace: true });
    return { returnUrl };
  },
  component: SignIn,
});

function SignIn() {
  const { returnUrl } = Route.useRouteContext();
  const { fresh, login_hint } = Route.useSearch();
  return <HostedSignInPage returnUrl={returnUrl} loginHint={firstParam(login_hint)} fresh={firstParam(fresh) === "1"} />;
}
