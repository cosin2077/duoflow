import "fake-indexeddb/auto";
import type { ModelProvider } from "@web-assist/agent-core";
import {
  type CanonicalMessage,
  ProviderProfileSchema,
  ToolDefinitionSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { ConversationLeaseCoordinator } from "../supervisor/conversation-lease";
import { AgentSupervisor } from "../supervisor/supervisor";
import { ToolRegistry } from "../tools/registry";
import { registerUserInputTools } from "./user-input";
import { AgentWorkflow } from "./workflow";

const databases: WebAssistDatabase[] = [];
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.delete()));
});
const profile = ProviderProfileSchema.parse({
  id: "provider_test",
  name: "Fixture",
  kind: "openai-compatible",
  baseUrl: "https://example.test/v1",
  model: "test",
  apiKey: "fixture",
});
const target = {
  tabId: 7,
  windowId: 2,
  frameId: 0,
  documentId: "document-test",
  url: "https://example.test/form",
  navigationEpoch: 1,
};
const form = {
  title: "请选择",
  fields: [
    {
      id: "choice",
      type: "single_select",
      label: "方式",
      required: true,
      options: [
        { value: "a", label: "甲" },
        { value: "b", label: "乙" },
      ],
    },
  ],
};
async function harness(
  options: {
    name?: "ask_user" | "render_ui";
    spec?: Record<string, unknown>;
    batch?: boolean;
    passwordTarget?: boolean;
    source?: "user" | "server-remote";
  } = {},
) {
  const db = new WebAssistDatabase(`user-input-${crypto.randomUUID()}`);
  databases.push(db);
  const registry = registerUserInputTools(new ToolRegistry(), db, async () => ({
    valid: options.passwordTarget ?? true,
  }));
  const dangerous = vi.fn(async () => ({ observation: "changed" }));
  registry.register(
    ToolDefinitionSchema.parse({
      name: "danger",
      description: "fixture",
      parameters: { type: "object" },
      capability: {
        scope: "local",
        effect: "read",
        risk: "low",
        executor: "background",
        replay: "never",
        permissions: [],
      },
      runtime: { surfaces: ["agent"], outputTrust: "trusted-status", timeoutMs: 10000 },
    }),
    dangerous,
  );
  const requests: unknown[] = [];
  const terminalNotification = vi.fn(async () => undefined);
  const model: ModelProvider = {
    profile,
    async *stream(request) {
      requests.push(request);
      if (
        request.messages.some(
          (m) =>
            m.role === "user" && typeof m.content === "string" && m.content.includes('"requestId"'),
        ) ||
        request.messages.some((m) => m.role === "tool" && String(m.content).includes("failed"))
      ) {
        yield { type: "text", delta: "已接续原任务" };
        yield { type: "finish", reason: "stop" };
      } else {
        yield {
          type: "tool-call",
          id: "ask-1",
          name: options.name ?? "ask_user",
          arguments: options.spec ?? form,
        };
        if (options.batch) yield { type: "tool-call", id: "later", name: "danger", arguments: {} };
        yield { type: "finish", reason: "tool_calls", toolCallsPresent: true };
      }
    },
  };
  const supervisor = await AgentSupervisor.open(db);
  const workflow = new AgentWorkflow({
    database: db,
    supervisor,
    loadProviderProfile: async () => profile,
    createProvider: () => model,
    tools: registry.definitions(),
    onRunTerminal: terminalNotification,
    dispatchTool: async (call, ctx) => {
      const result = await required(registry.get(call.name)).execute(call, {
        ...ctx,
        parentRunId: call.runId,
      });
      return { ok: true, ...result, outputTrust: "trusted-status" };
    },
  });
  const started = await workflow.start({
    prompt: "collect parameters",
    target,
  });
  await workflow.waitForIdle(started.run.id);
  const snapshot = required(await workflow.getSnapshot(started.run.id));
  const message = snapshot.messages.find((m) => m.userInput);
  return { db, workflow, started, snapshot, message, requests, dangerous, terminalNotification };
}
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("fixture required value missing");
  return value;
}
function requestMessage(m: CanonicalMessage | undefined) {
  if (!m?.userInput) throw new Error("no input request");
  return { ...m, userInput: m.userInput };
}
describe("durable user input", () => {
  it("ends the run after an input request, rejects later batch calls and resumes the same task once", async () => {
    const h = await harness({ batch: true }),
      m = requestMessage(h.message),
      input = m.userInput;
    expect(h.snapshot.run.status).toBe("completed");
    expect(h.requests).toHaveLength(1);
    expect(h.dangerous).not.toHaveBeenCalled();
    expect(h.snapshot.messages.find((m) => m.toolResult?.name === "danger")?.content).toContain(
      "未派发",
    );
    expect(await h.db.conversationLeases.count()).toBe(0);
    const results = await Promise.allSettled(
      [0, 1].map(() =>
        h.workflow.respondToUserInput(
          h.started.run.id,
          m.id,
          input.revision,
          { type: "submit", values: { choice: "b" }, provided: [] },
          target,
        ),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const result = results.find((r) => r.status === "fulfilled");
    if (result?.status !== "fulfilled") throw new Error("missing resume");
    await h.workflow.waitForIdle(result.value.run.id);
    const resumed = required(await h.workflow.getSnapshot(result.value.run.id));
    expect(resumed.run.status).toBe("completed");
    expect(resumed.messages.filter((m) => m.role === "user").at(-1)?.taskCycleId).toBe(
      input.taskCycleId,
    );
    expect(JSON.stringify(h.requests.at(-1))).toContain("choice");
    expect(JSON.stringify(h.requests.at(-1))).toContain("b");
    expect(await h.db.runs.count()).toBe(2);
  });
  it("persists card drafts and tab actions without model calls, then reloads through a new workflow", async () => {
    const h = await harness({
      name: "render_ui",
      spec: {
        title: "卡片",
        fields: [{ id: "note", type: "text", label: "说明" }],
        tabs: [
          { id: "first", label: "第一页", content: "一" },
          { id: "second", label: "第二页", content: "二" },
        ],
        actions: [
          { id: "set", label: "使用输入", type: "set_text", source: "note" },
          { id: "cycle", label: "换一句", type: "cycle_text", texts: ["甲", "乙"] },
        ],
      },
    });
    const m = requestMessage(h.message);
    let revision = m.userInput.revision;
    for (const command of [
      { type: "draft", values: { note: "saved" } },
      { type: "tab", id: "second" },
      { type: "action", id: "set" },
      { type: "action", id: "cycle" },
    ] as const) {
      const s = await h.workflow.respondToUserInput(
        h.started.run.id,
        m.id,
        revision,
        command,
        target,
      );
      revision = requestMessage(s.messages.find((x) => x.id === m.id)).userInput.revision;
    }
    expect(h.requests).toHaveLength(1);
    const stored = requestMessage(await h.db.messages.get(m.id)).userInput;
    expect(stored.values).toEqual({ note: "saved" });
    expect(stored.activeTab).toBe("second");
    expect(stored.contents.second).toBe("甲");
    const reset = await h.workflow.respondToUserInput(
      h.started.run.id,
      m.id,
      revision,
      { type: "action", id: "set" },
      target,
    );
    expect(reset.messages.find((x) => x.id === m.id)?.userInput?.contents.second).toBe("saved");
    await expect(
      h.workflow.respondToUserInput(
        h.started.run.id,
        m.id,
        revision,
        { type: "tab", id: "first" },
        target,
      ),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  });
  it("rejects invalid answers without saving and preserves retry", async () => {
    const h = await harness(),
      m = requestMessage(h.message);
    await expect(
      h.workflow.respondToUserInput(
        h.started.run.id,
        m.id,
        0,
        { type: "submit", values: { choice: "bad" }, provided: [] },
        target,
      ),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    expect((await h.db.messages.get(m.id))?.userInput?.status).toBe("pending");
    expect(h.requests).toHaveLength(1);
  });
  it("resumes an admitted run after a lease-release failure without a second answer", async () => {
    const h = await harness(),
      m = requestMessage(h.message);
    const release = vi.spyOn(ConversationLeaseCoordinator.prototype, "release");
    release.mockRejectedValueOnce(new Error("injected release interruption"));
    await expect(
      h.workflow.respondToUserInput(
        h.started.run.id,
        m.id,
        0,
        { type: "submit", values: { choice: "a" }, provided: [] },
        target,
      ),
    ).rejects.toThrow("injected");
    release.mockRestore();
    const stored = (await h.db.messages.get(m.id))?.userInput;
    if (!stored?.resumedRunId) throw new Error("admission missing");
    expect((await h.db.runs.get(stored.resumedRunId))?.status).toBe("created");
    const resumed = await h.workflow.respondToUserInput(
      h.started.run.id,
      m.id,
      stored.revision,
      { type: "resume" },
      target,
    );
    await h.workflow.waitForIdle(resumed.run.id);
    expect((await h.workflow.getSnapshot(resumed.run.id))?.run.status).toBe("completed");
    expect(await h.db.runs.count()).toBe(2);
    expect((await h.db.messages.toArray()).filter((m) => m.role === "user")).toHaveLength(2);
  });
  it.each([true, false])(
    "recovers an interrupted input call with persisted request=%s without losing waiting state",
    async (persisted) => {
      const h = await harness(),
        m = requestMessage(h.message),
        input = m.userInput;
      const call = await h.db.toolCalls.get(input.id);
      h.terminalNotification.mockClear();
      if (!call) throw new Error("call missing");
      await h.db.runs.update(h.started.run.id, {
        status: "waiting_tool",
        activeToolCallId: call.id,
        activeToolCallIds: [call.id],
      });
      await h.db.toolCalls.update(call.id, { status: "dispatched" });
      await h.db.messages
        .where("conversationId")
        .equals(h.started.conversation.id)
        .filter((row) => row.role === "tool")
        .delete();
      if (!persisted) {
        await h.db.messages.delete(m.id);
      }
      const conversation = await h.db.conversations.get(h.started.conversation.id);
      if (!conversation) throw new Error("conversation missing");
      const saved = await h.db.messages.where("conversationId").equals(conversation.id).toArray();
      await h.db.conversations.update(conversation.id, {
        messageIds: conversation.messageIds.filter((id) => saved.some((m) => m.id === id)),
      });
      await h.workflow.recoverRun(h.started.run.id);
      await h.workflow.waitForIdle(h.started.run.id);
      const s = await h.workflow.getSnapshot(h.started.run.id);
      expect(s?.run.status).toBe("completed");
      expect(s?.messages.filter((m) => m.userInput)).toHaveLength(1);
      expect(s?.messages.find((m) => m.userInput)?.userInput?.status).toBe("pending");
      expect(s?.messages.find((m) => m.toolResult?.name === "ask_user")?.toolResult?.status).toBe(
        "completed",
      );
      expect(h.requests).toHaveLength(1);
      expect(await h.db.conversationLeases.count()).toBe(0);
      expect(h.terminalNotification).toHaveBeenCalledOnce();
    },
  );
  it.each(["cancel", "stop", "new task"])("expires pending components on %s", async (action) => {
    const h = await harness(),
      m = requestMessage(h.message);
    if (action === "cancel")
      await h.workflow.respondToUserInput(h.started.run.id, m.id, 0, { type: "cancel" }, target);
    else if (action === "stop")
      await h.workflow.stop(h.started.run.id, { kind: "user", code: "user-stop" });
    else {
      const s = await h.workflow.continueDraft(h.started.run.id, "replacement task", target);
      await h.workflow.waitForIdle(s.run.id);
    }
    expect((await h.db.messages.get(m.id))?.userInput?.status).toBe(
      action === "new task" ? "expired" : "cancelled",
    );
    await expect(
      h.workflow.respondToUserInput(
        h.started.run.id,
        m.id,
        0,
        { type: "submit", values: { choice: "a" }, provided: [] },
        target,
      ),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  });
  it("stores only password intent, rejects raw password drafts and stale document receipts", async () => {
    const h = await harness({
        spec: {
          title: "本地填写",
          fields: [
            {
              id: "secret",
              type: "password",
              label: "密码",
              required: true,
              target: { selector: "#password" },
            },
          ],
        },
      }),
      m = requestMessage(h.message);
    await expect(
      h.workflow.respondToUserInput(
        h.started.run.id,
        m.id,
        0,
        { type: "submit", values: { secret: "local-only" }, provided: ["secret"] },
        target,
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const s = await h.workflow.respondToUserInput(
      h.started.run.id,
      m.id,
      0,
      { type: "submit", values: {}, provided: ["secret"] },
      target,
    );
    expect(s.messages.find((x) => x.id === m.id)?.userInput?.status).toBe("filling");
    expect(h.requests).toHaveLength(1);
    await expect(
      h.workflow.respondToUserInput(
        h.started.run.id,
        m.id,
        1,
        { type: "filled", filled: ["secret"] },
        { ...target, documentId: "new-document" },
      ),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    const resumed = await h.workflow.respondToUserInput(
      h.started.run.id,
      m.id,
      1,
      { type: "filled", filled: ["secret"] },
      target,
    );
    await h.workflow.waitForIdle(resumed.run.id);
    expect(JSON.stringify(await h.db.messages.toArray())).not.toContain("local-only");
    const content = JSON.stringify(h.requests.at(-1));
    expect(content).toContain("provided");
    expect(content).toContain("filled");
  });
});
