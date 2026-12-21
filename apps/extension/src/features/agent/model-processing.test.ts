import "fake-indexeddb/auto";
import type { ModelEvent, ModelProvider, ModelRequest } from "@duoflow/agent-core";
import { ProviderProfileSchema } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { ModelProcessingService } from "./model-processing";
import { IndexedDbModelResultStore } from "./model-result-store";

const profile = ProviderProfileSchema.parse({
  id: "main",
  name: "Fixture",
  kind: "openai-compatible",
  baseUrl: "https://provider.example/v1",
  model: "fixture-model",
  translationModel: "helper-model",
  contextWindow: 100_000,
});
const stringSchema = { type: "string", maxLength: 100 } as const;

function providerFor(complete: (request: ModelRequest) => unknown): ModelProvider {
  return {
    profile,
    async *stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
      signal.throwIfAborted();
      yield { type: "text", delta: JSON.stringify(complete(request)) };
      yield { type: "usage", inputTokens: 3, outputTokens: 2, totalTokens: 5 };
      yield { type: "finish", reason: "stop" };
    },
  };
}

function service(
  complete: (request: ModelRequest) => unknown,
  overrides: Partial<ConstructorParameters<typeof ModelProcessingService>[0]> = {},
) {
  return new ModelProcessingService({
    loadProfile: async () => profile,
    createProvider: () => providerFor(complete),
    ...overrides,
  });
}

describe("ModelProcessingService", () => {
  it("reads PDF attachment refs without routing to page or workspace resources", async () => {
    const readUserPdf = vi.fn(async () => ({
      status: { state: "ready" as const, total: 1, readable: 1 },
      document: {
        url: "",
        title: "",
        totalPages: 1,
        extractedPages: 1,
        truncatedPages: false,
        outline: [],
        pages: [{ pageNumber: 1, text: "Project Orion" }],
        totalChars: 13,
        fetchedAt: 0,
      },
    }));
    const received: ModelRequest[] = [];
    const runner = service(
      (request) => {
        received.push(request);
        return { items: [{ id: "a", value: "ok" }] };
      },
      { readUserPdf },
    );
    const id = "artifact_00000000-0000-4000-8000-000000000001";
    for (const entry of [{ fileRef: id }, { ref: id }, { fileRef: `artifact:${id}` }]) {
      const params = {
        instruction: "extract",
        items: [{ id: "a", input: [entry] }],
        outputSchema: stringSchema,
      };
      expect(await runner.process(params, { ownerConvId: "one" })).toMatchObject({ ok: true });
      expect(JSON.stringify(received.at(-1)?.messages)).toContain("Project Orion");
      expect(
        await runner.process(params, { ownerConvId: "one", allowedFileRefs: [] }),
      ).toMatchObject({ ok: false, error: { code: "invalid_arguments" } });
    }
    expect(readUserPdf).toHaveBeenCalledTimes(3);
  });
  it("counts Chinese input in the same budget units as normal model requests", async () => {
    const createProvider = vi.fn(() => providerFor(() => "ok"));
    const runner = service(() => "ok", {
      loadProfile: async () => ({ ...profile, contextWindow: 1500 }),
      createProvider,
    });
    expect(
      await runner.process({
        instruction: "处理",
        execution: "independent",
        items: [{ id: "a", input: [{ text: "中".repeat(1200) }] }],
        outputSchema: stringSchema,
        maxOutputTokens: 512,
      }),
    ).toMatchObject({ ok: false, error: { code: "input_too_large" } });
    expect(createProvider).not.toHaveBeenCalled();
  });

  it("times out during input preparation and releases a lease that arrives later", async () => {
    let unlock: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const release = vi.fn();
    const readResource = vi.fn(async () => "data");
    const runner = service(() => "ok", {
      retainResource: async () => {
        await gate;
        return release;
      },
      readResource,
    });
    const result = await runner.process({
      instruction: "处理",
      timeoutSec: 0.01,
      items: [{ id: "a", input: [{ ref: "text_late" }] }],
      outputSchema: stringSchema,
    });
    expect(result).toMatchObject({
      ok: false,
      status: "cancelled",
      error: { code: "model_timeout" },
    });
    unlock();
    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect(readResource).not.toHaveBeenCalled();
  });

  it("aborts a stalled model request at its deadline and never writes a partial output file", async () => {
    const started = Promise.withResolvers<void>();
    let requestSignal: AbortSignal | undefined;
    const writeFileOutput = vi.fn(async () => ({}));
    const runner = new ModelProcessingService({
      loadProfile: async () => profile,
      createProvider: () => ({
        profile,
        async *stream(_request, signal) {
          requestSignal = signal;
          started.resolve();
          await new Promise<void>((_resolve, reject) => {
            const abort = () => reject(signal.reason);
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, { once: true });
          });
          yield { type: "text", delta: '"too late"' };
          yield { type: "finish", reason: "stop" };
        },
      }),
      writeFileOutput,
    });
    const pending = runner.process(
      {
        instruction: "处理输入",
        // 250ms, not 10ms: the deadline must expire after the stream has started but long before
        // any real progress. A 10ms budget lands inside process-setup scheduling noise on a loaded
        // builder, where the deadline fires before the generator is iterated and the test blocks
        // on `started` instead of exercising the stall path.
        timeoutSec: 0.25,
        items: [{ id: "a", input: [{ text: "等待模型" }] }],
        outputSchema: stringSchema,
        output: { path: "existing.json", mode: "replace", expectedRevision: "rev" },
      },
      { ownerConvId: "conv", documentId: "doc", pageKey: "https://example.test/" },
    );
    await started.promise;
    const result = await pending;

    expect(result).toMatchObject({
      ok: false,
      status: "cancelled",
      error: { code: "model_timeout" },
      counts: { cancelled: 1, completed: 0 },
    });
    expect(requestSignal?.aborted).toBe(true);
    expect(writeFileOutput).not.toHaveBeenCalled();
  });

  it("returns failure summaries without crashing or reporting success for failed items", async () => {
    const runner = service(() => 42);
    const result = await runner.process({
      instruction: "处理",
      execution: "independent",
      items: [{ id: "bad", input: [{ text: "x" }] }],
      outputSchema: stringSchema,
    });
    expect(result).toMatchObject({ ok: false, status: "failed", counts: { failed: 1 } });
    if (!result.resultRef) throw new Error("failed result ref missing");
    expect(await runner.readResult({ resultRef: result.resultRef })).toMatchObject({
      ok: true,
      items: [{ id: "bad", status: "failed", error: { code: "schema_invalid" } }],
    });
  });

  it("preserves item/field selection and preceding small items across fragment pages", async () => {
    const runner = service((request) =>
      String(request.messages[0]?.content).includes('"id":"a"')
        ? { public: "short", private: "omit" }
        : { public: "x".repeat(250), private: "omit" },
    );
    const result = await runner.process({
      instruction: "处理",
      execution: "independent",
      items: ["a", "b", "hidden"].map((id) => ({ id, input: [{ text: id }] })),
      outputSchema: {
        type: "object",
        properties: { public: { type: "string" }, private: { type: "string" } },
        additionalProperties: false,
      },
    });
    if (!result.resultRef) throw new Error("result missing");
    const pages: unknown[] = [];
    let page = await runner.readResult({
      resultRef: result.resultRef,
      itemIds: ["a", "b"],
      fields: ["public"],
      maxChars: 140,
    });
    for (let round = 0; round < 20 && page.ok; round++) {
      pages.push(...page.items);
      if (page.complete || !page.nextCursor) break;
      page = await runner.readResult({ cursor: page.nextCursor });
    }
    expect(page).toMatchObject({ ok: true, complete: true });
    const rows = pages as Array<{ id: string; value?: unknown; text?: string }>;
    expect(rows.find((item) => item.id === "a")).toMatchObject({ value: { public: "short" } });
    const fragments = rows
      .filter((item) => item.id === "b")
      .map((item) => item.text ?? "")
      .join("");
    expect(JSON.parse(fragments)).toEqual({ public: "x".repeat(250) });
    expect(JSON.stringify(rows)).not.toContain('"private"');
    expect(rows.some((item) => item.id === "hidden")).toBe(false);
    expect(JSON.stringify(result.items)).not.toContain("x".repeat(250));
    await expect(runner.readResult({ cursor: "cursor", maxChars: 8000 })).rejects.toThrow();
  });

  it("retains partial results across Worker recreation without writing the requested file after stop", async () => {
    const db = new DuoFlowDatabase(`model-result-cache-${crypto.randomUUID()}`);
    let now = 1000;
    const store = new IndexedDbModelResultStore(db, () => now);
    const controller = new AbortController();
    const writeFileOutput = vi.fn(async () => ({}));
    const context = { ownerConvId: "conv", documentId: "doc", pageKey: "https://example.test/" };
    try {
      const runner = service(() => "kept", {
        resultStorage: store,
        now: () => now,
        writeFileOutput,
        onProgress: () => controller.abort(),
      });
      const result = await runner.process(
        {
          instruction: "处理",
          execution: "independent",
          items: ["a", "b", "c"].map((id) => ({ id, input: [{ text: id }] })),
          outputSchema: stringSchema,
          output: { path: "existing.json", mode: "replace", expectedRevision: "rev" },
        },
        { ...context, signal: controller.signal },
      );
      expect(result).toMatchObject({ status: "cancelled" });
      expect(result.counts?.completed).toBeGreaterThan(0);
      expect(writeFileOutput).not.toHaveBeenCalled();
      if (!result.resultRef) throw new Error("partial result missing");
      const recreated = service(
        () => {
          throw new Error("read must not call provider");
        },
        { resultStorage: store, now: () => now },
      );
      const recovered = await recreated.readResult({ resultRef: result.resultRef }, context);
      expect(recovered).toMatchObject({ ok: true, complete: true });
      expect(JSON.stringify(recovered)).toContain("kept");
      expect(
        await recreated.readResult({ resultRef: result.resultRef }, { ownerConvId: "conv" }),
      ).toMatchObject({ ok: false, error: { code: "stale_ref" } });
      now += 31 * 60 * 1000;
      await expect(recreated.readRawResult(result.resultRef, context)).rejects.toMatchObject({
        code: "stale_ref",
      });
    } finally {
      await db.delete();
    }
  });

  it("rejects duplicate IDs, invalid file ranges and incomplete file sources before a model request", async () => {
    const createProvider = vi.fn(() => providerFor(() => "ok"));
    const runner = service(() => "ok", {
      createProvider,
      readFileSource: async () => ({ text: "truncated", complete: false }),
    });
    const base = { instruction: "处理", execution: "independent", outputSchema: stringSchema };
    expect(
      await runner.process({
        ...base,
        items: [
          { id: "a", input: [{ text: "x" }] },
          { id: "a", input: [{ text: "y" }] },
        ],
      }),
    ).toMatchObject({ ok: false, error: { code: "invalid_arguments" } });
    expect(
      await runner.process({
        ...base,
        items: [{ id: "a", input: [{ fileRef: "file", range: { startLine: 2, endLine: 1 } }] }],
      }),
    ).toMatchObject({ ok: false, error: { code: "invalid_arguments" } });
    expect(
      await runner.process({ ...base, items: [{ id: "a", input: [{ fileRef: "file" }] }] }),
    ).toMatchObject({ ok: false, error: { code: "file_scope_denied" } });
    expect(createProvider).not.toHaveBeenCalled();
  });

  it("在无工具模式下执行 joint，并保存不可信结果引用", async () => {
    const requests: ModelRequest[] = [];
    const runner = service((request) => {
      requests.push(request);
      return { items: [{ id: "a", value: "完成" }] };
    });
    const result = await runner.process(
      {
        instruction: "处理",
        items: [{ id: "a", input: [{ text: "原文" }] }],
        outputSchema: stringSchema,
      },
      { ownerConvId: "conv", documentId: "doc", pageKey: "https://example.test/" },
    );
    expect(requests[0]?.sessionId).toBe("conv");
    expect(result).toMatchObject({ ok: true, status: "completed", counts: { completed: 1 } });
    if (!result.ok) throw new Error("expected success");
    expect(result.resultRef).toMatch(/^model_result_/u);
    const page = await runner.readResult(
      { resultRef: result.resultRef },
      { ownerConvId: "conv", documentId: "doc", pageKey: "https://example.test/" },
    );
    expect(page).toMatchObject({ ok: true, complete: true });
    expect(JSON.stringify(page)).toContain("完成");
  });

  it("merges one-time LLM headers over provider headers without returning their values", async () => {
    const configured = ProviderProfileSchema.parse({
      ...profile,
      customHeaders: { "X-Provider": "provider-secret", "X-Version": "old" },
    });
    const createProvider = vi.fn(() => providerFor(() => ({ items: [{ id: "a", value: "ok" }] })));
    const runner = service(() => ({}), {
      loadProfile: async () => configured,
      createProvider,
    });

    const result = await runner.process({
      instruction: "process",
      headers: { "x-version": "request-secret", "X-Request": "temporary-secret" },
      items: [{ id: "a", input: [{ text: "input" }] }],
      outputSchema: stringSchema,
    });

    expect(createProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        customHeaders: {
          "X-Provider": "provider-secret",
          "x-version": "request-secret",
          "X-Request": "temporary-secret",
        },
      }),
    );
    expect(JSON.stringify(result)).not.toContain("provider-secret");
    expect(JSON.stringify(result)).not.toContain("request-secret");
    expect(JSON.stringify(result)).not.toContain("temporary-secret");
  });

  it("independent 最多并发两个且保留部分成功", async () => {
    let active = 0;
    let peak = 0;
    const runner = service((request) => {
      active += 1;
      peak = Math.max(peak, active);
      active -= 1;
      const match = /"id":"([^"]+)"/u.exec(String(request.messages.at(-1)?.content));
      return match?.[1] === "bad" ? 42 : "ok";
    });
    const result = await runner.process({
      instruction: "处理",
      execution: "independent",
      items: ["a", "b", "bad"].map((id) => ({ id, input: [{ text: id }] })),
      outputSchema: stringSchema,
    });
    expect(peak).toBeLessThanOrEqual(2);
    expect(result).toMatchObject({
      ok: true,
      status: "partial",
      counts: { completed: 2, failed: 1 },
    });
  });

  it("requestKey 按 owner 和规范输入幂等，跨 owner 拒绝读取", async () => {
    let calls = 0;
    const runner = service(() => {
      calls += 1;
      return "ok";
    });
    const input = {
      instruction: "处理",
      requestKey: "same",
      execution: "independent",
      items: [{ id: "a", input: [{ text: "原文" }] }],
      outputSchema: stringSchema,
    };
    const first = await runner.process(input, { ownerConvId: "one" });
    const second = await runner.process(input, { ownerConvId: "one" });
    expect(calls).toBe(1);
    expect(first).toMatchObject({ ok: true });
    if (!first.ok || !second.ok) throw new Error("expected success");
    expect(second.resultRef).toBe(first.resultRef);
    await expect(
      runner.readResult({ resultRef: first.resultRef }, { ownerConvId: "two" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "target_outside_context" } });
  });

  it("在请求前拒绝超出模型窗口的输入，并支持 JSON fragment 分页", async () => {
    let calls = 0;
    const runner = service(
      () => {
        calls += 1;
        return "x".repeat(200);
      },
      { loadProfile: async () => ({ ...profile, contextWindow: 16 }) },
    );
    const rejected = await runner.process({
      instruction: "x",
      items: [{ id: "a", input: [{ text: "y" }] }],
      outputSchema: stringSchema,
      maxOutputTokens: 8,
    });
    expect(rejected).toMatchObject({ ok: false, error: { code: "input_too_large" } });
    expect(calls).toBe(0);

    const paged = service(() => "z".repeat(50));
    const result = await paged.process({
      instruction: "x",
      execution: "independent",
      items: [{ id: "a", input: [{ text: "y" }] }],
      outputSchema: { type: "string", maxLength: 100 },
    });
    if (!result.ok) throw new Error("expected success");
    let page = await paged.readResult({ resultRef: result.resultRef, maxChars: 10 });
    expect(page).toMatchObject({ ok: true, complete: false });
    while (page.ok && !page.complete && page.nextCursor)
      page = await paged.readResult({ cursor: page.nextCursor });
    expect(page).toMatchObject({ ok: true, complete: true });
  });

  it("retains every referenced page resource until processing completes", async () => {
    const release = vi.fn();
    const retainResource = vi.fn(() => release);
    const runner = service(() => "ok", {
      retainResource,
      readResource: async (ref) => `内容:${ref}`,
    });
    const result = await runner.process(
      {
        instruction: "处理",
        execution: "independent",
        items: [{ id: "a", input: [{ ref: "text-1" }] }],
        context: [{ ref: "snapshot-1" }],
        outputSchema: stringSchema,
      },
      { ownerConvId: "conv", documentId: "doc", pageKey: "https://example.test/" },
    );
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(retainResource).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("读取 fileRef 并将完整模型结果写入 FileSystem 输出", async () => {
    const readFileSource = vi.fn(async (fileRef: string, range: unknown) => {
      expect(fileRef).toBe("file_ref");
      expect(range).toEqual({ startLine: 2, endLine: 3 });
      return { text: "第二行\n第三行", complete: true };
    });
    const writeFileOutput = vi.fn(
      async (path: string, content: string, mode: string, revision: string | undefined) => {
        expect(path).toBe("outputs/result.json");
        expect(mode).toBe("create");
        expect(revision).toBeUndefined();
        expect(content).toContain('"完成"');
        return { file: { path, revision: "revision_saved" } };
      },
    );
    const runner = service(() => "完成", { readFileSource, writeFileOutput });
    const result = await runner.process(
      {
        instruction: "处理",
        execution: "independent",
        items: [{ id: "a", input: [{ fileRef: "file_ref", range: { startLine: 2, endLine: 3 } }] }],
        outputSchema: stringSchema,
        output: { path: "outputs/result.json", mode: "create" },
      },
      { ownerConvId: "conv", site: "https://example.test/", allowedFileRefs: ["file_ref"] },
    );
    expect(result).toMatchObject({ ok: true, output: { file: { revision: "revision_saved" } } });
    expect(readFileSource).toHaveBeenCalledOnce();
    expect(writeFileOutput).toHaveBeenCalledOnce();
  });
});
