import { z } from "zod";

export const DriveConnectionStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("not-configured") }).strict(),
  z.object({ state: z.literal("disconnected") }).strict(),
  z.object({ state: z.literal("connected"), account: z.string().optional() }).strict(),
]);

export type DriveConnectionStatus = z.infer<typeof DriveConnectionStatusSchema>;
