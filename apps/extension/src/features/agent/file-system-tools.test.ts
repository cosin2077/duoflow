import "fake-indexeddb/auto";
import { estimateTextTokens } from "@duoflow/agent-core";
import {
  createId,
  type ToolCall,
  ToolCallSchema,
  ToolCapabilitySchema,
  toolDefinitionDigest,
} from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { ToolDispatcher } from "../tools/dispatcher";
import { GrantService } from "../tools/grants";
import { ToolRegistry } from "../tools/registry";
import { FileSystemService } from "./file-system";
import { registerFileSystemTool } from "./file-system-tools";

const databases: DuoFlowDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("registerFileSystemTool", () => {
  it("honors the model read-token limit through the registered tool", async () => {
    const database = new DuoFlowDatabase(`file-system-tools-read-budget-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const registry = registerFileSystemTool(new ToolRegistry(), service);
    const tool = registry.get("file_system");
    if (!tool) throw new Error("FileSystem tool was not registered");
    const context = {
      site: "https://files.example/",
      conversationId: "conversation-read-budget",
    };
    await service.execute(
      { action: "write", path: "notes/budget.txt", content: "中".repeat(100) },
      { workspaceId: "origin:https://files.example:conversation:conversation-read-budget" },
    );

    const result = await tool.execute(
      {
        id: "tool_read_budget",
        runId: "run_read_budget",
        arguments: { action: "read", path: "notes/budget.txt", maxOutputTokens: 16 },
      } as unknown as ToolCall,
      context,
    );

    const observation = JSON.parse(result.observation) as { content: string; complete: boolean };
    expect(estimateTextTokens(observation.content)).toBeLessThanOrEqual(16);
    expect(observation.complete).toBe(false);
  });

  it("accepts a bare nextCursor read continuation through the tool schema", async () => {
    const database = new DuoFlowDatabase(`file-system-tools-cursor-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const registry = registerFileSystemTool(new ToolRegistry(), service);
    const tool = registry.get("file_system");
    if (!tool) throw new Error("FileSystem tool was not registered");
    const context = {
      site: "https://files.example/",
      conversationId: "conversation-cursor-only",
    };
    const workspaceId = "origin:https://files.example:conversation:conversation-cursor-only";
    const content = `${"中".repeat(200)}${"tail".repeat(50)}`;
    const created = (await service.execute(
      { action: "write", path: "notes/cursor.txt", content },
      { workspaceId },
    )) as { file: { fileRef: string } };
    const first = JSON.parse(
      (
        await tool.execute(
          {
            id: "tool_read_cursor_first",
            runId: "run_read_cursor",
            arguments: {
              action: "read",
              fileRef: created.file.fileRef,
              maxOutputTokens: 32,
              maxBytes: 64,
            },
          } as unknown as ToolCall,
          context,
        )
      ).observation,
    ) as { content: string; complete: boolean; nextCursor: string | null };
    expect(first.complete).toBe(false);
    expect(first.nextCursor).toEqual(expect.any(String));

    // 续读只传 nextCursor（无 path/fileRef）：schema 与执行层都必须放行，直到读完整份正文。
    const pages = [first.content];
    let cursor = first.nextCursor;
    for (let index = 0; index < 40 && cursor; index += 1) {
      const page = JSON.parse(
        (
          await tool.execute(
            {
              id: `tool_read_cursor_page_${index}`,
              runId: "run_read_cursor",
              arguments: { action: "read", cursor, maxOutputTokens: 32, maxBytes: 64 },
            } as unknown as ToolCall,
            context,
          )
        ).observation,
      ) as { content: string; complete: boolean; nextCursor: string | null };
      pages.push(page.content);
      if (page.complete) break;
      cursor = page.nextCursor;
    }
    expect(pages.join("")).toBe(content);

    await expect(
      tool.execute(
        {
          id: "tool_read_cursor_invalid",
          runId: "run_read_cursor",
          arguments: { action: "read", cursor: "not-a-cursor" },
        } as unknown as ToolCall,
        context,
      ),
    ).rejects.toMatchObject({
      code: "INVALID_MESSAGE",
      message: expect.stringContaining("cursor_invalid"),
    });
  });

  it("shares a model-round FileSystem read budget across separate tool calls", async () => {
    const execute = vi.fn(async () => ({ ok: true, content: "x", complete: true }));
    const service = { execute } as unknown as FileSystemService;
    const tool = registerFileSystemTool(new ToolRegistry(), service).get("file_system");
    if (!tool) throw new Error("FileSystem tool was not registered");
    const budget = { remaining: 70, consumed: 0 };
    const context = {
      site: "https://files.example/",
      conversationId: "conversation-shared-budget",
      fileReadBudgetState: budget,
    };
    const call = (id: string) =>
      ({
        id,
        runId: "run-shared-budget",
        arguments: { action: "read", path: "notes.txt", maxOutputTokens: 8_000 },
      }) as unknown as ToolCall;

    const first = await tool.execute(call("tool-first-read"), context);
    expect(JSON.parse(first.observation)).toMatchObject({ ok: true, content: "x" });
    expect(budget.consumed).toBeGreaterThan(0);
    expect(budget.remaining).toBeLessThan(64);

    const second = await tool.execute(call("tool-second-read"), context);
    expect(JSON.parse(second.observation)).toMatchObject({
      ok: false,
      code: "file_read_budget_exceeded",
    });
    expect(execute).toHaveBeenCalledOnce();
  });

  it("keeps budget retries out of operationId idempotency so narrowing the token budget cannot conflict", async () => {
    const database = new DuoFlowDatabase(`file-system-tools-retry-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const tool = registerFileSystemTool(new ToolRegistry(), service).get("file_system");
    if (!tool) throw new Error("FileSystem tool was not registered");
    const conversationId = "conversation-retry-budget";
    const workspaceId = `origin:https://files.example:conversation:${conversationId}`;
    const context = {
      site: "https://files.example/",
      conversationId,
      // The workflow always seeds this; without it the budgeted retry never runs.
      fileReadBudgetState: { remaining: 8_000, consumed: 0 },
    };
    // Escaped-JSON payload: the read truncates the body to the token budget, but
    // the escaped serialization of the whole receipt still exceeds the
    // allocation, which makes the tool retry at a smaller maxOutputTokens.
    const nodes = Array.from({ length: 300 }, (_, index) => ({
      index,
      tag: "a",
      role: "link",
      name: `"link ${index}"`,
      href: `"https://files.example/path/${index}"`,
    }));
    await service.execute(
      {
        action: "write",
        path: "artifacts/tool-results/call_snapshot.json",
        content: JSON.stringify({ nodes }),
        mode: "create",
      },
      { workspaceId },
    );

    const result = await tool.execute(
      {
        id: "tool_retry_read",
        runId: "run_retry_read",
        arguments: { action: "read", path: "artifacts/tool-results/call_snapshot.json" },
      } as unknown as ToolCall,
      context,
    );

    expect(JSON.parse(result.observation)).toMatchObject({ content: expect.any(String) });
    // The first attempt keeps the call's own operationId, so a repeated dispatch
    // of the same call still finds that record instead of a conflict.
    expect(
      await database.fileSystemOperations.get([workspaceId, "tool:tool_retry_read"]),
    ).toBeDefined();
    // Retries carry no operationId at all: reads have no side effects, so every
    // retry must leave `fileSystemOperations` untouched rather than accumulate
    // one record per narrowing step.
    const records = await database.fileSystemOperations
      .where("workspaceId")
      .equals(workspaceId)
      .toArray();
    expect(records.map(({ operationId }) => operationId)).toEqual(["tool:tool_retry_read"]);
  });

  it("keeps the internal Base64 bridge out of the public schema and writes decoded bytes", async () => {
    const database = new DuoFlowDatabase(`file-system-tools-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const tool = registerFileSystemTool(new ToolRegistry(), service).get("file_system");
    if (!tool) throw new Error("FileSystem tool was not registered");

    expect(tool.definition.parameters).not.toHaveProperty("properties.contentBase64");
    expect(tool.definition.parameters).not.toHaveProperty("properties.contentBytes");
    expect(tool.definition.parameters).not.toHaveProperty("properties.operationId");
    const binaryArgs = {
      action: "write",
      path: "payload.bin",
      contentBase64: "AQID/w==",
      contentType: "application/octet-stream",
      mode: "create",
      operationId: "runtime-save-1",
    };
    await expect(
      tool.execute(
        {
          id: "tool_binary_write",
          arguments: binaryArgs,
        } as unknown as ToolCall,
        { site: "https://files.example/", conversationId: "conversation-binary" },
      ),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"bytes":4') });
    await tool.execute(
      { id: "tool_binary_write_retry", arguments: binaryArgs } as unknown as ToolCall,
      { site: "https://files.example/", conversationId: "conversation-binary" },
    );
    await expect(
      service.execute(
        { action: "info" },
        {
          workspaceId: "origin:https://files.example:conversation:conversation-binary",
        },
      ),
    ).resolves.toMatchObject({ entries: 1, versions: 1 });

    const file = await service.execute(
      { action: "read", path: "payload.bin" },
      { workspaceId: "origin:https://files.example:conversation:conversation-binary" },
    );
    expect(file).toMatchObject({ file: { encoding: "binary", bytes: 4 } });
  });

  it("classifies remove as an irreversible high-risk action instead of a reconcilable write", () => {
    const database = new DuoFlowDatabase(`file-system-capability-${crypto.randomUUID()}`);
    databases.push(database);
    const registry = registerFileSystemTool(new ToolRegistry(), new FileSystemService(database));
    const tool = registry.get("file_system");
    if (!tool?.classifyCapability) throw new Error("FileSystem classification is missing");
    const capabilityFor = (action: string) =>
      tool.classifyCapability?.({ arguments: { action } } as unknown as ToolCall);

    // Deleting a workspace file discards it with no retained version to roll back to, so it
    // must not share the reversible-write/reconcile capability used by write/append/edit.
    expect(capabilityFor("remove")).toMatchObject({
      effect: "external-write",
      risk: "high",
      replay: "never",
    });
    expect(capabilityFor("write")).toMatchObject({
      effect: "reversible-write",
      risk: "medium",
      replay: "reconcile",
    });
    expect(capabilityFor("append")).toMatchObject({ replay: "reconcile" });
    expect(capabilityFor("edit")).toMatchObject({ replay: "reconcile" });
    expect(capabilityFor("read")).toMatchObject({ effect: "read", replay: "safe" });
    // Every branch must survive the contract schema instead of relying on a cast.
    for (const action of ["info", "read", "write", "append", "edit", "remove", "search"]) {
      expect(() => ToolCapabilitySchema.parse(capabilityFor(action))).not.toThrow();
    }
    expect(capabilityFor("remove")).not.toHaveProperty("runtime");
  });

  it("accepts a private in-memory binary stream result without exposing it in the tool schema", async () => {
    const database = new DuoFlowDatabase(`file-system-stream-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const tool = registerFileSystemTool(new ToolRegistry(), service).get("file_system");
    if (!tool) throw new Error("FileSystem tool was not registered");
    const bytes = Uint8Array.from([0, 1, 2, 255]);

    await expect(
      tool.execute(
        {
          id: "tool_stream_write",
          arguments: {
            action: "write",
            path: "stream.bin",
            contentBytes: bytes,
            contentType: "application/octet-stream",
            mode: "create",
          },
        } as unknown as ToolCall,
        { site: "https://files.example/", conversationId: "conversation-stream" },
      ),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"bytes":4') });

    const result = await service.execute(
      { action: "read", path: "stream.bin" },
      { workspaceId: "origin:https://files.example:conversation:conversation-stream" },
    );
    expect(result).toMatchObject({ file: { encoding: "binary", bytes: 4 } });
  });

  it("dispatches approved hook stream bytes privately and still requires a write grant", async () => {
    const database = new DuoFlowDatabase(`file-system-dispatch-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const registry = registerFileSystemTool(new ToolRegistry(), service);
    const tool = registry.get("file_system");
    if (!tool) throw new Error("FileSystem tool was not registered");
    const storage: Record<string, unknown> = {};
    const grants = new GrantService({
      get: async (key) => ({ [key]: storage[key] }),
      set: async (items) => {
        Object.assign(storage, items);
      },
      remove: async (key) => {
        delete storage[key];
      },
    });
    const dispatcher = new ToolDispatcher(registry, grants);
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "file_system",
      arguments: { action: "write", path: "stream.bin", mode: "create" },
      capability: tool.definition.capability,
      definitionDigest: await toolDefinitionDigest(tool.definition),
      status: "approved",
      idempotencyKey: crypto.randomUUID(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const context = {
      mode: "guarded" as const,
      site: "https://files.example/",
      source: "runtime" as const,
      conversationId: "conversation-stream",
      lifecycleFileWrite: { contentBytes: Uint8Array.from([0, 1, 2, 255]), operationId: "save-1" },
    };
    expect(await dispatcher.dispatch(call, context)).toMatchObject({
      ok: false,
      error: { code: "APPROVAL_REQUIRED" },
    });
    const grant = await grants.issue({
      runId: call.runId,
      sitePattern: "https://files.example/*",
      capabilities: [call.name],
      definitionDigest: call.definitionDigest,
      toolCallId: call.id,
      ttlMs: 10_000,
      replayAllowed: false,
    });
    const approved = { ...call, approvalGrantId: grant.id };
    expect(await dispatcher.dispatch(approved, context)).toMatchObject({ ok: true });
    expect(
      await service.execute(
        { action: "read", path: "stream.bin" },
        {
          workspaceId: "origin:https://files.example:conversation:conversation-stream",
        },
      ),
    ).toMatchObject({ file: { encoding: "binary", bytes: 4 } });
    const forgedId = createId("tool");
    const forgedGrant = await grants.issue({
      runId: call.runId,
      sitePattern: "https://files.example/*",
      capabilities: [call.name],
      definitionDigest: call.definitionDigest,
      toolCallId: forgedId,
      ttlMs: 10_000,
      replayAllowed: false,
    });
    const forged = {
      ...approved,
      id: forgedId,
      approvalGrantId: forgedGrant.id,
      arguments: { ...approved.arguments, path: "forged.bin" },
    };
    expect(await dispatcher.dispatch(forged, { ...context, source: "user" })).toMatchObject({
      ok: false,
    });
    expect(
      await service.execute(
        { action: "info" },
        {
          workspaceId: "origin:https://files.example:conversation:conversation-stream",
        },
      ),
    ).toMatchObject({ entries: 1 });
    expect(
      await dispatcher.preflight(
        { ...call, arguments: { ...call.arguments, contentBase64: "AQID" } },
        context,
      ),
    ).toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
  });

  it("rejects shared data through file_system and directs callers to its dedicated tools", async () => {
    const database = new DuoFlowDatabase(`file-system-shared-data-${crypto.randomUUID()}`);
    databases.push(database);
    const tool = registerFileSystemTool(new ToolRegistry(), new FileSystemService(database)).get(
      "file_system",
    );
    if (!tool) throw new Error("FileSystem tool was not registered");
    expect(tool.definition.parameters.properties).toMatchObject({
      scope: { enum: ["conversation"] },
    });
    expect(tool.definition.parameters.properties).not.toHaveProperty("namespace");
    await expect(
      tool.execute(
        {
          id: "tool_shared_data",
          arguments: { action: "read", scope: "global", namespace: "global", key: "item" },
        } as unknown as ToolCall,
        {
          site: "https://files.example/article",
          conversationId: "conversation-global-json",
          surface: "agent",
        },
      ),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
  });

  it("lists same-origin workspaces and limits selected workspaces to reads", async () => {
    const database = new DuoFlowDatabase(`file-system-workspaces-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const tool = registerFileSystemTool(new ToolRegistry(), service).get("file_system");
    if (!tool) throw new Error("FileSystem tool was not registered");

    const currentWorkspace = "origin:https://files.example:conversation:conversation-current";
    const siblingWorkspace = "origin:https://files.example:conversation:conversation-sibling";
    const otherOriginWorkspace = "origin:https://other.example:conversation:conversation-private";
    await service.execute(
      { action: "write", path: "shared.txt", content: "same-origin content", mode: "create" },
      { workspaceId: siblingWorkspace, operationId: "seed-sibling" },
    );
    await service.execute(
      { action: "write", path: "private.txt", content: "other-origin content", mode: "create" },
      { workspaceId: otherOriginWorkspace, operationId: "seed-other-origin" },
    );

    const list = await tool.execute(
      {
        id: "tool_list_workspaces",
        arguments: { action: "workspaces", limit: 10 },
      } as unknown as ToolCall,
      { site: "https://files.example/article", conversationId: "conversation-current" },
    );
    expect(list.observation).not.toContain(currentWorkspace);
    expect(list.observation).toContain(siblingWorkspace);
    expect(list.observation).not.toContain(otherOriginWorkspace);

    const read = await tool.execute(
      {
        id: "tool_read_sibling_workspace",
        arguments: { action: "read", workspaceId: siblingWorkspace, path: "shared.txt" },
      } as unknown as ToolCall,
      { site: "https://files.example/article", conversationId: "conversation-current" },
    );
    expect(read.observation).toContain("same-origin content");

    await expect(
      tool.execute(
        {
          id: "tool_write_sibling_workspace",
          arguments: {
            action: "write",
            workspaceId: siblingWorkspace,
            path: "changed.txt",
            content: "denied",
          },
        } as unknown as ToolCall,
        { site: "https://files.example/article", conversationId: "conversation-current" },
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const crossOriginRead = await tool.execute(
      {
        id: "tool_read_other_origin_workspace",
        arguments: { action: "read", workspaceId: otherOriginWorkspace, path: "private.txt" },
      } as unknown as ToolCall,
      { site: "https://files.example/article", conversationId: "conversation-current" },
    );
    expect(crossOriginRead.observation).toContain("other-origin content");

    const sharedWrite = await tool.execute(
      {
        id: "tool_write_shared_workspace",
        arguments: {
          action: "write",
          workspaceId: "shared",
          path: "notes.md",
          content: "cross-site note",
        },
      } as unknown as ToolCall,
      { site: "https://files.example/article", conversationId: "conversation-current" },
    );
    expect(sharedWrite.observation).toContain("notes.md");
  });

  it("scales read token allocation up to MODEL_READ_MAX_TOKENS when maxChars exceeds default tokens", async () => {
    const database = new DuoFlowDatabase(`file-system-tools-max-chars-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const tool = registerFileSystemTool(new ToolRegistry(), service).get("file_system");
    if (!tool) throw new Error("file_system tool missing");

    const workspaceId = "origin:https://files.example:conversation:conversation-large-read";
    const payload = "双童吸管微创新案例分析。".repeat(750); // 9,000 CJK chars (> 6,000 default tokens, within 16,000 max)
    await service.execute(
      { action: "write", path: "paper.txt", content: payload, mode: "create" },
      { workspaceId, operationId: "seed-large-paper" },
    );

    const budget = { limit: 32_000, remaining: 32_000, consumed: 0 };
    const result = await tool.execute(
      {
        id: "tool_read_large_with_max_chars",
        arguments: { action: "read", path: "paper.txt", maxChars: 20_000 },
      } as unknown as ToolCall,
      {
        site: "https://files.example/article",
        conversationId: "conversation-large-read",
        fileReadBudgetState: budget,
      },
    );
    const parsed = JSON.parse(result.observation) as { content: string; complete: boolean };
    expect(parsed.complete).toBe(true);
    expect(parsed.content.length).toBe(payload.length);
  });

  it("tolerates maxChars on non-read actions and hoists range.maxChars on read", async () => {
    const database = new DuoFlowDatabase(`file-system-tools-norm-maxchars-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const tool = registerFileSystemTool(new ToolRegistry(), service).get("file_system");
    if (!tool) throw new Error("file_system tool missing");

    const context = {
      site: "https://files.example/article",
      conversationId: "conversation-norm-maxchars",
    };
    const workspaceId = "origin:https://files.example:conversation:conversation-norm-maxchars";
    await service.execute(
      {
        action: "write",
        path: "notes/demo.txt",
        content: "alpha beta gamma delta",
        mode: "create",
      },
      { workspaceId, operationId: "seed-norm" },
    );

    const searchResult = await tool.execute(
      {
        id: "tool_search_with_max_chars",
        arguments: { action: "search", query: "beta", maxChars: 2000 },
      } as unknown as ToolCall,
      context,
    );
    expect(JSON.parse(searchResult.observation)).toMatchObject({ ok: true });

    const listResult = await tool.execute(
      {
        id: "tool_list_with_max_chars",
        arguments: { action: "list", maxChars: 2000 },
      } as unknown as ToolCall,
      context,
    );
    expect(JSON.parse(listResult.observation)).toMatchObject({ ok: true });

    const rangeReadResult = await tool.execute(
      {
        id: "tool_read_range_max_chars",
        arguments: { action: "read", path: "notes/demo.txt", range: { maxChars: 5 } },
      } as unknown as ToolCall,
      context,
    );
    expect(JSON.parse(rangeReadResult.observation)).toMatchObject({
      content: "alpha",
      complete: false,
    });

    const snakeReadResult = await tool.execute(
      {
        id: "tool_read_snake_max_chars",
        arguments: { action: "read", path: "notes/demo.txt", max_chars: 5 },
      } as unknown as ToolCall,
      context,
    );
    expect(JSON.parse(snakeReadResult.observation)).toMatchObject({
      content: "alpha",
      complete: false,
    });
  });
});
