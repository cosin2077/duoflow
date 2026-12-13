import {
  type ConversationId,
  ConversationIdSchema,
  type RunId,
  RunIdSchema,
} from "@duoflow/contracts";

/**
 * 隔离世界内部的 shell 命令通道。
 *
 * 这些命令以前用页面 window 上的公开 CustomEvent("duoflow:shell-command") 传递，
 * 而 handler 无从校验来源：任意站点脚本 dispatch 一个同名事件就能伪造
 * `shell.ask-ui`，用用户额度发起真实 Agent 运行，或伪造扩展 toast 钓鱼。
 * 换成模块私有的监听表后，页面脚本拿不到这个对象，也就无法伪造。
 */
export type ShellCommandDetail =
  | { type: "duoflow.shell.open" }
  | { type: "duoflow.shell.toggle" }
  | {
      type: "duoflow.shell.notify";
      message: string;
      kind: "info" | "success" | "warning" | "error";
    }
  | {
      type: "duoflow.shell.ask-ui";
      question: string;
      conversationId?: ConversationId;
      ownerRunId?: RunId;
    }
  | { type: "duoflow.shell.ask-selection"; selectionText: string }
  | { type: "duoflow.shell.translate-selection"; selectionText: string }
  | { type: "duoflow.shell.highlight-selection"; selectionText: string }
  | {
      type: "duoflow.shell.region-capture";
      captureId: string;
      conversationId?: ConversationId;
    }
  | {
      type: "duoflow.shell.reveal-clip";
      kind: "highlight" | "note" | "translation" | "explanation" | "conversation";
      sourceId: string;
    }
  | { type: "duoflow.shell.reveal-text"; text: string; prefix?: string; suffix?: string }
  | { type: "duoflow.shell.refresh-research" };

type ShellCommandListener = (detail: ShellCommandDetail) => void;

const listeners = new Set<ShellCommandListener>();

export function subscribeShellCommands(listener: ShellCommandListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishShellCommand(detail: ShellCommandDetail): void {
  // 先拷贝：监听器在回调里退订不应打断本轮派发。
  for (const listener of [...listeners]) listener(detail);
}

// 只认自有属性：消息经 structuredClone 传来时本来就只有自有属性，放宽读取只会给伪造留门。
function readField(value: object, key: string): unknown {
  return Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

function readText(value: object, key: string): string | undefined {
  const raw = readField(value, key);
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

/**
 * 校验来自 background 消息总线的 shell 命令。
 * `undefined` 表示形状不合法，调用方必须直接丢弃，不要降级成任何默认命令。
 */
export function parseShellCommandDetail(value: unknown): ShellCommandDetail | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const type = readField(value, "type");
  if (type === "duoflow.shell.open" || type === "duoflow.shell.toggle") return { type };
  if (type === "duoflow.shell.notify") {
    const message = readText(value, "message");
    if (message === undefined) return undefined;
    const rawKind = readField(value, "kind");
    const kind =
      rawKind === "success" || rawKind === "warning" || rawKind === "error" ? rawKind : "info";
    return { type, message, kind };
  }
  if (type === "duoflow.shell.ask-ui") {
    const question = readText(value, "question");
    if (question === undefined) return undefined;
    const rawConversationId = readField(value, "conversationId");
    const rawOwnerRunId = readField(value, "ownerRunId");
    if (rawConversationId === undefined) {
      return rawOwnerRunId === undefined ? { type, question } : undefined;
    }
    const conversationId = ConversationIdSchema.safeParse(rawConversationId);
    if (!conversationId.success) return undefined;
    if (rawOwnerRunId === undefined) return { type, question, conversationId: conversationId.data };
    const ownerRunId = RunIdSchema.safeParse(rawOwnerRunId);
    return ownerRunId.success
      ? { type, question, conversationId: conversationId.data, ownerRunId: ownerRunId.data }
      : undefined;
  }
  if (type === "duoflow.shell.ask-selection") {
    const selectionText = readText(value, "selectionText");
    return selectionText === undefined ? undefined : { type, selectionText };
  }
  if (type === "duoflow.shell.translate-selection") {
    const selectionText = readText(value, "selectionText");
    return selectionText === undefined ? undefined : { type, selectionText };
  }
  if (type === "duoflow.shell.highlight-selection") {
    const selectionText = readText(value, "selectionText");
    return selectionText === undefined ? undefined : { type, selectionText };
  }
  if (type === "duoflow.shell.region-capture") {
    const captureId = readText(value, "captureId");
    if (captureId === undefined) return undefined;
    const rawConversationId = readField(value, "conversationId");
    if (rawConversationId === undefined) return { type, captureId };
    const conversationId = ConversationIdSchema.safeParse(rawConversationId);
    return conversationId.success
      ? { type, captureId, conversationId: conversationId.data }
      : undefined;
  }
  if (type === "duoflow.shell.reveal-clip") {
    const sourceId = readText(value, "sourceId");
    const kind = readField(value, "kind");
    if (
      sourceId === undefined ||
      (kind !== "highlight" &&
        kind !== "note" &&
        kind !== "translation" &&
        kind !== "explanation" &&
        kind !== "conversation")
    ) {
      return undefined;
    }
    return { type, kind, sourceId };
  }
  if (type === "duoflow.shell.reveal-text") {
    const text = readText(value, "text");
    if (text === undefined) return undefined;
    const prefix = readText(value, "prefix");
    const suffix = readText(value, "suffix");
    return {
      type,
      text,
      ...(prefix === undefined ? {} : { prefix }),
      ...(suffix === undefined ? {} : { suffix }),
    };
  }
  return undefined;
}
