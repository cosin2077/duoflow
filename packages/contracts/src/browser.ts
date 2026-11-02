import { z } from "zod";

export const BrowserTargetClassSchema = z.enum(["injectable", "protected", "extension", "file"]);

export const BrowserTabSummarySchema = z
  .object({
    id: z.number().int().nonnegative(),
    windowId: z.number().int().nonnegative(),
    index: z.number().int().nonnegative(),
    active: z.boolean(),
    pinned: z.boolean(),
    muted: z.boolean(),
    discarded: z.boolean(),
    groupId: z.number().int(),
    url: z.string().max(2_048),
    title: z.string().max(512),
    favIconUrl: z.string().max(2_048).optional(),
    targetClass: BrowserTargetClassSchema,
  })
  .strict();

export const BrowserTabUpdateSchema = z
  .object({
    pinned: z.boolean().optional(),
    muted: z.boolean().optional(),
  })
  .strict();

/** Chrome's own tab-group palette; anything else is rejected by chrome.tabGroups.update. */
export const BrowserTabGroupColorSchema = z.enum([
  "grey",
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
]);

export const BrowserTabGroupPropertiesSchema = z
  .object({
    title: z.string().max(128).optional(),
    color: BrowserTabGroupColorSchema.optional(),
  })
  .strict();

export type BrowserTargetClass = z.infer<typeof BrowserTargetClassSchema>;
export type BrowserTabSummary = z.infer<typeof BrowserTabSummarySchema>;
export type BrowserTabUpdate = z.infer<typeof BrowserTabUpdateSchema>;
export type BrowserTabGroupColor = z.infer<typeof BrowserTabGroupColorSchema>;
export type BrowserTabGroupProperties = z.infer<typeof BrowserTabGroupPropertiesSchema>;
