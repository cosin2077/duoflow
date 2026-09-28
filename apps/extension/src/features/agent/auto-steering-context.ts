import { escapePromptJson } from "@web-assist/agent-core";

export const AUTO_STEERING_RECENT_CHAR_BUDGET = 12_000;
export const AUTO_STEERING_MESSAGE_CHAR_BUDGET = 16_000;
export const AUTO_STEERING_TASK_GOAL_CHAR_BUDGET = 3_000;
export const AUTO_STEERING_STOP_REASON_CHAR_BUDGET = 3_000;
const FOLD_MARK_TEMPLATE = "…[中段已压缩：原长 N 字符，中段内容不可见]…";
const GRAPHEME_SEGMENTER =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;

interface AutoSteeringSourceToolCall {
  arguments: Record<string, unknown> | string;
  name: string;
}

interface AutoSteeringSourceToolResult {
  name: string;
  result: string;
}

export interface AutoSteeringSourceMessage {
  attachments?: readonly AutoSteeringSourceAttachment[] | undefined;
  content: string;
  imgDescs?: readonly string[] | undefined;
  role: "assistant" | "system" | "tool" | "user";
  toolCalls?: readonly AutoSteeringSourceToolCall[] | undefined;
  toolResult?: AutoSteeringSourceToolResult | undefined;
}

export interface AutoSteeringSourceAttachment {
  name?: string | undefined;
  size?: number | undefined;
  status?: string | undefined;
  type?: string | undefined;
}

interface AutoSteeringRecentToolCall {
  arguments: string;
  name: string;
}

export interface AutoSteeringRecentMessage {
  content: string;
  omittedContentChars?: number;
  omittedToolCalls?: number;
  omittedToolResults?: number;
  role: AutoSteeringSourceMessage["role"];
  toolCalls?: AutoSteeringRecentToolCall[];
  toolResult?: AutoSteeringSourceToolResult;
}

export function formatMessageForAutoSteering(message: AutoSteeringSourceMessage): string {
  const attachments = message.attachments ?? [];
  const attachmentLines = attachments.slice(0, 8).map((attachment, index) => {
    const name = foldAutoSteeringField(String(attachment.name || `附件 ${index + 1}`), 100, 0);
    const type = String(attachment.type || "unknown").slice(0, 60);
    const size = Number(attachment.size);
    const sizeText = Number.isFinite(size) && size > 0 ? `，${size} 字符/字节` : "";
    const status = attachment.status ? `，${String(attachment.status).slice(0, 40)}` : "";
    return `附件：${name}（${type}${sizeText}${status}）`;
  });
  if (attachments.length > attachmentLines.length) {
    attachmentLines.push(`附件：其余 ${attachments.length - attachmentLines.length} 个已省略`);
  }
  const descriptions = (message.imgDescs ?? [])
    .filter((description) => String(description || "").trim())
    .slice(0, 4)
    .map((description) => `图片解读：${foldAutoSteeringField(String(description), 180, 180)}`);
  return [message.content, ...attachmentLines, ...descriptions].filter(Boolean).join("\n");
}

function graphemes(source: string): Iterable<string> {
  if (!GRAPHEME_SEGMENTER) return source;
  return {
    *[Symbol.iterator]() {
      for (const part of GRAPHEME_SEGMENTER.segment(source)) yield part.segment;
    },
  };
}

function graphemeCount(source: string): number {
  let count = 0;
  for (const _part of graphemes(source)) count += 1;
  return count;
}

export function foldAutoSteeringField(text: string, head = 400, tail = 400): string {
  const source = String(text ?? "");
  const headLength = Math.max(0, Math.floor(Number(head) || 0));
  const tailLength = Math.max(0, Math.floor(Number(tail) || 0));
  const segments = [...graphemes(source)];
  const marker = FOLD_MARK_TEMPLATE.replace("N", String(segments.length));
  if (segments.length <= headLength + tailLength + graphemeCount(marker)) return source;
  const prefix = headLength > 0 ? segments.slice(0, headLength).join("").trimEnd() : "";
  const suffix = tailLength > 0 ? segments.slice(-tailLength).join("").trimStart() : "";
  const folded = `${prefix}${marker}${suffix}`;
  return folded.length < source.length ? folded : source;
}

export function compactAutoSteeringPromptText(
  text: string,
  head: number,
  tail: number,
  serializedBudget: number,
): string {
  const source = String(text ?? "");
  const compacted = foldAutoSteeringField(source, head, tail);
  const budget = Math.max(100, Math.floor(Number(serializedBudget) || 0));
  if (escapePromptJson(JSON.stringify(compacted)).length <= budget) return compacted;
  return `…[内容已省略：安全序列化超限，原长 ${source.length} UTF-16 单元]…`;
}

export function buildAutoSteeringJudgeUserMessage(
  taskGoal: string,
  stopReason: string,
  recent: readonly AutoSteeringRecentMessage[],
): string {
  const payload = escapePromptJson(JSON.stringify({ taskGoal, stopReason, recent }));
  const inline = (value: string) => {
    const serialized = escapePromptJson(JSON.stringify(value.trim()));
    return serialized.slice(1, -1);
  };
  return (
    "请判断以下 Agent 运行的完成度，并按 system 约定的 JSON Schema 输出 decision。\n\n" +
    `- 任务目标：${inline(taskGoal)}\n` +
    `- 停止原因：${inline(stopReason)}\n\n` +
    "最近 10 条对话（head/tail 压缩约定见 system）：\n\n" +
    `\`\`\`json\n${payload}\n\`\`\`\n`
  );
}

function serializeToolArguments(value: Record<string, unknown> | string): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function escapedJsonLength(value: unknown): number {
  return escapePromptJson(JSON.stringify(value)).length;
}

export function buildAutoSteeringRecent(
  messages: readonly AutoSteeringSourceMessage[],
  charBudget = AUTO_STEERING_RECENT_CHAR_BUDGET,
): AutoSteeringRecentMessage[] {
  const budget = Math.max(
    1_000,
    Math.floor(Number(charBudget) || AUTO_STEERING_RECENT_CHAR_BUDGET),
  );
  const source = messages.slice(-10);
  const originalContents = source.map(formatMessageForAutoSteering);
  const omittedToolCalls = source.map(({ toolCalls }) => Math.max(0, (toolCalls?.length ?? 0) - 8));
  const recent = source.map<AutoSteeringRecentMessage>((message, index) => {
    const toolCalls = message.toolCalls?.slice(-8).map((call) => ({
      name: foldAutoSteeringField(call.name, 80, 0),
      arguments: foldAutoSteeringField(serializeToolArguments(call.arguments)),
    }));
    return {
      role: message.role,
      content: foldAutoSteeringField(originalContents[index] ?? ""),
      ...(toolCalls?.length ? { toolCalls } : {}),
      ...(message.toolResult === undefined
        ? {}
        : {
            toolResult: {
              name: foldAutoSteeringField(message.toolResult.name, 80, 0),
              result: foldAutoSteeringField(message.toolResult.result),
            },
          }),
      ...(omittedToolCalls[index] ? { omittedToolCalls: omittedToolCalls[index] } : {}),
    };
  });

  const removeOldestToolPayload = (): boolean => {
    for (let index = 0; index < recent.length; index += 1) {
      const message = recent[index];
      if (!message) continue;
      if (message.toolCalls?.length) {
        message.toolCalls.shift();
        const omittedCount = (omittedToolCalls[index] ?? 0) + 1;
        omittedToolCalls[index] = omittedCount;
        message.omittedToolCalls = omittedCount;
        if (message.toolCalls.length === 0) delete message.toolCalls;
        return true;
      }
      if (message.toolResult) {
        delete message.toolResult;
        message.omittedToolResults = 1;
        return true;
      }
    }
    return false;
  };

  while (escapedJsonLength(recent) > budget && removeOldestToolPayload()) {
    // Keep each omission count exact while removing older tool payloads first.
  }
  for (let index = 0; index < recent.length && escapedJsonLength(recent) > budget; index += 1) {
    const message = recent[index];
    if (message) message.content = foldAutoSteeringField(originalContents[index] ?? "", 120, 120);
  }
  for (let index = 0; index < recent.length && escapedJsonLength(recent) > budget; index += 1) {
    const message = recent[index];
    const original = originalContents[index] ?? "";
    const originalLength = graphemeCount(original);
    if (!message || originalLength === 0) continue;
    message.content = "";
    message.omittedContentChars = originalLength;
  }
  return recent;
}
