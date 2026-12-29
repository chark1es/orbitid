import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { listDeviceApplications } from "./device-actions.server";
import { deviceFlowView, getDeviceFlow, orderApplicationsForDeviceFlow } from "./device-flow";
import { EMAIL_TRANSPORT_LABELS, resolveEmailTransport } from "./email";
import { currentOrigin, loadEnvironment, loadInstanceSnapshot, readSecretKey, resolveApiUrl } from "./env";
import { buildFeatureMatrix } from "./feature-matrix";
import { loadPlaygroundUsers } from "./seed";
import { getEndpoint, verificationSecret } from "./webhook-store";

const loadSetup = createServerFn().handler(async () => {
  const [environment, instance] = await Promise.all([loadEnvironment(), loadInstanceSnapshot()]);
  return {
    matrix: environment.ok ? buildFeatureMatrix(environment.environment, instance) : null,
    error: environment.ok ? null : environment.error,
    hasSnapshot: Boolean(instance),
  };
});

const loadGuest = createServerFn().handler(async () => {
  const instance = await loadInstanceSnapshot();
  return instance?.email ? EMAIL_TRANSPORT_LABELS[resolveEmailTransport(instance.email).provider] : null;
});

const loadSeed = createServerFn().handler(async () => (readSecretKey() ? loadPlaygroundUsers() : null));

const loadDevice = createServerFn().handler(async () => {
  const listed = await listDeviceApplications();
  return {
    secretKeyPresent: Boolean(readSecretKey()),
    applications: orderApplicationsForDeviceFlow(listed.applications),
    loadError: listed.ok ? undefined : listed.error,
    flow: deviceFlowView(getDeviceFlow()),
    instanceUrl: resolveApiUrl(),
    checkedAt: Date.now(),
  };
});

const loadWebhooks = createServerFn().handler(async () => {
  const endpoint = getEndpoint();
  return {
    receiverUrl: `${await currentOrigin()}/api/webhooks`,
    endpoint: endpoint ? { id: endpoint.id, url: endpoint.url } : null,
    source: verificationSecret().source,
    hasSecretKey: Boolean(readSecretKey()),
  };
});

export const setupQuery = queryOptions({ queryKey: ["/"], queryFn: () => loadSetup() });
export const guestQuery = queryOptions({ queryKey: ["/guest"], queryFn: () => loadGuest() });
export const seedQuery = queryOptions({ queryKey: ["/seed"], queryFn: () => loadSeed() });
export const deviceQuery = queryOptions({ queryKey: ["/device"], queryFn: () => loadDevice() });
export const webhooksQuery = queryOptions({ queryKey: ["/webhooks"], queryFn: () => loadWebhooks() });
