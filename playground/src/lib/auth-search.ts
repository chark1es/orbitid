import { z } from "zod";

const param = z.union([z.string(), z.array(z.string())]).optional();

// The prebuilt widgets read these directly from the URL, including OAuth returns.
export const authSearch = z.object({
  redirect_url: param,
  __orbit_ticket: param,
  __orbit_status: param,
  transfer: param,
  identifier: param,
  error: param,
  error_description: param,
});
