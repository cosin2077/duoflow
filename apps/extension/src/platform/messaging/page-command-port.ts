import {
  createId,
  domainError,
  type PageTarget,
  RequestIdSchema,
  RpcResponseSchema,
} from "@web-assist/contracts";
import { z } from "zod";
import { type PageCommand, PageCommandSchema } from "../../features/page-control/types";
import { RpcClientError } from "./client";
import { onPortDisconnect } from "./port-disconnect";
import type { ClientRuntimePort } from "./streams";

export const PAGE_COMMAND_PORT = "web-assist.page-command";
const RequestSchema = z
  .object({
    version: z.literal(1),
    id: RequestIdSchema,
    method: z.literal("page.execute"),
    params: z.object({ documentId: z.string().min(1), command: PageCommandSchema }).strict(),
  })
  .strict();

/** One request per port: closing it cancels the operation, with no cross-channel cancel race. */
export function registerPageCommandPort(
  port: ClientRuntimePort,
  documentId: string,
  execute: (command: PageCommand, signal: AbortSignal) => Promise<unknown>,
): () => void {
  const controller = new AbortController();
  let used = false;
  let requestId: string | undefined;
  let delivered = false;
  let acknowledged = false;
  let connected = true;
  const dispose = () => {
    if (!connected) return;
    connected = false;
    if (!acknowledged) controller.abort(new DOMException("页面命令连接已关闭", "AbortError"));
    port.onMessage.removeListener(receive);
    port.onDisconnect.removeListener(disconnect);
  };
  const receive = (message: unknown) => {
    if (
      delivered &&
      typeof message === "object" &&
      message !== null &&
      "ack" in message &&
      message.ack === requestId
    ) {
      acknowledged = true;
      return;
    }
    if (used || !connected) return;
    used = true;
    const request = RequestSchema.safeParse(message);
    if (!request.success || request.data.params.documentId !== documentId) {
      port.disconnect();
      dispose();
      return;
    }
    // This channel is limited to cancellable verification and its sandbox screenshot scrolls.
    if (
      request.data.params.command.type !== "verifyCode" &&
      request.data.params.command.type !== "scrollVerification"
    ) {
      port.disconnect();
      dispose();
      return;
    }
    requestId = request.data.id;
    void execute(request.data.params.command, controller.signal)
      .then(
        (value) => {
          delivered = true;
          if (connected) port.postMessage({ version: 1, id: request.data.id, ok: true, value });
        },
        () => {
          if (connected)
            port.postMessage({
              version: 1,
              id: request.data.id,
              ok: false,
              error: domainError("INTERNAL", "页面校验失败"),
            });
        },
      )
      .catch(() => {
        dispose();
      });
  };
  const disconnect = onPortDisconnect(port, dispose);
  port.onMessage.addListener(receive);
  return () => {
    dispose();
    port.disconnect();
  };
}

export function sendPageVerification(
  connect: () => ClientRuntimePort,
  target: PageTarget,
  command: PageCommand,
  signal?: AbortSignal,
): Promise<unknown> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const port = connect();
    const id = RequestIdSchema.parse(createId("request"));
    let settled = false;
    const settle = (error: unknown, value?: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      port.onMessage.removeListener(receive);
      port.onDisconnect.removeListener(disconnect);
      clearTimeout(timer);
      port.disconnect();
      if (error !== undefined) reject(error);
      else resolve(value);
    };
    const abort = () => settle(signal?.reason ?? new DOMException("页面校验已取消", "AbortError"));
    const receive = (value: unknown) => {
      const response = RpcResponseSchema.safeParse(value);
      if (!response.success || response.data.id !== id) {
        settle(new RpcClientError(domainError("INVALID_MESSAGE", "页面命令回执无效")));
      } else if (!response.data.ok) settle(new RpcClientError(response.data.error));
      else {
        try {
          port.postMessage({ ack: id });
          settle(undefined, response.data.value);
        } catch (error) {
          settle(error);
        }
      }
    };
    const disconnect = onPortDisconnect(port, () =>
      settle(new RpcClientError(domainError("STALE_TARGET", "页面校验连接已关闭", true))),
    );
    const timer = setTimeout(
      () => settle(new DOMException("页面校验超时", "TimeoutError")),
      15_000,
    );
    port.onMessage.addListener(receive);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    try {
      port.postMessage({
        version: 1,
        id,
        method: "page.execute",
        params: { documentId: target.documentId, command },
      });
    } catch (error) {
      settle(error);
    }
  });
}

export function chromePageVerification(
  target: PageTarget,
  command: PageCommand,
  signal?: AbortSignal,
): Promise<unknown> {
  return sendPageVerification(
    () => chrome.tabs.connect(target.tabId, { name: PAGE_COMMAND_PORT, frameId: target.frameId }),
    target,
    command,
    signal,
  );
}
