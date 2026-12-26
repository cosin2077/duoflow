import {
  type CanonicalMessage,
  ConversationIdSchema,
  ConversationSchema,
  domainError,
  type SettingsSnapshot,
} from "@duoflow/contracts";
import { z } from "zod";

import type { DuoFlowDatabase, SubAgentRunRecord } from "../../platform/storage/database";
import { hydrateStoredMessages, type StoredMessageRecord } from "../../platform/storage/text-blobs";
import type { ArtifactService } from "../artifacts/service";
import type { ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const MAX_ATTACHMENT_BYTES = 64 * 1024 * 1024;
const EXPORT_POLICY = {
  scope: "browser",
  effect: "reversible-write",
  risk: "low",
  executor: "background",
  replay: "never",
  permissions: ["downloads"],
  runtime: { outputTrust: "trusted-status", timeoutMs: 300_000, surfaces: ["agent"] },
} as const;

interface ConversationDownloadApi {
  download(options: {
    url: string;
    filename: string;
    conflictAction: "uniquify";
    saveAs: false;
  }): Promise<number>;
}

const ExportInputSchema = {
  type: "object",
  properties: {
    conversation_id: { type: "string", description: "可选：当前会话 ID" },
    format: { type: "string", enum: ["json", "markdown", "html"] },
    include_execution: { type: "boolean" },
    include_attachments: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

const ExportArgumentsSchema = z
  .object({
    conversation_id: ConversationIdSchema.optional(),
    format: z.enum(["json", "markdown", "html"]).optional(),
    include_execution: z.boolean().optional(),
    include_attachments: z.boolean().optional(),
  })
  .strict();

function safeFilename(value: string): string {
  const sanitized = Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || (code >= 0x7f && code <= 0x9f) ? "_" : character;
  }).join("");
  const cleaned = sanitized
    .replace(/[\\/:*?"<>|]/gu, "_")
    .trim()
    .replace(/[. ]+$/u, "");
  return Array.from(cleaned || "conversation")
    .slice(0, 80)
    .join("");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1)
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zipStore(entries: Array<{ path: string; bytes: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.path);
    const checksum = crc32(entry.bytes);
    const local = new Uint8Array(30 + name.length + entry.bytes.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x800, true);
    localView.setUint16(8, 0, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, entry.bytes.length, true);
    localView.setUint32(22, entry.bytes.length, true);
    localView.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(entry.bytes, 30 + name.length);
    locals.push(local);

    const central = new Uint8Array(46 + name.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x800, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, entry.bytes.length, true);
    centralView.setUint32(24, entry.bytes.length, true);
    centralView.setUint16(28, name.length, true);
    centralView.setUint32(42, localOffset, true);
    central.set(name, 46);
    centrals.push(central);
    localOffset += local.length;
  }
  const centralSize = centrals.reduce((sum, entry) => sum + entry.length, 0);
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, entries.length, true);
  view.setUint16(10, entries.length, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, localOffset, true);
  const output = new Uint8Array(localOffset + centralSize + end.length);
  let offset = 0;
  for (const part of [...locals, ...centrals, end]) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function exportMessage(message: CanonicalMessage, includeExecution: boolean) {
  const output: Record<string, unknown> = {
    id: message.id,
    role: message.role,
    content: message.content,
    ...(message.taskCycleId === undefined ? {} : { taskCycleId: message.taskCycleId }),
    createdAt: message.createdAt,
    status: message.status,
    ...(message.runOutcome === undefined ? {} : { runOutcome: message.runOutcome }),
    ...(message.usage === undefined ? {} : { usage: message.usage }),
    ...(message.kind === "notice" ? { kind: message.kind, noticeLevel: message.noticeLevel } : {}),
    ...(message.artifactIds.length === 0 ? {} : { artifactIds: message.artifactIds }),
  };
  if (includeExecution) {
    if (message.incompleteReason !== undefined) {
      output.incompleteReason = message.incompleteReason;
    }
    if (message.traceError !== undefined) output.traceError = message.traceError;
    if (message.traceDurationMs !== undefined) output.traceDurationMs = message.traceDurationMs;
    if (message.runDurationMs !== undefined) output.runDurationMs = message.runDurationMs;
    if (message.toolCalls?.length) output.toolCalls = message.toolCalls;
    if (message.unexecutedToolCalls?.length) {
      output.unexecutedToolCalls = message.unexecutedToolCalls;
    }
    if (message.toolResult !== undefined) output.toolResult = message.toolResult;
  }
  return output;
}

function exportSubAgentMessage(message: CanonicalMessage, includeExecution: boolean) {
  const output = exportMessage(message, includeExecution);
  if (message.artifactIds.length > 0) output.artifactIds = message.artifactIds;
  if (message.modelArtifactIds.length > 0) output.modelArtifactIds = message.modelArtifactIds;
  if (includeExecution && message.toolResult !== undefined) {
    output.toolResult = message.toolResult;
  }
  return output;
}

function exportSubAgentRun(run: SubAgentRunRecord, includeExecution: boolean) {
  return {
    runId: run.runId,
    parentRunId: run.parentRunId,
    taskCycleId: run.taskCycleId,
    task: run.task,
    status: run.status,
    stopReason: run.stopReason,
    summary: run.summary,
    artifactRefs: run.artifactRefs,
    usage: run.usage,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    ...(includeExecution
      ? {
          messages: run.messages
            .filter(isExportableMessage)
            .map((message) => exportSubAgentMessage(message, true)),
        }
      : {}),
  };
}

function messageLabel(message: CanonicalMessage): string {
  if (message.role === "user") return "用户";
  if (message.role === "assistant") return "Agent";
  if (message.role === "system") return "系统通知";
  return `工具结果${message.toolResult ? `：${message.toolResult.name}` : ""}`;
}

function isExportableMessage(message: CanonicalMessage): boolean {
  return message.role !== "system" || message.kind === "notice";
}

function executionTraceSummary(message: CanonicalMessage): string[] {
  return [
    ...(message.incompleteReason
      ? [`不完整原因：${incompleteReasonLabel(message.incompleteReason)}`]
      : []),
    ...(message.traceError ? [`失败原因：${message.traceError}`] : []),
    ...(message.traceDurationMs === undefined
      ? []
      : [`本轮耗时：${(message.traceDurationMs / 1000).toFixed(1)}s`]),
    ...(message.runDurationMs === undefined
      ? []
      : [`整次耗时：${(message.runDurationMs / 1000).toFixed(1)}s`]),
  ];
}

function incompleteReasonLabel(reason: string): string {
  return (
    {
      empty_response: "模型未返回内容",
      reasoning_only: "模型只返回了思考内容，未产生最终答复",
      unknown_finish: "模型没有提供可确认的正常结束原因",
      truncated: "模型输出达到长度上限",
      filtered: "模型输出受到内容策略限制",
      no_progress: "相同工具调用持续失败",
    }[reason] ?? `模型响应不完整：${reason}`
  );
}

function exportMarkdown(
  title: string,
  id: string,
  snapshotAt: number,
  messages: CanonicalMessage[],
  execution: boolean,
  attachments: Array<Record<string, unknown>>,
  subAgentRuns: SubAgentRunRecord[],
) {
  const rows = messages.map((message) => {
    const date = new Date(message.createdAt).toISOString();
    const text = `## ${messageLabel(message)} · ${date}\n\n${message.content}`;
    if (!execution) return text;
    const summary = executionTraceSummary(message);
    const trace = message.toolCalls?.length
      ? `\n\n<details><summary>执行过程（${message.toolCalls.length}）</summary>\n\n\`\`\`json\n${JSON.stringify(message.toolCalls, null, 2)}\n\`\`\`\n\n</details>`
      : "";
    return `${text}${summary.length ? `\n\n${summary.join(" · ")}` : ""}${trace}`;
  });
  const attachmentRows = attachments.length
    ? `\n## 附件\n\n${attachments.map((file) => `- ${String(file.name)}（${String(file.type)}，${String(file.size)} 字节）${file.included ? ` [下载](attachments/${encodeURIComponent(String(file.name))})` : "（原文件未附带）"}`).join("\n")}`
    : "";
  const childRows = subAgentRuns.length
    ? `\n## 子任务\n\n${subAgentRuns
        .map((run) => {
          const transcript = execution
            ? run.messages
                .filter(isExportableMessage)
                .map((message) => {
                  const summary = executionTraceSummary(message);
                  return `### ${messageLabel(message)} · ${new Date(message.createdAt).toISOString()}\n\n${message.content}${summary.length ? `\n\n${summary.join(" · ")}` : ""}`;
                })
                .join("\n\n")
            : "";
          return `### ${run.task || run.runId}\n\n- 状态：${run.status}${run.stopReason ? `（${run.stopReason}）` : ""}\n- 开始时间：${new Date(run.startedAt).toISOString()}\n\n${run.summary || "暂无摘要"}${run.artifactRefs.length ? `\n\n附件引用：${run.artifactRefs.join(", ")}` : ""}${transcript ? `\n\n<details><summary>子任务 transcript</summary>\n\n${transcript}\n\n</details>` : ""}`;
        })
        .join("\n\n")}`
    : "";
  return `# ${title}\n\n- 对话 ID：${id}\n- 快照时间：${new Date(snapshotAt).toISOString()}\n- 执行过程：${execution ? "包含" : "未包含"}\n\n${rows.join("\n\n")}${childRows}\n${attachmentRows}\n`;
}

function exportHtml(
  title: string,
  id: string,
  snapshotAt: number,
  messages: CanonicalMessage[],
  execution: boolean,
  attachments: Array<Record<string, unknown>>,
  subAgentRuns: SubAgentRunRecord[],
) {
  const rows = messages
    .map((message) => {
      const body = `<article><h2>${escapeHtml(messageLabel(message))} <time>${new Date(message.createdAt).toISOString()}</time></h2><pre>${escapeHtml(message.content)}</pre>`;
      const traceParts = execution ? executionTraceSummary(message) : [];
      const traceSummary = traceParts.length
        ? `<p class="trace-summary">${traceParts.map(escapeHtml).join(" · ")}</p>`
        : "";
      const trace =
        execution && message.toolCalls?.length
          ? `<details><summary>执行过程（${message.toolCalls.length}）</summary><pre>${escapeHtml(JSON.stringify(message.toolCalls, null, 2))}</pre></details>`
          : "";
      return `${body}${traceSummary}${trace}</article>`;
    })
    .join("\n");
  const childRows = subAgentRuns
    .map((run) => {
      const transcript = execution
        ? run.messages
            .filter(isExportableMessage)
            .map((message) => {
              const summary = executionTraceSummary(message);
              const traceSummary = summary.length
                ? `<p class="trace-summary">${summary.map(escapeHtml).join(" · ")}</p>`
                : "";
              return `<article><h3>${escapeHtml(messageLabel(message))} <time>${new Date(message.createdAt).toISOString()}</time></h3><pre>${escapeHtml(message.content)}</pre>${traceSummary}</article>`;
            })
            .join("")
        : "";
      return `<article><h2>${escapeHtml(run.task || run.runId)}</h2><p>状态：${escapeHtml(run.status)}${run.stopReason ? `（${escapeHtml(run.stopReason)}）` : ""} · 开始时间：${new Date(run.startedAt).toISOString()}</p><pre>${escapeHtml(run.summary || "暂无摘要")}</pre>${run.artifactRefs.length ? `<p>附件引用：${escapeHtml(run.artifactRefs.join(", "))}</p>` : ""}${transcript ? `<details><summary>子任务 transcript</summary>${transcript}</details>` : ""}</article>`;
    })
    .join("\n");
  const files = attachments.length
    ? `<section><h2>附件</h2><ul>${attachments.map((file) => `<li>${file.included ? `<a href="attachments/${encodeURIComponent(String(file.name))}">` : ""}${escapeHtml(String(file.name))}${file.included ? "</a>" : "（原文件未附带）"}（${escapeHtml(String(file.type))}，${Number(file.size)} 字节）</li>`).join("")}</ul></section>`
    : "";
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:"><title>${escapeHtml(title)}</title><style>body{max-width:900px;margin:32px auto;padding:0 20px;font:16px/1.6 system-ui,sans-serif}article,section{border-bottom:1px solid #8885;padding:16px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere}time{color:#888;font-size:.85em}</style></head><body><header><h1>${escapeHtml(title)}</h1><p>对话 ID：${escapeHtml(id)} · 快照时间：${new Date(snapshotAt).toISOString()}</p></header>${rows}${childRows ? `<section><h2>子任务</h2>${childRows}</section>` : ""}${files}</body></html>`;
}

export function registerConversationExportTool(
  registry: ToolRegistry,
  database: DuoFlowDatabase,
  artifacts: Pick<ArtifactService, "get">,
  downloads: ConversationDownloadApi,
  loadSettings: () => Promise<SettingsSnapshot>,
): ToolRegistry {
  const definition = defineTool(
    "export_conversation",
    "导出当前 Agent 对话调用时的完整本地历史快照，支持 JSON、Markdown 和 HTML。工具执行过程及附件原文件默认按设置关闭；不会导出推理内容。",
    objectParameters(ExportInputSchema.properties, []),
    EXPORT_POLICY,
  );
  return registry.register(definition, async (call, context) => {
    if (context.surface !== "agent" || !["user", "server-remote"].includes(context.source ?? "")) {
      throw domainError("PERMISSION_DENIED", "仅主 Agent 用户会话可导出对话");
    }
    const settingsSnapshot = await loadSettings();
    if (
      context.source === "server-remote" &&
      settingsSnapshot.permissions.remoteControl.enabled !== true
    ) {
      throw domainError("PERMISSION_DENIED", "远程会话导出需要已启用 Remote Control 权限");
    }
    const args = ExportArgumentsSchema.parse(call.arguments);
    const conversationId = ConversationIdSchema.parse(
      args.conversation_id ?? context.conversationId,
    );
    if (conversationId !== context.conversationId) {
      throw domainError("PERMISSION_DENIED", "只能导出当前 Agent 所属的用户会话");
    }
    context.signal?.throwIfAborted();
    const settings = settingsSnapshot.agent;
    const format = args.format === undefined ? settings.conversationExportFormat : args.format;
    if (format !== "json" && format !== "markdown" && format !== "html") {
      throw domainError("INVALID_MESSAGE", "format 仅支持 json、markdown 或 html");
    }
    const includeExecution =
      args.include_execution === undefined
        ? settings.conversationExportIncludeExecution
        : args.include_execution === true;
    const includeAttachments =
      args.include_attachments === undefined
        ? settings.conversationExportIncludeAttachments
        : args.include_attachments === true;
    const { conversation, rawMessages, running, subAgentRuns } = await database.transaction(
      "r",
      [database.conversations, database.messages, database.runs, database.subAgentRuns],
      async () => {
        const stored = await database.conversations.get(conversationId);
        if (!stored) throw domainError("NOT_FOUND", "找不到该对话");
        const parsed = ConversationSchema.parse(stored);
        if (parsed.ephemeralTask === true) throw domainError("NOT_FOUND", "找不到该对话");
        const rows = (await database.messages.bulkGet(parsed.messageIds)) as Array<
          StoredMessageRecord | undefined
        >;
        const currentRawMessages = rows.filter(
          (row): row is StoredMessageRecord => row !== undefined,
        );
        const runs = (await database.runs.toArray()).filter(
          (run) => run.conversationId === conversationId,
        );
        const running = runs.some(
          (run) => !["completed", "failed", "aborted"].includes(run.status),
        );
        const subAgentRuns = await database.subAgentRuns
          .where("ownerConversationId")
          .equals(conversationId)
          .sortBy("startedAt");
        return {
          conversation: parsed,
          rawMessages: currentRawMessages,
          running,
          subAgentRuns: subAgentRuns.map((run) =>
            run.status === "running" ? { ...run, status: "interrupted" as const } : run,
          ),
        };
      },
    );
    const messages = await hydrateStoredMessages(database, rawMessages);
    context.signal?.throwIfAborted();
    const snapshotAt = Date.now();
    const exportedSubAgentRuns = subAgentRuns.map((run) =>
      exportSubAgentRun(run, includeExecution),
    );
    const references = [
      ...new Set([
        ...messages.flatMap((message) => [...message.artifactIds, ...message.modelArtifactIds]),
        ...subAgentRuns.flatMap((run) => [
          ...run.messages.flatMap((message) => [
            ...message.artifactIds,
            ...message.modelArtifactIds,
          ]),
        ]),
      ]),
    ];
    const files: Array<Record<string, unknown>> = [];
    const entries: Array<{ path: string; bytes: Uint8Array }> = [];
    const warnings: string[] = [];
    let totalBytes = 0;
    const usedNames = new Set<string>();
    for (const id of references) {
      context.signal?.throwIfAborted();
      let artifact: Awaited<ReturnType<typeof artifacts.get>>;
      try {
        artifact = await artifacts.get(id);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        files.push({
          id,
          name: id,
          type: "application/octet-stream",
          size: 0,
          missing: true,
          error: message,
        });
        warnings.push(`${id}：${message}`);
        continue;
      }
      if (!artifact) {
        files.push({ id, name: id, type: "application/octet-stream", size: 0, missing: true });
        continue;
      }
      const name = safeFilename(artifact.name ?? "attachment");
      const metadata: Record<string, unknown> = {
        id,
        name,
        type: artifact.mimeType,
        size: artifact.size,
        sha256: artifact.sha256,
      };
      if (includeAttachments) {
        try {
          if (artifact.size > MAX_ATTACHMENT_BYTES - totalBytes)
            throw new Error("超出附件导出总量 64 MiB 限制");
          const bytes = new Uint8Array(await artifact.blob.arrayBuffer());
          context.signal?.throwIfAborted();
          if (bytes.byteLength !== artifact.size) throw new Error("附件原件大小与元数据不一致");
          const currentHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
            .map((byte) => byte.toString(16).padStart(2, "0"))
            .join("");
          if (currentHash !== artifact.sha256) throw new Error("附件原件校验失败");
          let unique = name;
          let suffix = 2;
          while (usedNames.has(unique.toLowerCase())) {
            const dot = name.lastIndexOf(".");
            unique =
              dot > 0
                ? `${name.slice(0, dot)}-${suffix++}${name.slice(dot)}`
                : `${name}-${suffix++}`;
          }
          usedNames.add(unique.toLowerCase());
          metadata.name = unique;
          metadata.size = bytes.byteLength;
          metadata.included = true;
          totalBytes += bytes.byteLength;
          entries.push({ path: `attachments/${unique}`, bytes });
        } catch (error) {
          context.signal?.throwIfAborted();
          metadata.included = false;
          metadata.error = error instanceof Error ? error.message : String(error);
          warnings.push(`${name}：${String(metadata.error)}`);
        }
      }
      files.push(metadata);
    }
    context.signal?.throwIfAborted();
    const visibleMessages = messages.filter(isExportableMessage);
    const exportedMessages = visibleMessages
      .filter((message) => includeExecution || message.role !== "tool")
      .map((message) => exportMessage(message, includeExecution));
    const envelope = {
      format: "duoflow-conversation",
      version: 1,
      exportedAt: new Date(snapshotAt).toISOString(),
      conversation: {
        id: conversation.id,
        title: conversation.title,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        running,
        messages: exportedMessages,
      },
      files,
      warnings,
      agentRuns: exportedSubAgentRuns,
    };
    let bytes: Uint8Array;
    let filename: string;
    let mimeType: string;
    const base = `${safeFilename(conversation.title)}-${new Date(snapshotAt).toISOString().replace(/[:.]/gu, "-")}`;
    if (format === "json") {
      const fileRows = files.map((file) => ({ ...file }));
      for (const entry of entries) {
        const name = entry.path.slice("attachments/".length);
        const metadata = fileRows.find((file) => file.name === name);
        if (metadata) metadata.base64 = toBase64(entry.bytes);
      }
      const json = { ...envelope, files: fileRows };
      bytes = new TextEncoder().encode(JSON.stringify(json, null, 2));
      filename = `${base}.json`;
      mimeType = "application/json;charset=utf-8";
    } else if (format === "markdown") {
      const text = exportMarkdown(
        conversation.title,
        conversation.id,
        snapshotAt,
        visibleMessages.filter((message) => includeExecution || message.role !== "tool"),
        includeExecution,
        files,
        subAgentRuns,
      );
      const textBytes = new TextEncoder().encode(text);
      if (entries.length) {
        entries.unshift({ path: "conversation.md", bytes: textBytes });
        bytes = zipStore(entries);
        filename = `${base}.zip`;
        mimeType = "application/zip";
      } else {
        bytes = textBytes;
        filename = `${base}.md`;
        mimeType = "text/markdown;charset=utf-8";
      }
    } else {
      const html = exportHtml(
        conversation.title,
        conversation.id,
        snapshotAt,
        visibleMessages.filter((message) => includeExecution || message.role !== "tool"),
        includeExecution,
        files,
        subAgentRuns,
      );
      const htmlBytes = new TextEncoder().encode(html);
      if (entries.length) {
        entries.unshift({ path: "index.html", bytes: htmlBytes });
        bytes = zipStore(entries);
        filename = `${base}.zip`;
        mimeType = "application/zip";
      } else {
        bytes = htmlBytes;
        filename = `${base}.html`;
        mimeType = "text/html;charset=utf-8";
      }
    }
    context.signal?.throwIfAborted();
    const downloadId = await downloads.download({
      url: `data:${mimeType};base64,${toBase64(bytes)}`,
      filename,
      conflictAction: "uniquify",
      saveAs: false,
    });
    return {
      observation: JSON.stringify({
        filename,
        format,
        messageCount: exportedMessages.length,
        running,
        snapshotAt,
        downloadId,
        warnings,
      }),
    };
  });
}
