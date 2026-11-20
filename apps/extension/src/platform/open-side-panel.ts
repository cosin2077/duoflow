import { z } from "zod";
import { type SidePanelIntent, SidePanelIntentSchema } from "./side-panel-intent";

export const OPEN_SIDE_PANEL_MESSAGE = "web-assist.sidepanel.open" as const;

export const OpenSidePanelRequestSchema = z
  .object({
    type: z.literal(OPEN_SIDE_PANEL_MESSAGE),
    intent: SidePanelIntentSchema.optional(),
  })
  .strict();

export type OpenSidePanelRequest = z.infer<typeof OpenSidePanelRequestSchema>;

export interface OpenSidePanelResult {
  ok: boolean;
  error?: string;
}

/**
 * Ask the background worker to open the native Side Panel synchronously on the caller's tab.
 * Must be invoked directly from a user click/keypress handler to preserve transient activation.
 */
export async function requestOpenSidePanel(intent?: SidePanelIntent): Promise<OpenSidePanelResult> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    return { ok: false, error: "当前环境不支持打开侧边栏" };
  }
  try {
    const response: unknown = await chrome.runtime.sendMessage({
      type: OPEN_SIDE_PANEL_MESSAGE,
      ...(intent === undefined ? {} : { intent }),
    });
    if (
      response &&
      typeof response === "object" &&
      "ok" in response &&
      typeof response.ok === "boolean"
    ) {
      const error =
        "error" in response && typeof response.error === "string" ? response.error : undefined;
      return error === undefined ? { ok: response.ok } : { ok: response.ok, error };
    }
    return { ok: false, error: "无法确认侧边栏是否已打开" };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "无法自动打开侧边栏",
    };
  }
}
