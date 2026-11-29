import { AccountSlot } from "./_login/account-slot";
import { HostedLayout } from "./_login/hosted-layout";

/**
 * `/oauth-consent`: where `/oauth/authorize` sends a signed-in account when an OAuth app with a consent screen asks
 * for its approval and the instance is its own home URL. The SDK form reads the request from the query.
 */
export default function OAuthConsentPage() {
  return (
    <HostedLayout title="Authorize access">
      <AccountSlot>
        {({ AccountConsent }, publishableKey) => <AccountConsent publishableKey={publishableKey} />}
      </AccountSlot>
    </HostedLayout>
  );
}
