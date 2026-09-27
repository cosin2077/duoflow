import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolCall } from "@web-assist/contracts";
import { WebAssistDatabase } from "../../platform/storage/database";
import { ToolRegistry } from "../tools/registry";
import { FileSystemService } from "./file-system";
import { registerFileSystemTool } from "./file-system-tools";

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
      service.execute({ action: "info" }, {
        workspaceId: "origin:https://files.example:conversation:conversation-binary",
      }),
    ).resolves.toMatchObject({ entries: 1, versions: 1 });

    const file = await service.execute(
      { action: "read", path: "payload.bin" },
      { workspaceId: "origin:https://files.example:conversation:conversation-binary" },
    );
    expect(file).toMatchObject({ file: { encoding: "binary", bytes: 4 } });
  });
});
