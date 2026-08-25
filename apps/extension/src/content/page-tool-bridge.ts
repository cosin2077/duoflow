import { type PageProvidedTool, PageProvidedToolSchema } from "@web-assist/contracts";
import { z } from "zod";

import { PAGE_TOOL_CHANNEL } from "./page-tool-api";

const PageToolExecutionResultSchema = z.object({ observation: z.string() }).strict();

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class PageToolBridgeClient {
  private readonly pending = new Map<string, PendingRequest>();

  constructor(
    private readonly target: Window = window,
    private readonly timeoutMs = 5_000,
  ) {
    this.target.addEventListener("message", this.onMessage);
  }

  async list(): Promise<PageProvidedTool[]> {
    return PageProvidedToolSchema.array()
      .max(64)
      .parse(await this.call("list", {}));
  }

  async execute(
    name: string,
    arguments_: Record<string, unknown>,
  ): Promise<{ observation: string }> {
    return PageToolExecutionResultSchema.parse(
      await this.call("execute", { name, arguments: arguments_ }),
    );
  }

  dispose(): void {
    this.target.removeEventListener("message", this.onMessage);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("页面工具桥接已关闭"));
    }
    this.pending.clear();
  }

  private call(method: "list" | "execute", params: Record<string, unknown>): Promise<unknown> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("页面工具桥接响应超时"));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.target.postMessage(
        { channel: PAGE_TOOL_CHANNEL, direction: "request", id, method, params },
        "*",
      );
    });
  }

  private readonly onMessage = (event: MessageEvent<unknown>): void => {
    if (
      (event.source !== null && event.source !== this.target) ||
      typeof event.data !== "object" ||
      event.data === null
    ) {
      return;
    }
    const message = event.data as Record<string, unknown>;
    if (
      message.channel !== PAGE_TOOL_CHANNEL ||
      message.direction !== "response" ||
      typeof message.id !== "string" ||
      typeof message.ok !== "boolean"
    ) {
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.ok) pending.resolve(message.value);
    else
      pending.reject(new Error(typeof message.error === "string" ? message.error : "页面工具失败"));
  };
}
