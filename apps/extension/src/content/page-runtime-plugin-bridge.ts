import { RuntimePluginRegistrationSchema } from "@web-assist/contracts";
import { z } from "zod";

import { PAGE_TOOL_CHANNEL } from "./page-tool-api";

const RequestSchema = z
  .object({
    channel: z.literal(PAGE_TOOL_CHANNEL),
    direction: z.literal("request"),
    id: z.string().min(1),
    method: z.enum(["page.runtime.plugin.register", "page.runtime.plugin.unregister"]),
    params: z.record(z.string(), z.unknown()),
  })
  .strict();

export function installPageRuntimePluginBridge(
  documentId: string,
  send: (method: string, params: unknown) => Promise<unknown>,
  target: Window = window,
): { dispose(): void } {
  const onMessage = (event: MessageEvent<unknown>) => {
    if (event.source !== null && event.source !== target) return;
    const parsed = RequestSchema.safeParse(event.data);
    if (!parsed.success) return;
    if (parsed.data.method === "page.runtime.plugin.register") {
      const plugin = RuntimePluginRegistrationSchema.safeParse(parsed.data.params.plugin);
      if (!plugin.success) {
        target.postMessage(
          {
            channel: PAGE_TOOL_CHANNEL,
            direction: "response",
            id: parsed.data.id,
            ok: false,
            error: "页面插件数据或文档身份无效",
          },
          "*",
        );
        return;
      }
      void send(parsed.data.method, { documentId, plugin: plugin.data })
        .then((value) =>
          target.postMessage(
            {
              channel: PAGE_TOOL_CHANNEL,
              direction: "response",
              id: parsed.data.id,
              ok: true,
              value,
            },
            "*",
          ),
        )
        .catch((error: unknown) =>
          target.postMessage(
            {
              channel: PAGE_TOOL_CHANNEL,
              direction: "response",
              id: parsed.data.id,
              ok: false,
              error: error instanceof Error ? error.message : "页面插件注册失败",
            },
            "*",
          ),
        );
      return;
    }
    if (typeof parsed.data.params.id !== "string") {
      target.postMessage(
        {
          channel: PAGE_TOOL_CHANNEL,
          direction: "response",
          id: parsed.data.id,
          ok: false,
          error: "页面插件文档身份无效",
        },
        "*",
      );
      return;
    }
    void send(parsed.data.method, { documentId, id: parsed.data.params.id })
      .then((value) =>
        target.postMessage(
          {
            channel: PAGE_TOOL_CHANNEL,
            direction: "response",
            id: parsed.data.id,
            ok: true,
            value,
          },
          "*",
        ),
      )
      .catch((error: unknown) =>
        target.postMessage(
          {
            channel: PAGE_TOOL_CHANNEL,
            direction: "response",
            id: parsed.data.id,
            ok: false,
            error: error instanceof Error ? error.message : "页面插件注销失败",
          },
          "*",
        ),
      );
  };
  target.addEventListener("message", onMessage);
  return { dispose: () => target.removeEventListener("message", onMessage) };
}
