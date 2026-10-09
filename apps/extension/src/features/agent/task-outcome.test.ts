import "fake-indexeddb/auto";
import { AgentSessionSnapshotSchema, createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { FileSystemService } from "./file-system";
import { TaskOutcomeService } from "./task-outcome";
import { SkillExecutionSchema, skillExecutionPrefix } from "./skill-execution";

const databases: WebAssistDatabase[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});
function setup() {
  const database = new WebAssistDatabase(`task-outcome-${crypto.randomUUID()}`);
  databases.push(database);
  const files = new FileSystemService(database);
  const conversationId = createId("conversation"),
    taskCycleId = createId("message");
  const snapshot = AgentSessionSnapshotSchema.parse({
    run: {
      id: createId("run"),
      sessionId: createId("session"),
      conversationId,
      status: "completed",
      mode: "guarded",
      target: {
        tabId: 1,
        frameId: 0,
        documentId: "logical",
        chromeDocumentId: "physical",
        url: "https://outcome.test/page",
      },
      createdAt: 1,
      updatedAt: 2,
      revision: 1,
      eventSequence: 1,
    },
    conversation: {
      id: conversationId,
      title: "验收",
      messageIds: [taskCycleId],
      createdAt: 1,
      updatedAt: 2,
      revision: 1,
    },
    messages: [
      {
        id: taskCycleId,
        conversationId,
        role: "user",
        taskCycleId,
        content: "完成任务",
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  });
  const readPage = vi.fn(async () => ({
    text: "actual page",
    complete: true,
    documentId: "physical",
  }));
  const readPrompt = vi.fn(async () => "actual prompt");
  const service = new TaskOutcomeService({ database, files, readPage, readPrompt });
  return {
    database,
    files,
    snapshot,
    service,
    readPage,
    readPrompt,
    workspaceId: `origin:https://outcome.test:conversation:${conversationId}`,
  };
}
describe("independent task outcomes", () => {
  it("links loaded skill version and input scope to an independent evaluation of the exact run", async () => {
    const h = setup(),
      taskCycleId = h.snapshot.messages[0]?.id;
    if (!taskCycleId) throw Error("task missing");
    const receipt = SkillExecutionSchema.parse({
      runId: h.snapshot.run.id,
      conversationId: h.snapshot.conversation.id,
      taskCycleId,
      origin: "https://outcome.test",
      callId: "skill-call",
      name: "check_page",
      scope: "global",
      version: 2,
      guideSha256: "0".repeat(64),
      inputKeys: ["term"],
      observedAt: 1,
      stage: "guide-loaded",
    });
    await h.database.globalState.put({
      key: `${skillExecutionPrefix(receipt.conversationId, taskCycleId)}${receipt.callId}`,
      value: receipt,
      updatedAt: 1,
    });
    await h.service.configure(h.snapshot, [{ kind: "page_text", text: "success" }]);
    const outcome = await h.service.evaluate(h.snapshot);
    expect(outcome.status).toBe("fail");
    expect(outcome.skillExecutions).toEqual([receipt]);
    expect(outcome.checks[0]?.source).toBe("page");
  });
  it("binds a pending same-task evaluation to its own run before reading evidence", async () => {
    const h = setup();
    await h.service.configure(h.snapshot, [{ kind: "page_text", text: "actual" }]);
    await h.service.evaluate(h.snapshot);
    const pending = Promise.withResolvers<{
      text: string;
      complete: boolean;
      documentId: string;
    }>();
    h.readPage.mockReturnValueOnce(pending.promise);
    const next = AgentSessionSnapshotSchema.parse({
      ...h.snapshot,
      run: { ...h.snapshot.run, id: createId("run") },
    });
    const checking = h.service.evaluate(next);
    await vi.waitFor(() => expect(h.readPage).toHaveBeenCalledTimes(2));
    expect(await h.service.get(next)).toMatchObject({
      runId: next.run.id,
      status: "unknown",
      reason: "正在独立核验",
    });
    pending.resolve({ text: "actual", complete: true, documentId: "physical" });
    await checking;
  });
  it("keeps timed-out prompt hashing unknown even when the digest arrives later", async () => {
    const h = setup(),
      pending = Promise.withResolvers<ArrayBuffer>(),
      controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    const hash = vi.spyOn(crypto.subtle, "digest").mockReturnValueOnce(pending.promise);
    await h.service.configure(h.snapshot, [
      { kind: "system_prompt_sha256", scope: "global", sha256: "0".repeat(64) },
    ]);
    const checking = h.service.evaluate(h.snapshot);
    await vi.waitFor(() => expect(hash).toHaveBeenCalled());
    controller.abort();
    expect((await checking).status).toBe("unknown");
    pending.resolve(new Uint8Array(32).buffer);
    await Promise.resolve();
    expect((await h.service.get(h.snapshot))?.status).toBe("unknown");
  });
  it("does not let an older evaluation overwrite a newer result across service instances", async () => {
    const h = setup(),
      pending = Promise.withResolvers<{ text: string; complete: boolean; documentId: string }>();
    h.readPage.mockReturnValueOnce(pending.promise);
    await h.service.configure(h.snapshot, [{ kind: "page_text", text: "success" }]);
    const first = h.service.evaluate(h.snapshot);
    await vi.waitFor(() => expect(h.readPage).toHaveBeenCalled());
    const second = new TaskOutcomeService({
      database: h.database,
      files: h.files,
      readPage: h.readPage,
      readPrompt: h.readPrompt,
    });
    expect((await second.evaluate(h.snapshot)).status).toBe("fail");
    pending.resolve({ text: "success", complete: true, documentId: "physical" });
    await expect(first).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect((await h.service.get(h.snapshot))?.status).toBe("fail");
  });
  it("keeps a completed Run unknown without declared conditions", async () => {
    const h = setup();
    expect(await h.service.evaluate(h.snapshot)).toMatchObject({
      status: "unknown",
      reason: "未指定验收条件",
      runtimeStatus: "completed",
    });
    expect(h.readPage).not.toHaveBeenCalled();
  });
  it("uses actual page evidence rather than a completed Run or model claim", async () => {
    const h = setup();
    await h.service.configure(h.snapshot, [{ kind: "page_text", text: "success" }]);
    expect(await h.service.evaluate(h.snapshot)).toMatchObject({
      status: "fail",
      checks: [{ status: "fail", source: "page" }],
    });
    h.readPage.mockResolvedValueOnce({ text: "success", complete: true, documentId: "physical" });
    expect(await h.service.evaluate(h.snapshot)).toMatchObject({
      status: "pass",
      checks: [{ status: "pass", evidence: { found: true } }],
    });
  });
  it("does not fail a missing text condition when the page read is incomplete", async () => {
    const h = setup();
    h.readPage.mockResolvedValueOnce({ text: "prefix", complete: false, documentId: "physical" });
    await h.service.configure(h.snapshot, [{ kind: "page_text", text: "below the budget" }]);
    expect((await h.service.evaluate(h.snapshot)).status).toBe("unknown");
  });
  it("checks complete persisted file bytes and reports corrupted evidence as unknown", async () => {
    const h = setup();
    const created = (await h.files.execute(
      { action: "write", path: "result.txt", content: "expected bytes" },
      { workspaceId: h.workspaceId },
    )) as { file: { contentHash: string } };
    await h.service.configure(h.snapshot, [
      { kind: "file_sha256", path: "result.txt", sha256: created.file.contentHash },
    ]);
    expect((await h.service.evaluate(h.snapshot)).status).toBe("pass");
    const chunk = await h.database.fileSystemChunks.toCollection().first();
    if (!chunk) throw Error("chunk missing");
    await h.database.fileSystemChunks.put({
      ...chunk,
      bytes: new TextEncoder().encode("corrupted").buffer,
    });
    expect((await h.service.evaluate(h.snapshot)).status).toBe("unknown");
  });
  it("confirms absence only for a real file_not_found result", async () => {
    const h = setup();
    await h.service.configure(h.snapshot, [{ kind: "file_absent", path: "missing.txt" }]);
    expect((await h.service.evaluate(h.snapshot)).status).toBe("pass");
    await h.files.execute(
      { action: "write", path: "missing.txt", content: "exists" },
      { workspaceId: h.workspaceId },
    );
    expect((await h.service.evaluate(h.snapshot)).status).toBe("fail");
  });
  it("never overwrites conditions changed while independent evidence is pending", async () => {
    const h = setup(),
      pending = Promise.withResolvers<{ text: string; complete: boolean; documentId: string }>();
    h.readPage.mockReturnValueOnce(pending.promise);
    await h.service.configure(h.snapshot, [{ kind: "page_text", text: "first" }]);
    const checking = h.service.evaluate(h.snapshot);
    await vi.waitFor(() => expect(h.readPage).toHaveBeenCalled());
    await h.service.configure(h.snapshot, [{ kind: "page_text", text: "second" }]);
    pending.resolve({ text: "first", complete: true, documentId: "physical" });
    await expect(checking).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect((await h.service.get(h.snapshot))?.criteria).toEqual([
      { kind: "page_text", text: "second" },
    ]);
  });
  it("preserves existing conditions when the target origin changes", async () => {
    const h = setup();
    await h.service.configure(h.snapshot, [{ kind: "page_text", text: "original" }]);
    const moved = AgentSessionSnapshotSchema.parse({
      ...h.snapshot,
      run: { ...h.snapshot.run, target: { ...h.snapshot.run.target, url: "https://other.test" } },
    });
    await expect(h.service.evaluate(moved)).rejects.toMatchObject({ code: "STALE_TARGET" });
    expect((await h.service.get(h.snapshot))?.criteria).toHaveLength(1);
  });
  it("settles timed-out evidence as unknown and ignores its late result", async () => {
    const h = setup(),
      pending = Promise.withResolvers<{ text: string; complete: boolean; documentId: string }>(),
      controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
    h.readPage.mockReturnValueOnce(pending.promise);
    await h.service.configure(h.snapshot, [{ kind: "page_text", text: "expected" }]);
    const checking = h.service.evaluate(h.snapshot);
    await vi.waitFor(() => expect(h.readPage).toHaveBeenCalled());
    controller.abort();
    expect((await checking).status).toBe("unknown");
    pending.resolve({ text: "expected", complete: true, documentId: "physical" });
    await Promise.resolve();
    expect((await h.service.get(h.snapshot))?.status).toBe("unknown");
  });
});
