import "fake-indexeddb/auto";
import {
  CanonicalMessageSchema,
  createId,
  SettingsSnapshotSchema,
  ToolCallSchema,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { readConversationArtifact } from "../artifacts/conversation-access";
import { createPortableBackup } from "../backup/export";
import { ToolDispatcher } from "../tools/dispatcher";
import { GrantService } from "../tools/grants";
import { ToolRegistry } from "../tools/registry";
import { FileSystemService } from "./file-system";
import { registerFileTools } from "./file-tools";
import { readModelPageResource } from "./model-input-readers";
import { registerModelProcessingTools } from "./model-tools";

const databases: WebAssistDatabase[] = [];
afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.delete()));
});
async function call(registry: ToolRegistry, name: string, args: Record<string, unknown>) {
  const definition = registry.get(name)?.definition;
  if (!definition) throw new Error("missing tool");
  return ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name,
    arguments: args,
    capability: definition.capability,
    definitionDigest: await toolDefinitionDigest(definition),
    status: "planned",
    idempotencyKey: crypto.randomUUID(),
    createdAt: 1,
    updatedAt: 1,
  });
}
describe("result delivery contracts", () => {
  it("allows owned generated artifacts but rejects another conversation's attachment", async () => {
    const db = new WebAssistDatabase(`artifact-scope-${crypto.randomUUID()}`);
    databases.push(db);
    const owner = createId("conversation"),
      other = createId("conversation"),
      id = createId("artifact");
    await db.messages.put(
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: owner,
        role: "tool",
        content: "image saved",
        artifactIds: [id],
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const get = vi.fn(async () => ({
      id,
      kind: "file" as const,
      mimeType: "image/png",
      blob: new Blob(["image"], { type: "image/png" }),
      size: 5,
      sha256: "a".repeat(64),
      createdAt: 1,
    }));
    await expect(readConversationArtifact(db, { get }, id, other)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(get).not.toHaveBeenCalled();
    expect(await readConversationArtifact(db, { get }, id, owner)).toMatchObject({ id });
  });

  it("accepts declared file ranges through dispatcher preflight", async () => {
    const registry = registerModelProcessingTools(new ToolRegistry(), undefined);
    expect(registry.get("llm_process")?.definition.parameters).not.toHaveProperty(
      "properties.headers.propertyNames",
    );
    const dispatcher = new ToolDispatcher(
      registry,
      new GrantService({
        get: async () => ({}),
        set: async () => undefined,
        remove: async () => undefined,
      }),
    );
    const planned = await call(registry, "llm_process", {
      instruction: "处理",
      items: [{ id: "a", input: [{ fileRef: "file", range: { startLine: 2, endLine: 3 } }] }],
      outputSchema: { type: "string" },
    });
    expect(
      await dispatcher.preflight(planned, { site: "https://example.test", mode: "guarded" }),
    ).toBeUndefined();
  });
  it("stores same-named PNG deliveries separately as actual bytes", async () => {
    const db = new WebAssistDatabase(`image-files-${crypto.randomUUID()}`);
    databases.push(db);
    const files = new FileSystemService(db);
    const create = vi.fn(async () => {
      throw new Error("must use FileSystem");
    });
    const registry = registerFileTools(new ToolRegistry(), { create }, async () => ({}), {
      cdp: {
        acquire: async () => {
          throw new Error("unused");
        },
      },
      fileSystem: files,
    });
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5HkAAAAASUVORK5CYII=";
    const tool = registry.get("create_file");
    if (!tool) throw new Error("missing file tool");
    const context = { site: "https://example.test", conversationId: "conv" };
    const a = JSON.parse(
      (
        await tool.execute(
          await call(registry, "create_file", {
            filename: "same.png",
            content: `data:image/png;base64,${png}`,
          }),
          context,
        )
      ).observation,
    );
    const b = JSON.parse(
      (
        await tool.execute(
          await call(registry, "create_file", { filename: "same.png", content: png }),
          context,
        )
      ).observation,
    );
    expect(a.file.path).not.toBe(b.file.path);
    const original = await files.readOriginal(
      { fileRef: a.fileRef },
      { workspaceId: "origin:https://example.test:conversation:conv", ownerConvId: "conv" },
    );
    expect(original.bytes).toEqual(Uint8Array.from(atob(png), (c) => c.charCodeAt(0)));
    expect(original.file.contentType).toBe("image/png");
  });
  it("reads every authorized page-resource segment and rejects incomplete/repeated cursors", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, text: "first", complete: false, nextCursor: "next" })
      .mockResolvedValueOnce({ ok: true, text: "second", complete: true, nextCursor: null });
    const context = {
      ownerConvId: "conv",
      target: { tabId: 1, frameId: 0, documentId: "doc", url: "https://example.test" },
      pageKey: "https://example.test",
    };
    expect(await readModelPageResource(send, "text_ref", context)).toBe("firstsecond");
    expect(send.mock.calls[1]?.[1]).toMatchObject({
      cursor: "next",
      authorizedResourceRefs: ["text_ref"],
    });
    expect(send.mock.calls[1]?.[1]).not.toHaveProperty("maxChars");
    const repeat = vi.fn(async () => ({
      ok: true,
      text: "part",
      complete: false,
      nextCursor: "same",
    }));
    await expect(readModelPageResource(repeat, "text_ref", context)).rejects.toMatchObject({
      code: "INVALID_MESSAGE",
    });
    expect(repeat).toHaveBeenCalledTimes(2);
  });
  it("keeps temporary model results out of portable backup", async () => {
    const db = new WebAssistDatabase(`model-backup-${crypto.randomUUID()}`);
    databases.push(db);
    await db.globalState.bulkPut([
      { key: "model-result-cache:v1:ref", value: { private: "temporary" }, updatedAt: 1 },
      { key: "project", value: "keep", updatedAt: 1 },
    ]);
    const backup = await createPortableBackup(
      db,
      SettingsSnapshotSchema.parse({ providers: { profiles: [] } }),
    );
    expect(backup.records.globalState.map((row) => row.key)).toEqual(["project"]);
  });
});
