import "fake-indexeddb/auto";
import type { ToolCall } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { ToolRegistry } from "../tools/registry";
import { FileSystemService } from "./file-system";
import { registerFileSystemTool } from "./file-system-tools";
import { GlobalJsonFileSystem } from "./global-json";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("registerFileSystemTool", () => {
  it("keeps the internal Base64 bridge out of the public schema and writes decoded bytes", async () => {
    const database = new WebAssistDatabase(`file-system-tools-${crypto.randomUUID()}`);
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

  it("accepts a private in-memory binary stream result without exposing it in the tool schema", async () => {
    const database = new WebAssistDatabase(`file-system-stream-${crypto.randomUUID()}`);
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

  it("routes global JSON actions through IndexedDB and marks writes as state changes", async () => {
    const database = new WebAssistDatabase(`global-json-tool-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new FileSystemService(database);
    const globalJson = new GlobalJsonFileSystem(database);
    const tool = registerFileSystemTool(new ToolRegistry(), service, globalJson).get("file_system");
    if (!tool) throw new Error("FileSystem tool was not registered");
    const call = {
      id: "tool_global_write",
      arguments: {
        scope: "global",
        action: "write",
        namespace: "global",
        key: "project.settings",
        value: '{"name":"extension"}',
      },
    } as unknown as ToolCall;

    await expect(
      tool.execute(call, {
        site: "https://files.example/article",
        conversationId: "conversation-global-json",
        surface: "agent",
      }),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"created":true') });
    expect(tool.classifyCapability?.(call)).toMatchObject({
      effect: "reversible-write",
      risk: "medium",
    });
    await expect(
      globalJson.execute(
        { action: "read", namespace: "global", key: "project.settings" },
        {
          site: "https://files.example/article",
          conversationId: "conversation-global-json",
          surface: "agent",
        },
      ),
    ).resolves.toMatchObject({ content: '{"name":"extension"}' });
  });

  it("lists same-origin workspaces and limits selected workspaces to reads", async () => {
    const database = new WebAssistDatabase(`file-system-workspaces-${crypto.randomUUID()}`);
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
    await expect(
      tool.execute(
        {
          id: "tool_read_other_origin_workspace",
          arguments: { action: "read", workspaceId: otherOriginWorkspace, path: "private.txt" },
        } as unknown as ToolCall,
        { site: "https://files.example/article", conversationId: "conversation-current" },
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("reports Tampermonkey GM legacy migration actions as platform-limited", async () => {
    const database = new WebAssistDatabase(`global-json-legacy-${crypto.randomUUID()}`);
    databases.push(database);
    const tool = registerFileSystemTool(
      new ToolRegistry(),
      new FileSystemService(database),
      new GlobalJsonFileSystem(database),
    ).get("file_system");
    if (!tool) throw new Error("FileSystem tool was not registered");

    for (const action of ["legacy_status", "resolve_legacy", "finalize_legacy"]) {
      const result = await tool.execute(
        { id: `tool_${action}`, arguments: { scope: "global", action } } as unknown as ToolCall,
        { site: "https://files.example/article", conversationId: "conversation-global-json" },
      );
      expect(result.observation).toContain('"code":"platform_limited"');
    }
    const legacyRead = await tool.execute(
      {
        id: "tool_legacy_read",
        arguments: {
          scope: "global",
          action: "read",
          namespace: "global",
          key: "old",
          source: "legacy",
        },
      } as unknown as ToolCall,
      { site: "https://files.example/article", conversationId: "conversation-global-json" },
    );
    expect(legacyRead.observation).toContain('"code":"platform_limited"');
  });
});
