import { z } from "zod";
import { onPortDisconnect } from "../../platform/messaging/port-disconnect";

export const LIFECYCLE_HOOK_TOOL_APPROVAL_PORT = "web-assist.lifecycle-hook-tool-approval";
export const LIFECYCLE_HOOK_TOOL_APPROVAL_PREFIX = "lifecycle-hook-tool-approval:";
export const LIFECYCLE_HOOK_TOOL_APPROVAL_REQUEST =
  "web-assist.lifecycle-hook-tool-approval.request";
export const LIFECYCLE_HOOK_TOOL_APPROVAL_DISMISS =
  "web-assist.lifecycle-hook-tool-approval.dismiss";
export const LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION =
  "web-assist.lifecycle-hook-tool-approval.decision";
export const LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION_RESULT =
  "web-assist.lifecycle-hook-tool-approval.decision-result";

const APPROVAL_TIMEOUT_MS = 45_000;
const MAX_APPROVAL_ARGS_BYTES = 16 * 1024;
const MAX_SITE_TOOL_REGISTRATION_BYTES = 256 * 1024;
const MAX_BINARY_FILE_BYTES = 30 * 1024 * 1024;
const MAX_PENDING_APPROVALS = 50;
const MAX_PENDING_APPROVALS_PER_DOCUMENT = 10;

/** Keep large binary bodies out of the approval UI while binding approval to their exact payload. */
export async function summarizeLifecycleHookToolApprovalArguments(
  toolName: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (
    toolName !== "file_system" ||
    args.action !== "write" ||
    (typeof args.contentBase64 !== "string" &&
      !(args.contentBytes instanceof Uint8Array) &&
      !(
        Number.isSafeInteger(args.contentStreamByteLength) &&
        typeof args.contentStreamSha256 === "string"
      ))
  ) {
    return args;
  }

  let bytes: Uint8Array;
  if (
    Number.isSafeInteger(args.contentStreamByteLength) &&
    typeof args.contentStreamSha256 === "string"
  ) {
    const byteLength = Number(args.contentStreamByteLength);
    const sha256 = args.contentStreamSha256.toLowerCase();
    if (byteLength < 0 || byteLength > MAX_BINARY_FILE_BYTES || !/^[a-f0-9]{64}$/u.test(sha256)) {
      throw new Error("FileSystem stream 元数据无效或超过 30 MiB");
    }
    const metadata = { ...args };
    delete metadata.contentStreamByteLength;
    delete metadata.contentStreamSha256;
    return {
      ...metadata,
      binaryContent: { encoding: "stream", byteLength, sha256 },
    };
  }
  if (args.contentBytes instanceof Uint8Array) {
    bytes = args.contentBytes;
  } else {
    const payload = args.contentBase64 as string;
    if (
      payload.length > 40 * 1024 * 1024 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(payload)
    ) {
      throw new Error("FileSystem 二进制正文必须是标准 Base64，且不超过 30 MiB");
    }
    const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
    const byteLength = (payload.length / 4) * 3 - padding;
    if (byteLength > MAX_BINARY_FILE_BYTES) {
      throw new Error("FileSystem 二进制正文超过 30 MiB");
    }
    const binary = atob(payload);
    if (btoa(binary) !== payload) throw new Error("FileSystem 二进制正文不是规范 Base64");
    bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  }
  const byteLength = bytes.byteLength;
  if (byteLength > MAX_BINARY_FILE_BYTES) {
    throw new Error("FileSystem 二进制正文超过 30 MiB");
  }

  const digestInput = new Uint8Array<ArrayBuffer>(new ArrayBuffer(bytes.byteLength));
  digestInput.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", digestInput);
  const sha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const metadata = { ...args };
  delete metadata.contentBase64;
  delete metadata.contentBytes;
  return {
    ...metadata,
    binaryContent: {
      encoding: "base64",
      byteLength,
      sha256,
    },
  };
}

export const LifecycleHookToolApprovalRequestMessageSchema = z
  .object({
    type: z.literal(LIFECYCLE_HOOK_TOOL_APPROVAL_REQUEST),
    requestId: z.string().min(1).max(128),
    hookName: z.string().min(1).max(100),
    toolName: z.string().min(1).max(64),
    toolDescription: z.string().max(500),
    origin: z.string().url().max(2_048),
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict();

export const LifecycleHookToolApprovalDismissMessageSchema = z
  .object({
    type: z.literal(LIFECYCLE_HOOK_TOOL_APPROVAL_DISMISS),
    requestId: z.string().min(1).max(128),
  })
  .strict();

export const LifecycleHookToolApprovalDecisionMessageSchema = z
  .object({
    type: z.literal(LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION),
    requestId: z.string().min(1).max(128),
    approved: z.boolean(),
  })
  .strict();

export const LifecycleHookToolApprovalDecisionResultSchema = z
  .object({
    type: z.literal(LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION_RESULT),
    requestId: z.string().min(1).max(128),
    accepted: z.boolean(),
  })
  .strict();

export const LifecycleHookToolApprovalChannelMessageSchema = z.discriminatedUnion("type", [
  LifecycleHookToolApprovalRequestMessageSchema,
  LifecycleHookToolApprovalDismissMessageSchema,
  LifecycleHookToolApprovalDecisionResultSchema,
]);

export type LifecycleHookToolApprovalRequestMessage = z.infer<
  typeof LifecycleHookToolApprovalRequestMessageSchema
>;
export type LifecycleHookToolApprovalChannelMessage = z.infer<
  typeof LifecycleHookToolApprovalChannelMessageSchema
>;

export interface LifecycleHookToolApprovalRequest {
  hookId: string;
  hookName: string;
  toolName: string;
  toolDescription: string;
  origin: string;
  arguments: Record<string, unknown>;
}

export interface LifecycleHookToolApprovalTarget {
  tabId: number;
  frameId: number;
  documentId: string;
}

export interface LifecycleHookToolApprovalSender {
  id?: string | undefined;
  tab?: { id?: number | undefined } | undefined;
  frameId?: number | undefined;
  documentId?: string | undefined;
}

interface ApprovalPortEvent<T> {
  addListener(listener: (value: T) => void): void;
  removeListener(listener: (value: T) => void): void;
}

export interface LifecycleHookToolApprovalPort {
  name?: string;
  sender?: LifecycleHookToolApprovalSender;
  postMessage(message: unknown): void;
  disconnect?(): void;
  onMessage: ApprovalPortEvent<unknown>;
  onDisconnect: ApprovalPortEvent<LifecycleHookToolApprovalPort>;
}

interface PendingApproval extends LifecycleHookToolApprovalRequest {
  target: LifecycleHookToolApprovalTarget;
  port: LifecycleHookToolApprovalPort;
  signal: AbortSignal;
  resolve(approved: boolean): void;
  timer: ReturnType<typeof setTimeout>;
  onAbort(): void;
}

/** One-use, document-bound confirmation over the content script's open extension Port. */
export class LifecycleHookToolApproval {
  private readonly pending = new Map<string, PendingApproval>();
  private readonly ports = new Map<string, LifecycleHookToolApprovalPort>();

  constructor(private readonly extensionId: string) {}

  connect(port: LifecycleHookToolApprovalPort): void {
    const sender = port.sender;
    const target = this.targetFromSender(sender);
    if (port.name !== LIFECYCLE_HOOK_TOOL_APPROVAL_PORT || !target) {
      port.disconnect?.();
      return;
    }
    const key = this.targetKey(target);
    const previous = this.ports.get(key);
    if (previous && previous !== port) {
      for (const [requestId, pending] of this.pending) {
        if (pending.port === previous) this.settle(requestId, false, false);
      }
      previous.disconnect?.();
    }
    this.ports.set(key, port);
    const onMessage = (message: unknown) => {
      const parsed = LifecycleHookToolApprovalDecisionMessageSchema.safeParse(message);
      if (!parsed.success) return;
      const accepted = this.decide(parsed.data.requestId, parsed.data.approved, sender, port);
      try {
        port.postMessage({
          type: LIFECYCLE_HOOK_TOOL_APPROVAL_DECISION_RESULT,
          requestId: parsed.data.requestId,
          accepted,
        });
      } catch {
        // The document may have navigated while its decision was being handled.
      }
    };
    const onDisconnect = onPortDisconnect(port, () => {
      if (this.ports.get(key) === port) this.ports.delete(key);
      for (const [requestId, pending] of this.pending) {
        if (pending.port === port) this.settle(requestId, false, false);
      }
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
    });
    port.onMessage.addListener(onMessage);
  }

  request(
    input: LifecycleHookToolApprovalRequest & {
      signal: AbortSignal;
      target: LifecycleHookToolApprovalTarget;
    },
  ): Promise<boolean> {
    if (input.signal.aborted) return Promise.resolve(false);
    if (
      this.pending.size >= MAX_PENDING_APPROVALS ||
      [...this.pending.values()].filter(
        ({ target }) => this.targetKey(target) === this.targetKey(input.target),
      ).length >= MAX_PENDING_APPROVALS_PER_DOCUMENT
    ) {
      return Promise.reject(new Error("待处理的 Hook 审批过多，已拒绝新调用"));
    }

    let arguments_: Record<string, unknown>;
    let serialized: string;
    try {
      serialized = JSON.stringify(input.arguments);
      arguments_ = JSON.parse(serialized) as Record<string, unknown>;
    } catch {
      return Promise.reject(new Error("工具参数无法序列化，已拒绝 Hook 调用"));
    }
    const maxBytes =
      input.toolName === "register_site_tools"
        ? MAX_SITE_TOOL_REGISTRATION_BYTES
        : MAX_APPROVAL_ARGS_BYTES;
    if (new TextEncoder().encode(serialized).byteLength > maxBytes) {
      return Promise.reject(new Error("工具参数超过用户确认窗口上限，已拒绝 Hook 调用"));
    }

    const port = this.ports.get(this.targetKey(input.target));
    if (!port) return Promise.resolve(false);

    const requestId = `${LIFECYCLE_HOOK_TOOL_APPROVAL_PREFIX}${crypto.randomUUID()}`;
    return new Promise((resolve) => {
      const pending: PendingApproval = {
        hookId: input.hookId,
        hookName: input.hookName,
        toolName: input.toolName,
        toolDescription: input.toolDescription.slice(0, 500),
        origin: input.origin,
        arguments: arguments_,
        target: { ...input.target },
        port,
        signal: input.signal,
        resolve,
        timer: setTimeout(() => this.settle(requestId, false), APPROVAL_TIMEOUT_MS),
        onAbort: () => this.settle(requestId, false),
      };
      this.pending.set(requestId, pending);
      input.signal.addEventListener("abort", pending.onAbort, { once: true });
      if (input.signal.aborted) {
        this.settle(requestId, false);
        return;
      }

      const message = LifecycleHookToolApprovalRequestMessageSchema.parse({
        type: LIFECYCLE_HOOK_TOOL_APPROVAL_REQUEST,
        requestId,
        hookName: pending.hookName,
        toolName: pending.toolName,
        toolDescription: pending.toolDescription,
        origin: pending.origin,
        arguments: pending.arguments,
      });
      try {
        port.postMessage(message);
      } catch {
        this.settle(requestId, false, false);
      }
    });
  }

  private decide(
    requestId: string,
    approved: boolean,
    sender: LifecycleHookToolApprovalSender | undefined,
    port: LifecycleHookToolApprovalPort,
  ): boolean {
    const pending = this.pending.get(requestId);
    const target = pending?.target;
    if (
      !pending ||
      !target ||
      sender?.id !== this.extensionId ||
      sender.tab?.id !== target.tabId ||
      sender.frameId !== target.frameId ||
      sender.documentId !== target.documentId ||
      pending.port !== port
    ) {
      return false;
    }
    this.settle(requestId, approved);
    return true;
  }

  private settle(requestId: string, approved: boolean, dismiss = true): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    clearTimeout(pending.timer);
    pending.signal.removeEventListener("abort", pending.onAbort);
    if (dismiss) {
      try {
        pending.port.postMessage({
          type: LIFECYCLE_HOOK_TOOL_APPROVAL_DISMISS,
          requestId,
        });
      } catch {
        // The target content document is no longer connected.
      }
    }
    pending.resolve(approved);
  }

  private targetFromSender(
    sender: LifecycleHookToolApprovalSender | undefined,
  ): LifecycleHookToolApprovalTarget | undefined {
    if (
      sender?.id !== this.extensionId ||
      sender.tab?.id === undefined ||
      sender.frameId === undefined ||
      sender.documentId === undefined
    ) {
      return undefined;
    }
    return {
      tabId: sender.tab.id,
      frameId: sender.frameId,
      documentId: sender.documentId,
    };
  }

  private targetKey(target: LifecycleHookToolApprovalTarget): string {
    return `${target.tabId}:${target.frameId}:${target.documentId}`;
  }
}
