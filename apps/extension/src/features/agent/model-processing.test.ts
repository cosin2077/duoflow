import type { ModelEvent, ModelProvider, ModelRequest } from "@web-assist/agent-core";
import { ProviderProfileSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { ModelProcessingService } from "./model-processing";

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
