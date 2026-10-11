import "fake-indexeddb/auto";
import { createId, ToolCallSchema, toolDefinitionDigest } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContentPageExecutor } from "../../content/executor";
import { WebAssistDatabase } from "../../platform/storage/database";
import { ToolDispatcher } from "../tools/dispatcher";
import { GrantService } from "../tools/grants";
import type { ToolRegistry } from "../tools/registry";
import { FileSystemService } from "./file-system";
import { createPageToolRegistry } from "./tools";

const databases: WebAssistDatabase[] = [];
const executors: ContentPageExecutor[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const executor of executors.splice(0)) executor.dispose();
  await Promise.all(databases.splice(0).map((db) => db.delete()));
});
const navigation = {
  navigateRun: async () => undefined,
  openRunTab: async () => undefined,
  goBack: async () => undefined,
  waitForDocument: async () => undefined,
};
const target = { tabId: 1, frameId: 0, documentId: "contract-doc", url: location.href };
const context = {
  site: location.href,
  target,
  conversationId: "contract-conversation",
  source: "user" as const,
  surface: "agent" as const,
};
async function callFor(registry: ToolRegistry, name: string, args: Record<string, unknown> = {}) {
  const definition = registry.get(name)?.definition;
  if (!definition) throw new Error(`missing ${name}`);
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
function setup(send?: Parameters<typeof createPageToolRegistry>[0]) {
  const db = new WebAssistDatabase(`page-contracts-${crypto.randomUUID()}`);
  databases.push(db);
  const files = new FileSystemService(db);
  const executor = new ContentPageExecutor(document, target.documentId);
  executors.push(executor);
  const registry = createPageToolRegistry(
    send ?? (async (_target, command) => executor.execute(command)),
    navigation,
    async () => true,
    undefined,
    files,
  );
  const grants = new GrantService({
    get: async () => ({}),
    set: async () => undefined,
    remove: async () => undefined,
  });
  return { registry, files, dispatcher: new ToolDispatcher(registry, grants) };
}

describe("page read contracts", () => {
  it("lets a main read-only Agent read its page and storage while blocking writes", async () => {
    document.body.innerHTML = "<main><p>主Agent可读正文</p></main>";
    const { registry, dispatcher } = setup();
    for (const name of ["page_snapshot", "get_page_text", "get_page_html", "storage"]) {
      const result = await dispatcher.dispatch(await callFor(registry, name), {
        ...context,
        mode: "read_only",
      });
      expect(result.ok, JSON.stringify(result)).toBe(true);
    }
    const pageRead = await dispatcher.dispatch(await callFor(registry, "get_page_text"), {
      ...context,
      mode: "read_only",
    });
    if (!pageRead.ok) throw new Error("page read failed");
    const snapshotRef = JSON.parse(pageRead.observation).snapshotRef;
    const resolution = await dispatcher.dispatch(
      await callFor(registry, "resolve_text", {
        snapshotRef,
        queries: [{ id: "quote", quote: { exact: "主Agent可读正文" } }],
      }),
      { ...context, mode: "read_only" },
    );
    expect(resolution.ok, JSON.stringify(resolution)).toBe(true);
    if (resolution.ok) expect(JSON.parse(resolution.observation).items[0].status).toBe("resolved");
    expect(
      await dispatcher.dispatch(
        await callFor(registry, "storage", { action: "set", key: "name", value: "x" }),
        { ...context, mode: "read_only" },
      ),
    ).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(
      await dispatcher.dispatch(
        await callFor(registry, "get_page_text", { output: { path: "page.txt" } }),
        { ...context, mode: "read_only" },
      ),
    ).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(
      await dispatcher.dispatch(await callFor(registry, "page_snapshot"), {
        ...context,
        mode: "read_only",
        source: "subagent",
        surface: "subagent",
      }),
    ).toMatchObject({ ok: false });
  });

  it("archives all pages at the original page size and forwards the commit lease", async () => {
    const text = "一二三四五六七八九十".repeat(5);
    document.body.innerHTML = `<main><p>${text}</p></main>`;
    const { registry, files } = setup();
    const tool = registry.get("get_page_text");
    if (!tool) throw new Error("missing page read");
    const result = await tool.execute(
      await callFor(registry, "get_page_text", { maxChars: 7, output: { path: "page.txt" } }),
      { ...context, verifyLease: async () => true, verifyWriteLease: async () => true },
    );
    const saved = JSON.parse(result.observation);
    expect(saved.output).toMatchObject({
      complete: true,
      paginationComplete: true,
      coverageComplete: true,
    });
    expect(
      await files.execute(
        { action: "read", fileRef: saved.output.file.fileRef },
        {
          workspaceId: `origin:${location.origin}:conversation:${context.conversationId}`,
          ownerConvId: context.conversationId,
        },
      ),
    ).toMatchObject({ content: text });
    await expect(
      tool.execute(await callFor(registry, "get_page_text", { output: { path: "blocked.txt" } }), {
        ...context,
        verifyLease: async () => true,
        verifyWriteLease: async () => false,
      }),
    ).rejects.toMatchObject({ code: "file_scope_denied" });
  });

  it.each(["cursor", "coverage", "failure"])("never marks a %s capture complete", async (kind) => {
    const send = vi.fn(async () =>
      kind === "failure"
        ? { ok: false, code: "stale_ref", error: "页面已变化" }
        : {
            ok: true,
            text: "正文",
            complete: kind !== "cursor",
            nextCursor: kind === "cursor" ? "same-cursor" : null,
            coverage: { complete: kind !== "coverage" },
          },
    );
    const { registry, files } = setup(send);
    const write = vi.spyOn(files, "execute");
    const tool = registry.get("get_page_text");
    if (!tool) throw new Error("missing page read");
    const result = JSON.parse(
      (
        await tool.execute(
          await callFor(registry, "get_page_text", { output: { path: "capture.txt" } }),
          context,
        )
      ).observation,
    );
    if (kind === "failure") {
      expect(write).not.toHaveBeenCalled();
      expect(result.output.saved).toBe(false);
    } else {
      expect(result.output.complete).toBe(false);
      expect(result.output.reason).toBe(
        kind === "cursor" ? "pagination_cursor_repeated" : "coverage_incomplete",
      );
    }
    if (kind === "cursor") expect(send).toHaveBeenCalledTimes(2);
  });

  it("releases a waiting timer immediately when cancelled", async () => {
    vi.useFakeTimers();
    const { registry } = setup();
    const controller = new AbortController();
    const tool = registry.get("wait");
    if (!tool) throw new Error("missing wait");
    const initialTimers = vi.getTimerCount();
    const result = tool.execute(await callFor(registry, "wait", { ms: 30000 }), {
      ...context,
      signal: controller.signal,
    });
    const assertion = expect(result).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await assertion;
    expect(vi.getTimerCount()).toBe(initialTimers);
  });
});
