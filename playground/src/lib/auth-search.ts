import { z } from "zod";

// The prebuilt widgets read these directly from the URL, including OAuth returns.
export const authSearch = z.object({
  redirect_url: z.string().optional(),
  __orbit_ticket: z.string().optional(),
  __orbit_status: z.string().optional(),
  transfer: z.string().optional(),
  identifier: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});
