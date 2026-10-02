import "fake-indexeddb/auto";

import { Blob as NodeBlob } from "node:buffer";
import {
  ArtifactIdSchema,
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  ToolCallSchema,
} from "@web-assist/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { SubAgentRunRecordSchema, WebAssistDatabase } from "../../platform/storage/database";
import { ArtifactService } from "../artifacts/service";
import { ToolRegistry } from "../tools/registry";
import { registerConversationExportTool } from "./conversation-export";

const databases: WebAssistDatabase[] = [];
const MAX_ATTACHMENT_BYTES = 64 * 1024 * 1024;
interface DownloadOptions {
  url: string;
  filename: string;
  conflictAction: "uniquify";
  saveAs: false;
}

beforeAll(() => vi.stubGlobal("Blob", NodeBlob));
afterAll(() => vi.unstubAllGlobals());

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

function setup(settings?: SettingsSnapshot, artifactReader?: Pick<ArtifactService, "get">) {
  const database = new WebAssistDatabase(`conversation-export-${crypto.randomUUID()}`);
  databases.push(database);
  const download = vi.fn(async (_options: DownloadOptions) => 7);
  const registry = registerConversationExportTool(
    new ToolRegistry(),
    database,
    artifactReader ?? new ArtifactService(database),
    { download },
    async () =>
      settings ??
      SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
      }),
  );
  return { database, download, tool: registry.get("export_conversation") };
}

async function addConversation(
  database: WebAssistDatabase,
  input: {
    title?: string;
    messages: Array<Partial<CanonicalMessage> & Pick<CanonicalMessage, "id" | "role" | "content">>;
  },
) {
  const conversationId = createId("conversation");
  const messages = input.messages.map((message) =>
    CanonicalMessageSchema.parse({
      conversationId,
      createdAt: 10,
      updatedAt: 10,
      ...message,
    }),
  );
  await database.conversations.add({
    id: conversationId,
    title: input.title ?? "Export fixture",
    messageIds: messages.map(({ id }) => id),
    createdAt: 1,
    updatedAt: 10,
    revision: 0,
  });
  await database.messages.bulkAdd(messages);
  return conversationId;
}

async function exportConversation(
  tool: NonNullable<ReturnType<ToolRegistry["get"]>>,
  conversationId: string,
  args: Record<string, unknown> = {},
) {
  const call = ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name: "export_conversation",
    arguments: { ...args, conversation_id: conversationId },
    capability: tool.definition.capability,
    definitionDigest: "0".repeat(64),
    status: "planned",
    idempotencyKey: crypto.randomUUID(),
    createdAt: 1,
    updatedAt: 1,
  });
  return tool.execute(call, {
    surface: "agent",
    source: "user",
    site: "https://example.test",
    conversationId,
  });
}

function decodeDataUrl(url: string): Uint8Array {
  const separator = url.indexOf(",");
  if (separator < 0) throw new Error("download URL is not a data URL");
  const binary = atob(url.slice(separator + 1));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function readStoredZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, Uint8Array>();
  let offset = 0;
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const size = view.getUint32(offset + 18, true);
    const nameStart = offset + 30;
    const contentStart = nameStart + nameLength + extraLength;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
    entries.set(name, bytes.slice(contentStart, contentStart + size));
    offset = contentStart + size;
  }
  return entries;
}

describe("export_conversation", () => {
  it("exports only visible conversation messages and omits reasoning and execution by default", async () => {
    const { database, download, tool } = setup();
    if (!tool) throw new Error("export tool is not registered");
    const taskCycleId = createId("message");
    const conversationId = await addConversation(database, {
      messages: [
        { id: createId("message"), role: "system", content: "private system prompt" },
        { id: createId("message"), role: "user", content: "question", taskCycleId },
        {
          id: createId("message"),
          role: "assistant",
          content: "answer",
          reasoning: "private chain of thought",
          traceError: "private execution detail",
          incompleteReason: "no_progress",
          traceDurationMs: 1_200,
          runDurationMs: 2_400,
          toolCalls: [
            { id: "tool-call-1", name: "fetch_url", arguments: { url: "https://example.test" } },
          ],
        },
        {
          id: createId("message"),
          role: "tool",
          content: "tool output",
          toolResult: {
            toolCallId: "tool-call-1",
            name: "fetch_url",
            result: "tool output",
            outputTrust: "attachment",
          },
        },
      ],
    });

    await exportConversation(tool, conversationId);

    const json = JSON.parse(
      new TextDecoder().decode(decodeDataUrl(download.mock.calls[0]?.[0]?.url ?? "")),
    ) as {
      conversation: { messages: Array<Record<string, unknown>> };
    };
    expect(json.conversation.messages.map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(json.conversation.messages[0]?.taskCycleId).toBe(taskCycleId);
    expect(JSON.stringify(json)).not.toContain("private system prompt");
    expect(JSON.stringify(json)).not.toContain("private chain of thought");
    expect(json.conversation.messages[1]).not.toHaveProperty("toolCalls");
    expect(json.conversation.messages[1]).not.toHaveProperty("reasoning");
    expect(json.conversation.messages[1]).not.toHaveProperty("traceError");
    expect(json.conversation.messages[1]).not.toHaveProperty("incompleteReason");
    expect(json.conversation.messages[1]).not.toHaveProperty("traceDurationMs");
    expect(json.conversation.messages[1]).not.toHaveProperty("runDurationMs");
  });

  it("allows execution traces when enabled and escapes HTML under a restrictive CSP", async () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      agent: { conversationExportIncludeExecution: true },
    });
    const { database, download, tool } = setup(settings);
    if (!tool) throw new Error("export tool is not registered");
    const conversationId = await addConversation(database, {
      title: "<img src=x onerror=alert(1)>",
      messages: [
        {
          id: createId("message"),
          role: "assistant",
          content: "<script>alert(1)</script>",
          reasoning: "hidden reasoning",
          traceError: "工具执行失败",
          incompleteReason: "no_progress",
          traceDurationMs: 1_200,
          runDurationMs: 2_400,
          toolCalls: [
            { id: "tool-call-2", name: "fetch_url", arguments: { note: "visible trace" } },
          ],
        },
      ],
    });

    await exportConversation(tool, conversationId, { format: "json" });
    const json = JSON.parse(
      new TextDecoder().decode(decodeDataUrl(download.mock.calls[0]?.[0]?.url ?? "")),
    ) as { conversation: { messages: Array<Record<string, unknown>> } };
    expect(json.conversation.messages[0]).toMatchObject({
      incompleteReason: "no_progress",
      traceError: "工具执行失败",
    });

    await exportConversation(tool, conversationId, { format: "markdown" });
    const markdown = new TextDecoder().decode(
      decodeDataUrl(download.mock.calls[1]?.[0]?.url ?? ""),
    );
    expect(markdown).toContain("不完整原因：相同工具调用持续失败");

    await exportConversation(tool, conversationId, { format: "html" });

    const html = new TextDecoder().decode(decodeDataUrl(download.mock.calls[2]?.[0]?.url ?? ""));
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("visible trace");
    expect(html).toContain("工具执行失败");
    expect(html).toContain("不完整原因：相同工具调用持续失败");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("hidden reasoning");
  });

  it("exports child-agent summaries and conditionally includes sanitized transcripts", async () => {
    const { database, download, tool } = setup();
    if (!tool) throw new Error("export tool is not registered");
    const conversationId = await addConversation(database, {
      messages: [{ id: createId("message"), role: "user", content: "Parent task" }],
    });
    const transcriptConversationId = createId("conversation");
    const childMessage = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: transcriptConversationId,
      role: "assistant",
      content: "Child transcript <conclusion>",
      reasoning: "private child reasoning",
      traceDurationMs: 1_200,
      artifactIds: [ArtifactIdSchema.parse(createId("artifact"))],
      createdAt: 2,
      updatedAt: 2,
    });
    const run = SubAgentRunRecordSchema.parse({
      id: `subagent_${crypto.randomUUID()}`,
      ownerConversationId: conversationId,
      parentRunId: createId("run"),
      toolCallId: createId("tool"),
      runId: createId("run"),
      sessionId: createId("session"),
      task: "Child research",
      status: "completed",
      stopReason: "",
      summary: "Child summary",
      artifactRefs: [],
      messages: [childMessage],
      startedAt: 1,
      updatedAt: 3,
    });
    await database.subAgentRuns.add(run);

    await exportConversation(tool, conversationId);
    const json = JSON.parse(
      new TextDecoder().decode(decodeDataUrl(download.mock.calls[0]?.[0]?.url ?? "")),
    ) as { agentRuns: Array<Record<string, unknown>>; files: Array<{ id: string }> };
    expect(json.agentRuns[0]).toMatchObject({ task: "Child research", summary: "Child summary" });
    expect(json.agentRuns[0]).not.toHaveProperty("messages");
    expect(json.files.map(({ id }) => id)).toContain(childMessage.artifactIds[0]);

    await exportConversation(tool, conversationId, { format: "markdown", include_execution: true });
    const markdown = new TextDecoder().decode(
      decodeDataUrl(download.mock.calls[1]?.[0]?.url ?? ""),
    );
    expect(markdown).toContain("子任务 transcript");
    expect(markdown).toContain("Child transcript <conclusion>");
    expect(markdown).toContain("本轮耗时：1.2s");
    expect(markdown).not.toContain("private child reasoning");

    await exportConversation(tool, conversationId, { format: "html", include_execution: true });
    const html = new TextDecoder().decode(decodeDataUrl(download.mock.calls[2]?.[0]?.url ?? ""));
    expect(html).toContain("&lt;conclusion&gt;");
    expect(html).toContain("本轮耗时：1.2s");
    expect(html).not.toContain("<conclusion>");
    expect(html).not.toContain("private child reasoning");

    await exportConversation(tool, conversationId, { include_execution: true });
    const executionJson = JSON.parse(
      new TextDecoder().decode(decodeDataUrl(download.mock.calls[3]?.[0]?.url ?? "")),
    ) as { agentRuns: Array<{ messages: Array<Record<string, unknown>> }> };
    expect(executionJson.agentRuns[0]?.messages).toEqual(
      expect.arrayContaining([expect.objectContaining({ traceDurationMs: 1_200 })]),
    );
  });

  it("packages attachment originals beside Markdown and enforces the 64 MiB cap", async () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      agent: { conversationExportIncludeAttachments: true },
    });
    expect(settings.agent.conversationExportIncludeAttachments).toBe(true);
    const { database, download, tool } = setup(settings);
    if (!tool) throw new Error("export tool is not registered");
    const artifacts = new ArtifactService(database);
    const artifact = await artifacts.create({
      kind: "file",
      name: "../report.txt",
      mimeType: "text/plain",
      blob: new Blob(["original bytes"], { type: "text/plain" }),
    });
    const conversationId = await addConversation(database, {
      messages: [
        {
          id: createId("message"),
          role: "user",
          content: "review attachment",
          artifactIds: [artifact.id],
        },
      ],
    });

    await exportConversation(tool, conversationId, { format: "markdown" });

    expect(download.mock.calls[0]?.[0]?.url).toMatch(/^data:application\/zip;base64,/u);
    const entries = readStoredZipEntries(decodeDataUrl(download.mock.calls[0]?.[0]?.url ?? ""));
    expect(new TextDecoder().decode(entries.get("attachments/.._report.txt"))).toBe(
      "original bytes",
    );
    expect(new TextDecoder().decode(entries.get("conversation.md"))).toContain("下载");

    const overLimitArtifactId = ArtifactIdSchema.parse(
      "artifact_00000000-0000-4000-8000-000000000001",
    );
    const overLimitReader: Pick<ArtifactService, "get"> = {
      get: vi.fn(async () => ({
        id: overLimitArtifactId,
        kind: "file" as const,
        name: "oversized.bin",
        mimeType: "application/octet-stream",
        size: MAX_ATTACHMENT_BYTES + 1,
        sha256: "0".repeat(64),
        createdAt: 1,
        blob: new Blob([]),
      })),
    };
    const limited = setup(settings, overLimitReader);
    if (!limited.tool) throw new Error("export tool is not registered");
    const limitedConversationId = await addConversation(limited.database, {
      messages: [
        {
          id: createId("message"),
          role: "user",
          content: "too large",
          artifactIds: [overLimitArtifactId],
        },
      ],
    });
    await exportConversation(limited.tool, limitedConversationId, { format: "json" });
    const limitedJson = JSON.parse(
      new TextDecoder().decode(decodeDataUrl(limited.download.mock.calls[0]?.[0]?.url ?? "")),
    ) as {
      files: Array<{ included?: boolean; missing?: boolean; error?: string }>;
    };
    expect(limitedJson.files[0]).toMatchObject({ included: false });
    expect(limitedJson.files[0]).not.toHaveProperty("missing");
    expect(limitedJson.files[0]?.error).toContain("64 MiB");
  });

  it("rejects exports from a different conversation or a non-user Agent surface", async () => {
    const { database, download, tool } = setup();
    if (!tool) throw new Error("export tool is not registered");
    const conversationId = await addConversation(database, {
      messages: [{ id: createId("message"), role: "user", content: "private" }],
    });
    const otherConversationId = createId("conversation");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "export_conversation",
      arguments: { conversation_id: otherConversationId },
      capability: tool.definition.capability,
      definitionDigest: "0".repeat(64),
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });
    await expect(
      tool.execute(call, {
        surface: "agent",
        source: "user",
        site: "https://example.test",
        conversationId,
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(
      tool.execute(call, {
        surface: "subagent",
        source: "subagent",
        site: "https://example.test",
        conversationId,
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(download).not.toHaveBeenCalled();
  });
});
