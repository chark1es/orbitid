import { getAuthBases } from "../../lib/api";
import { oauthCallbackUrl } from "../_config/settings";
import { EndpointRow } from "../_config/ui";

export function CallbackUrls({ provider }: { provider: string }) {
  return (
    <div className="border-y border-border">
      {getAuthBases().map(({ url, label }) => (
        <EndpointRow key={url} label="Callback URL" description={label} url={oauthCallbackUrl(url, provider)} />
      ))}
    </div>
  );
}
