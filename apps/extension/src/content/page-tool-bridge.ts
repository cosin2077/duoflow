import { type PageProvidedTool, PageProvidedToolSchema } from "@web-assist/contracts";
import { z } from "zod";

import { PAGE_TOOL_CHANNEL } from "./page-tool-api";

const PageToolExecutionResultSchema = z.object({ observation: z.string() }).strict();
const PageToolListEnvelopeSchema = z
  .object({
    tools: PageProvidedToolSchema.array().max(64),
    toolDigests: z
      .object({
        name: z.string().min(1),
        digest: z.string().regex(/^[a-f0-9]{64}$/u),
      })
      .array()
      .max(64),
  })
  .strict();

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export class PageToolBridgeClient {
  private readonly pending = new Map<string, PendingRequest>();
  private readonly authorizedDigests = new Map<string, string>();
  readonly channel = `${PAGE_TOOL_CHANNEL}:${crypto.randomUUID()}`;

  constructor(
    private readonly target: Window = window,
    private readonly timeoutMs = 5_000,
    private readonly isDigestAuthorized: (name: string, digest: string) => boolean = () => true,
  ) {
    this.target.addEventListener("message", this.onMessage);
  }

  async list(): Promise<PageProvidedTool[]> {
    const list = PageToolListEnvelopeSchema.parse(await this.call("list", {}));
    const digests = new Map(list.toolDigests.map(({ name, digest }) => [name, digest]));
    this.authorizedDigests.clear();
    return list.tools.filter((tool) => {
      const digest = digests.get(tool.name);
      if (!digest || !this.isDigestAuthorized(tool.name, digest)) return false;
      this.authorizedDigests.set(tool.name, digest);
      return true;
    });
  }

  async execute(
    name: string,
    arguments_: Record<string, unknown>,
    signal?: AbortSignal,
    executionId: string = crypto.randomUUID(),
  ): Promise<{ observation: string }> {
    const authorizationDigest = this.authorizedDigests.get(name);
    if (!authorizationDigest || !this.isDigestAuthorized(name, authorizationDigest)) {
      return Promise.reject(new Error(`页面工具尚未通过本扩展的注册授权：${name}`));
    }
    return PageToolExecutionResultSchema.parse(
      await this.call(
        "execute",
        { name, arguments: arguments_, authorizationDigest },
        signal,
        executionId,
      ),
    );
  }

  revoke(): void {
    this.authorizedDigests.clear();
  }

  cancel(
    executionId: string,
    reason: Error = new DOMException("Page tool cancelled", "AbortError"),
  ): void {
    const pending = this.pending.get(executionId);
    if (pending !== undefined) {
      this.pending.delete(executionId);
      this.clearPending(pending);
      pending.reject(reason);
    }
    this.target.postMessage(
      {
        channel: this.channel,
        direction: "request",
        id: crypto.randomUUID(),
        method: "cancel",
        params: { executionId },
      },
      "*",
    );
  }

  dispose(): void {
    this.target.removeEventListener("message", this.onMessage);
    for (const pending of this.pending.values()) {
      this.clearPending(pending);
      pending.reject(new Error("页面工具桥接已关闭"));
    }
    this.pending.clear();
    this.authorizedDigests.clear();
  }

  private call(
    method: "list" | "execute",
    params: Record<string, unknown>,
    signal?: AbortSignal,
    id: string = crypto.randomUUID(),
  ): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
      let pending: PendingRequest;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // Detach the abort listener too: otherwise every timeout leaves one
        // listener on a run-lifetime signal until the run itself is aborted.
        this.clearPending(pending);
        reject(new Error("页面工具桥接响应超时"));
      }, this.timeoutMs);
      pending = { resolve, reject, timer, ...(signal ? { signal } : {}) };
      if (signal !== undefined) {
        pending.onAbort = () =>
          this.cancel(
            id,
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException("Page tool cancelled", "AbortError"),
          );
        signal.addEventListener("abort", pending.onAbort, { once: true });
      }
      this.pending.set(id, pending);
      this.target.postMessage(
        { channel: this.channel, direction: "request", id, method, params },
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
      message.channel !== this.channel ||
      message.direction !== "response" ||
      typeof message.id !== "string" ||
      typeof message.ok !== "boolean"
    ) {
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    this.clearPending(pending);
    if (message.ok) pending.resolve(message.value);
    else
      pending.reject(new Error(typeof message.error === "string" ? message.error : "页面工具失败"));
  };

  private clearPending(pending: PendingRequest): void {
    clearTimeout(pending.timer);
    if (pending.signal !== undefined && pending.onAbort !== undefined) {
      pending.signal.removeEventListener("abort", pending.onAbort);
    }
  }
}
