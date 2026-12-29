import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import * as device from "./device-actions.server";
import * as seed from "./seed-actions.server";
import * as webhooks from "./webhooks-actions.server";

export const createDeviceApplication = createServerFn({ method: "POST" })
  .validator(z.object({ name: z.string() }))
  .handler(({ data }) => device.createDeviceApplication(data));

export const startDeviceFlow = createServerFn({ method: "POST" })
  .validator(
    z.object({ clientId: z.string(), applicationId: z.string(), applicationName: z.string(), scopes: z.string() }),
  )
  .handler(({ data }) => device.startDeviceFlow(data));

export const pollDeviceFlow = createServerFn({ method: "POST" })
  .validator(z.undefined())
  .handler(() => device.pollDeviceFlow());

export const resetDeviceFlow = createServerFn({ method: "POST" })
  .validator(z.undefined())
  .handler(() => device.resetDeviceFlow());

export const createTestUsers = createServerFn({ method: "POST" })
  .validator(
    z.object({ count: z.string(), password: z.string(), organizationName: z.string(), withOrganization: z.boolean() }),
  )
  .handler(({ data }) => seed.createTestUsers(data));

export const deletePlaygroundUser = createServerFn({ method: "POST" })
  .validator(z.object({ userId: z.string() }))
  .handler(({ data }) => seed.deletePlaygroundUser(data));

export const deleteAllPlaygroundUsers = createServerFn({ method: "POST" })
  .validator(z.undefined())
  .handler(() => seed.deleteAllPlaygroundUsers());

export const registerReceiver = createServerFn({ method: "POST" })
  .validator(z.undefined())
  .handler(() => webhooks.registerReceiver());

export const sendTestEvent = createServerFn({ method: "POST" })
  .validator(z.undefined())
  .handler(() => webhooks.sendTestEvent());

export const saveWebhookSecret = createServerFn({ method: "POST" })
  .validator(z.object({ secret: z.string() }))
  .handler(({ data }) => webhooks.saveWebhookSecret(data));

export const clearReceivedEvents = createServerFn({ method: "POST" })
  .validator(z.undefined())
  .handler(() => webhooks.clearReceivedEvents());
