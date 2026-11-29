import { useMemo } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { AccountSlot } from "./_login/account-slot";
import { HostedLayout, oauthReturnUrl } from "./_login/hosted-layout";

/**
 * `/sign-in`: where `/oauth/authorize` (and the device page) send someone who has to sign in when the instance is its
 * own home URL. After signing in, the browser goes back to `redirect_url`, which resumes the OAuth request.
 *
 * When the server marks the request `fresh=1` (`prompt=login`, `max_age`, `select_account`, another account's
 * `login_hint`), any session the browser still has must end before the form shows.
 */
export default function HostedSignInPage() {
  const { search } = useLocation();
  const { returnUrl, loginHint, fresh } = useMemo(() => {
    const query = new URLSearchParams(search);
    return {
      returnUrl: oauthReturnUrl(query.get("redirect_url")),
      loginHint: query.get("login_hint") ?? undefined,
      fresh: query.get("fresh") === "1",
    };
  }, [search]);

  // Not an OAuth request to resume: this instance's own sign-in is the console's.
  if (!returnUrl) return <Navigate to="/login" replace />;

  return (
    <HostedLayout title="Sign in">
      <AccountSlot>
        {({ default: AccountSignIn }, publishableKey) => (
          <AccountSignIn publishableKey={publishableKey} redirectUrl={returnUrl} identifier={loginHint} fresh={fresh} />
        )}
      </AccountSlot>
    </HostedLayout>
  );
}
