import "fake-indexeddb/auto";
import { Blob as NodeBlob } from "node:buffer";
import { projectToolOutput } from "@duoflow/agent-core";
import { ArtifactIdSchema, isImageToolObservation } from "@duoflow/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { FileSystemService } from "../agent/file-system";
import { readBlobBytes } from "./blob-bytes";
import { ArtifactService } from "./service";
import { createToolResultNormalizer } from "./tool-result";

const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5HkAAAAASUVORK5CYII=",
  dataUrl = `data:image/png;base64,${png}`;
const databases: DuoFlowDatabase[] = [];
function setup() {
  const db = new DuoFlowDatabase(`tool-assets-${crypto.randomUUID()}`);
  databases.push(db);
  return { db, artifacts: new ArtifactService(db) };
}
beforeEach(() => vi.stubGlobal("Blob", NodeBlob));
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await Promise.all(databases.splice(0).map((db) => db.delete()));
});
const context = {
  site: "https://fixture.test",
  source: "user" as const,
  surface: "agent" as const,
};

describe("generated image delivery", () => {
  it("uses the same bounded image exception in isolated script transport", () => {
    const isolated = new Function(
      `return (${isImageToolObservation.toString()})`,
    )() as typeof isImageToolObservation;
    const image = JSON.stringify({
      ok: true,
      id: "callable",
      revision: 1,
      result: { resultType: "asset", dataUrl: `data:image/png;base64,${"A".repeat(300000)}` },
    });
    expect(isolated(image)).toBe(true);
    expect(isolated(JSON.stringify({ text: "A".repeat(300000) }))).toBe(false);
    expect(
      isolated(
        JSON.stringify({
          resultType: "asset",
          dataUrl: "data:text/plain,a",
          content: "A".repeat(300000),
        }),
      ),
    ).toBe(false);
    expect(
      isolated(
        JSON.stringify({
          resultType: "asset",
          dataUrl: `data:image/png;base64,${"A".repeat(21 * 1024 * 1024)}`,
        }),
      ),
    ).toBe(false);
  });
  it("delivers generic screenshots with coordinate metadata and transient model attachments", async () => {
    const { artifacts } = setup();
    const observation = JSON.stringify({
      resultType: "screenshot",
      dataUrl,
      hdUrl: dataUrl,
      thumbUrl: dataUrl,
      width: 1,
      height: 1,
      area: "element",
      coord_space: "element",
      coord_scale: 2,
      coord_scale_y: 3,
      origin_x: 10,
      origin_y: 20,
    });
    const delivered = await createToolResultNormalizer({ artifacts, fetch })(
      { observation },
      context,
    );
    expect(delivered.modelArtifactIds).toEqual(delivered.artifactIds);
    expect(JSON.parse(delivered.observation)).toMatchObject({
      resultType: "screenshot",
      coord_scale_y: 3,
      origin_x: 10,
      saved: true,
    });
    expect(delivered.observation).not.toContain(png);
    expect(
      projectToolOutput({ tool: "custom_screenshot", trust: "page", observation }),
    ).not.toContain(png);
    const interpreted = await createToolResultNormalizer({
      artifacts,
      fetch,
      shouldInterpretScreenshot: async () => true,
      interpretScreenshot: async () => "截图中有按钮",
    })({ observation }, context);
    expect(interpreted.modelArtifactIds).toEqual([]);
    expect(interpreted.observation).toContain("截图中有按钮");
  });
  it("keeps high-definition user preview separate from the image sent to the current model", async () => {
    const { db, artifacts } = setup();
    const highDefinitionUrl = `${dataUrl}#high-definition`;
    const fetchImage = vi.fn(fetch);
    const delivered = await createToolResultNormalizer({
      artifacts,
      fetch: fetchImage,
      shouldInterpretScreenshot: async () => false,
    })(
      {
        observation: JSON.stringify({
          resultType: "screenshot",
          dataUrl,
          hdUrl: highDefinitionUrl,
          width: 1,
          height: 1,
          area: "fullpage",
          coord_space: "fullpage",
          coord_scale: 2,
          coord_scale_y: 3,
        }),
      },
      context,
    );
    const displayId = delivered.artifactIds?.[0];
    const modelId = delivered.modelArtifactIds?.[0];
    if (!displayId || !modelId) throw new Error("screenshot artifacts were not retained");

    const display = await artifacts.get(ArtifactIdSchema.parse(displayId));
    const modelImage = await artifacts.get(ArtifactIdSchema.parse(modelId));
    expect(display).toMatchObject({ name: "hd-screenshot.png", kind: "screenshot" });
    expect(modelImage).toMatchObject({ name: "screenshot.png", kind: "screenshot" });
    expect(displayId).not.toBe(modelId);
    expect(JSON.parse(delivered.observation)).toMatchObject({
      resultType: "screenshot",
      artifactId: displayId,
      coord_space: "fullpage",
      coord_scale: 2,
      coord_scale_y: 3,
      saved: true,
    });
    expect(delivered.observation).not.toContain(png);
    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(await db.artifacts.count()).toBe(2);
  });
  it("discards a redundant base screenshot when the high-definition preview has a vision summary", async () => {
    const { db, artifacts } = setup();
    const result = await createToolResultNormalizer({
      artifacts,
      fetch: vi.fn(fetch),
      shouldInterpretScreenshot: async () => true,
      interpretScreenshot: async () => "高分辨率截图解读完成",
    })(
      {
        observation: JSON.stringify({
          resultType: "screenshot",
          dataUrl,
          hdUrl: `${dataUrl}#high-definition`,
          width: 1,
          height: 1,
          area: "viewport",
          coord_space: "viewport",
          coord_scale: 1,
        }),
      },
      context,
    );
    const artifactsAfterDelivery = await db.artifacts.toArray();

    expect(result.artifactIds).toEqual([expect.any(String)]);
    expect(result.modelArtifactIds).toEqual([]);
    expect(JSON.parse(result.observation)).toMatchObject({
      saved: true,
      visionSummary: "高分辨率截图解读完成",
    });
    expect(artifactsAfterDelivery).toHaveLength(1);
    expect(artifactsAfterDelivery[0]?.name).toBe("hd-screenshot.png");
  });
  it("retains the screenshot when no auxiliary vision model can describe it", async () => {
    const { db, artifacts } = setup();
    const result = await createToolResultNormalizer({
      artifacts,
      fetch,
      shouldInterpretScreenshot: async () => true,
      interpretScreenshot: async () => undefined,
    })(
      {
        observation: JSON.stringify({
          resultType: "screenshot",
          dataUrl,
          width: 1,
          height: 1,
          area: "viewport",
          coord_space: "viewport",
          coord_scale: 1,
        }),
      },
      context,
    );
    const screenshotId = result.artifactIds?.[0];

    expect(JSON.parse(result.observation)).toMatchObject({
      ok: true,
      saved: true,
      visionError: expect.stringContaining("未配置可用视觉模型"),
    });
    expect(result.modelArtifactIds).toEqual([screenshotId]);
    expect(screenshotId).toBeDefined();
    expect(await artifacts.get(ArtifactIdSchema.parse(screenshotId ?? ""))).toBeDefined();
    expect(await db.artifacts.count()).toBe(1);
  });
  it.each(["unavailable", "failed"] as const)(
    "keeps the base model image and HD preview when screenshot interpretation is %s",
    async (outcome) => {
      const { db, artifacts } = setup();
      const interpretScreenshot = vi.fn(async () => {
        if (outcome === "failed") throw new Error("vision offline");
        return undefined;
      });
      const result = await createToolResultNormalizer({
        artifacts,
        fetch,
        shouldInterpretScreenshot: async () => true,
        interpretScreenshot,
      })(
        {
          observation: JSON.stringify({
            resultType: "screenshot",
            dataUrl,
            hdUrl: `${dataUrl}#high-definition`,
            width: 1,
            height: 1,
            area: "viewport",
            coord_space: "viewport",
            coord_scale: 1,
          }),
        },
        context,
      );
      const displayId = result.artifactIds?.[0];
      const modelId = result.modelArtifactIds?.[0];
      const display = displayId
        ? await artifacts.get(ArtifactIdSchema.parse(displayId))
        : undefined;
      const modelImage = modelId ? await artifacts.get(ArtifactIdSchema.parse(modelId)) : undefined;

      expect(JSON.parse(result.observation)).toMatchObject({
        saved: true,
        artifactId: displayId,
        visionError: expect.stringContaining(
          outcome === "failed" ? "vision offline" : "未配置可用视觉模型",
        ),
      });
      expect(display).toMatchObject({ name: "hd-screenshot.png", kind: "screenshot" });
      expect(modelImage).toMatchObject({ name: "screenshot.png", kind: "screenshot" });
      expect(modelId).not.toBe(displayId);
      expect(await db.artifacts.count()).toBe(2);
      expect(interpretScreenshot).toHaveBeenCalledOnce();
    },
  );
  it.each(["eligibility", "interpretation"] as const)(
    "keeps the screenshot artifact when optional %s fails",
    async (failure) => {
      const { db, artifacts } = setup();
      const interpretScreenshot = vi.fn(async () => {
        throw new Error("vision offline");
      });
      const result = await createToolResultNormalizer({
        artifacts,
        fetch,
        shouldInterpretScreenshot: async () => {
          if (failure === "eligibility") throw new Error("vision policy unavailable");
          return true;
        },
        interpretScreenshot,
      })(
        {
          observation: JSON.stringify({
            resultType: "screenshot",
            dataUrl,
            width: 1,
            height: 1,
            area: "viewport",
            coord_space: "viewport",
            coord_scale: 1,
          }),
        },
        context,
      );
      const observation = JSON.parse(result.observation);
      const artifactId = result.artifactIds?.[0];

      expect(observation).toMatchObject({
        ok: true,
        resultType: "screenshot",
        saved: true,
        visionError: expect.stringContaining(
          failure === "eligibility" ? "vision policy unavailable" : "vision offline",
        ),
      });
      expect(result.modelArtifactIds).toEqual([artifactId]);
      expect(artifactId).toBeDefined();
      expect(await artifacts.get(ArtifactIdSchema.parse(artifactId))).toBeDefined();
      expect(await db.artifacts.count()).toBe(1);
      expect(interpretScreenshot).toHaveBeenCalledTimes(failure === "eligibility" ? 0 : 1);
    },
  );
  it("times out slow auxiliary screenshot interpretation at 45s while preserving the screenshot artifact", async () => {
    const { db, artifacts } = setup();
    const interpretScreenshot = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<string | undefined>((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("Vision aborted", "AbortError")),
            { once: true },
          );
        }),
    );
    const result = await createToolResultNormalizer({
      artifacts,
      fetch,
      shouldInterpretScreenshot: async () => true,
      interpretScreenshot,
      visionTimeoutMs: 25,
    })(
      {
        observation: JSON.stringify({
          resultType: "screenshot",
          dataUrl,
          width: 1,
          height: 1,
          area: "viewport",
          coord_space: "viewport",
          coord_scale: 1,
        }),
      },
      context,
    );
    const observation = JSON.parse(result.observation);
    const artifactId = result.artifactIds?.[0];

    expect(observation).toMatchObject({
      ok: true,
      resultType: "screenshot",
      saved: true,
      visionError: expect.stringContaining("辅助视觉模型分析超时（45s）"),
    });
    expect(result.modelArtifactIds).toEqual([artifactId]);
    expect(await db.artifacts.count()).toBe(1);
  });
  it("delivers a callable script receipt while preserving its identity and stripping nested pixels", async () => {
    const { artifacts } = setup();
    const observation = JSON.stringify({
      ok: true,
      id: "image-script",
      revision: 3,
      result: { resultType: "asset", dataUrl },
    });
    expect(
      projectToolOutput({ tool: "call_script", trust: "generated-data", observation }),
    ).not.toContain(png);
    const delivered = await createToolResultNormalizer({ artifacts, fetch })(
      { observation },
      context,
    );
    expect(JSON.parse(delivered.observation)).toMatchObject({
      ok: true,
      id: "image-script",
      revision: 3,
      result: { resultType: "asset", saved: true },
    });
    expect(delivered.artifactIds).toHaveLength(1);
    expect(delivered.observation).not.toContain(png);
  });
  it("stores actual image bytes for user preview/download and keeps them out of model context", async () => {
    const { db, artifacts } = setup();
    const fetchImage = vi.fn(fetch);
    const result = await createToolResultNormalizer({ artifacts, fetch: fetchImage })(
      {
        observation: JSON.stringify({
          ok: true,
          resultType: "asset",
          kind: "image",
          filename: "generated.png",
          dataUrl,
        }),
        modelArtifactIds: [],
      },
      context,
    );
    const id = result.artifactIds?.[0];
    expect(id).toBeDefined();
    if (!id) throw new Error("image artifact missing");
    const stored = await artifacts.get(ArtifactIdSchema.parse(id));
    expect(stored?.mimeType).toBe("image/png");
    if (!stored) throw new Error("image artifact not persisted");
    expect(new Uint8Array(await readBlobBytes(stored.blob))).toEqual(
      Uint8Array.from(atob(png), (character) => character.charCodeAt(0)),
    );
    expect(await db.artifacts.count()).toBe(1);
    expect(result.modelArtifactIds).toEqual([]);
    expect(result.observation).not.toContain(png);
    expect(
      projectToolOutput({
        tool: "generated_image",
        trust: "generated-data",
        observation: result.observation,
      }),
    ).toContain("contentOmitted");
    expect(
      projectToolOutput({
        tool: "raw_asset",
        trust: "generated-data",
        observation: JSON.stringify({
          resultType: "asset",
          dataUrl,
          content: png,
          previewDataUrl: dataUrl,
          url: "https://fixture.test/private-image",
        }),
      }),
    ).not.toContain(png);
  });
  it("rejects an HTTP image when the executor declared no connect origins", async () => {
    const { db, artifacts } = setup();
    const fetchImage = vi.fn<typeof fetch>(
      async () =>
        new Response(
          Uint8Array.from(atob(png), (character) => character.charCodeAt(0)),
          {
            headers: { "content-type": "image/png" },
          },
        ),
    );
    const normalize = createToolResultNormalizer({ artifacts, fetch: fetchImage });
    const probe = await normalize(
      {
        observation: JSON.stringify({
          resultType: "asset",
          url: "http://127.0.0.1:8787/remote/assist",
        }),
      },
      context,
    );
    expect(JSON.parse(probe.observation)).toMatchObject({
      ok: false,
      code: "asset_origin_not_allowed",
      error: expect.stringContaining("data: URL"),
    });
    expect(fetchImage).not.toHaveBeenCalled();
    // 未声明来源时 data: 仍然可用，否则离线图片交付会整体失效。
    const inline = await normalize(
      { observation: JSON.stringify({ resultType: "asset", dataUrl }) },
      context,
    );
    expect(JSON.parse(inline.observation)).toMatchObject({ ok: true, saved: true });
    expect(inline.artifactIds).toHaveLength(1);
    expect(await db.artifacts.count()).toBe(1);
  });
  it("imports an HTTP image when the tool explicitly granted all origins", async () => {
    // 回归：<all_urls> 工具过去靠"不注入来源"= 跳过校验来放行；显式 "all" 必须继续放行。
    const { artifacts } = setup();
    const fetchImage = vi.fn<typeof fetch>(
      async () =>
        new Response(
          Uint8Array.from(atob(png), (character) => character.charCodeAt(0)),
          {
            headers: { "content-type": "image/png" },
          },
        ),
    );
    const result = await createToolResultNormalizer({ artifacts, fetch: fetchImage })(
      {
        observation: JSON.stringify({
          resultType: "asset",
          url: "https://anywhere.test/image.png",
        }),
      },
      { ...context, assetConnectOrigins: "all" },
    );
    expect(result.artifactIds).toHaveLength(1);
    expect(JSON.parse(result.observation)).toMatchObject({ ok: true, saved: true });
    expect(fetchImage).toHaveBeenCalledWith(
      "https://anywhere.test/image.png",
      expect.objectContaining({ credentials: "omit", redirect: "error" }),
    );
  });
  it("imports an HTTP image without credentials or redirects and retains its bytes locally", async () => {
    const { artifacts } = setup();
    const fetchImage = vi.fn<typeof fetch>(
      async () =>
        new Response(
          Uint8Array.from(atob(png), (character) => character.charCodeAt(0)),
          { headers: { "content-type": "application/octet-stream" } },
        ),
    );
    const result = await createToolResultNormalizer({ artifacts, fetch: fetchImage })(
      {
        observation: JSON.stringify({ resultType: "asset", url: "https://fixture.test/image.png" }),
      },
      { ...context, assetConnectOrigins: ["https://fixture.test"] },
    );
    expect(result.artifactIds).toHaveLength(1);
    expect(fetchImage).toHaveBeenCalledWith(
      "https://fixture.test/image.png",
      expect.objectContaining({
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
      }),
    );
    expect(result.observation).not.toContain("https://fixture.test/image.png");
  });
  it("rejects invalid types and oversized responses before creating an artifact", async () => {
    const { db, artifacts } = setup();
    const fetchImage = vi.fn<typeof fetch>(
      async () =>
        new Response("oversized", {
          headers: { "content-type": "image/png", "content-length": String(16 * 1024 * 1024) },
        }),
    );
    const normalize = createToolResultNormalizer({ artifacts, fetch: fetchImage });
    const bad = await normalize(
      { observation: JSON.stringify({ resultType: "asset", kind: "audio", dataUrl }) },
      context,
    );
    expect(JSON.parse(bad.observation)).toMatchObject({ ok: false, retryRecommended: false });
    expect(fetchImage).not.toHaveBeenCalled();
    const foreign = await normalize(
      {
        observation: JSON.stringify({ resultType: "asset", url: "https://foreign.test/image.png" }),
      },
      { ...context, assetConnectOrigins: ["https://fixture.test"] },
    );
    expect(JSON.parse(foreign.observation)).toMatchObject({
      ok: false,
      code: "asset_origin_not_allowed",
    });
    expect(fetchImage).not.toHaveBeenCalled();
    const large = await normalize(
      {
        observation: JSON.stringify({ resultType: "asset", url: "https://fixture.test/large.png" }),
      },
      { ...context, assetConnectOrigins: ["https://fixture.test"] },
    );
    expect(JSON.parse(large.observation)).toMatchObject({ ok: false });
    expect(await db.artifacts.count()).toBe(0);
  });
  it("rejects invalid image sources, failed HTTP responses, and empty images without artifacts", async () => {
    const { db, artifacts } = setup();
    const fetchImage = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 503, headers: { "content-type": "image/png" } }),
    );
    const normalize = createToolResultNormalizer({ artifacts, fetch: fetchImage });

    for (const observation of [
      JSON.stringify({ resultType: "asset", dataUrl: "data:text/plain,not-an-image" }),
      JSON.stringify({ resultType: "asset", url: "ftp://fixture.test/image.png" }),
      JSON.stringify({ resultType: "asset", url: "https://user:pass@fixture.test/image.png" }),
    ]) {
      const result = await normalize({ observation }, context);
      expect(JSON.parse(result.observation)).toMatchObject({
        ok: false,
        code: "invalid_asset",
        retryRecommended: false,
      });
    }
    expect(fetchImage).not.toHaveBeenCalled();

    const failedHttp = await normalize(
      {
        observation: JSON.stringify({ resultType: "asset", url: "https://fixture.test/fail.png" }),
      },
      { ...context, assetConnectOrigins: ["https://fixture.test"] },
    );
    expect(JSON.parse(failedHttp.observation)).toMatchObject({ ok: false, code: "invalid_asset" });
    fetchImage.mockResolvedValueOnce(
      new Response(null, { status: 200, headers: { "content-type": "image/png" } }),
    );
    const empty = await normalize(
      {
        observation: JSON.stringify({ resultType: "asset", url: "https://fixture.test/empty.png" }),
      },
      { ...context, assetConnectOrigins: ["https://fixture.test"] },
    );
    expect(JSON.parse(empty.observation)).toMatchObject({ ok: false, code: "invalid_asset" });
    expect(fetchImage).toHaveBeenCalledTimes(2);
    expect(await db.artifacts.count()).toBe(0);
  });
  it.each([
    ["WebP", "image/webp", [82, 73, 70, 70, 0, 194, 160, 0, 87, 69, 66, 80]],
    ["AVIF", "image/avif", [0, 0, 0, 16, 102, 116, 121, 112, 97, 118, 105, 102, 0, 0, 0, 0]],
  ] as const)(
    "sniffs %s signatures by byte offsets rather than UTF-8 character positions",
    async (_name, mimeType, signature) => {
      const { db, artifacts } = setup();
      const bytes = Uint8Array.from(signature);
      const fetchImage = vi.fn<typeof fetch>(
        async () =>
          new Response(bytes, { headers: { "content-type": "application/octet-stream" } }),
      );
      const result = await createToolResultNormalizer({ artifacts, fetch: fetchImage })(
        {
          observation: JSON.stringify({ resultType: "asset", url: "https://fixture.test/image" }),
        },
        { ...context, assetConnectOrigins: ["https://fixture.test"] },
      );
      const artifactId = result.artifactIds?.[0];

      expect(JSON.parse(result.observation)).toMatchObject({ ok: true, saved: true });
      expect(artifactId).toBeDefined();
      expect(await artifacts.get(ArtifactIdSchema.parse(artifactId ?? ""))).toMatchObject({
        mimeType,
        size: bytes.byteLength,
      });
      expect(await db.artifacts.count()).toBe(1);
    },
  );
  it("rejects declared image content that is not a supported image", async () => {
    const { db, artifacts } = setup();
    const fetchImage = vi.fn<typeof fetch>(
      async () => new Response("not an image", { headers: { "content-type": "image/png" } }),
    );
    const result = await createToolResultNormalizer({ artifacts, fetch: fetchImage })(
      { observation: JSON.stringify({ resultType: "asset", dataUrl: "data:image/png,broken" }) },
      context,
    );

    expect(JSON.parse(result.observation)).toMatchObject({
      ok: false,
      code: "invalid_asset",
      retryRecommended: false,
    });
    expect(result.artifactIds).toEqual([]);
    expect(await db.artifacts.count()).toBe(0);
  });
  it("bounds an untrusted streamed image without a Content-Length", async () => {
    const { db, artifacts } = setup();
    const cancel = vi.fn();
    const chunk = new Uint8Array(4 * 1024 * 1024);
    let chunks = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (chunks === 4) {
            controller.close();
            return;
          }
          chunks += 1;
          controller.enqueue(chunk.slice());
        },
        cancel,
      },
      { highWaterMark: 0 },
    );
    const fetchImage = vi.fn<typeof fetch>(
      async () => new Response(body, { headers: { "content-type": "image/png" } }),
    );
    const result = await createToolResultNormalizer({ artifacts, fetch: fetchImage })(
      {
        observation: JSON.stringify({ resultType: "asset", url: "https://fixture.test/large.png" }),
      },
      { ...context, assetConnectOrigins: ["https://fixture.test"] },
    );

    expect(JSON.parse(result.observation)).toMatchObject({ ok: false, code: "invalid_asset" });
    expect(JSON.parse(result.observation).error).toContain("15MiB");
    expect(chunks).toBe(4);
    expect(cancel).toHaveBeenCalledOnce();
    expect(result.artifactIds).toEqual([]);
    expect(await db.artifacts.count()).toBe(0);
  });
  it("discards the base screenshot if its requested high-definition image cannot be imported", async () => {
    const { db, artifacts } = setup();
    const fetchImage = vi
      .fn<typeof fetch>(
        async () =>
          new Response(
            Uint8Array.from(atob(png), (character) => character.charCodeAt(0)),
            { headers: { "content-type": "image/png" } },
          ),
      )
      .mockResolvedValueOnce(
        new Response(
          Uint8Array.from(atob(png), (character) => character.charCodeAt(0)),
          { headers: { "content-type": "image/png" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response("HD unavailable", { status: 503, headers: { "content-type": "text/plain" } }),
      );
    const result = await createToolResultNormalizer({ artifacts, fetch: fetchImage })(
      {
        observation: JSON.stringify({
          resultType: "screenshot",
          dataUrl,
          hdUrl: `${dataUrl}#hd`,
          width: 1,
          height: 1,
          area: "viewport",
          coord_space: "viewport",
          coord_scale: 1,
        }),
      },
      context,
    );

    expect(JSON.parse(result.observation)).toMatchObject({
      ok: false,
      code: "invalid_asset",
      toolReturned: true,
      retryRecommended: false,
    });
    expect(result.artifactIds).toEqual([]);
    expect(await db.artifacts.count()).toBe(0);
    expect(fetchImage).toHaveBeenCalledTimes(2);
  });
  it("cancels an in-flight image read before persisting an artifact", async () => {
    const { db, artifacts } = setup();
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          started.resolve();
        },
        cancel,
      },
      { highWaterMark: 0 },
    );
    const fetchImage = vi.fn<typeof fetch>(
      async () => new Response(body, { headers: { "content-type": "image/png" } }),
    );
    const pending = createToolResultNormalizer({ artifacts, fetch: fetchImage })(
      {
        observation: JSON.stringify({ resultType: "asset", url: "https://fixture.test/slow.png" }),
      },
      { ...context, assetConnectOrigins: ["https://fixture.test"], signal: controller.signal },
    );
    const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await started.promise;
    controller.abort(new DOMException("Image import stopped", "AbortError"));
    await cancelled;

    expect(cancel).toHaveBeenCalledOnce();
    expect(await db.artifacts.count()).toBe(0);
  });
  it("keeps failed delivery distinct from rerunning the generating operation and honors cancellation", async () => {
    const { artifacts } = setup();
    vi.spyOn(artifacts, "create").mockRejectedValueOnce(new Error("storage unavailable"));
    const normalize = createToolResultNormalizer({ artifacts, fetch });
    const result = await normalize(
      { observation: JSON.stringify({ resultType: "asset", dataUrl }) },
      context,
    );
    expect(JSON.parse(result.observation)).toMatchObject({
      ok: false,
      code: "asset_delivery_failed",
      toolReturned: true,
      retryRecommended: false,
    });
    await expect(
      normalize(
        { observation: JSON.stringify({ resultType: "asset", dataUrl }) },
        { ...context, signal: AbortSignal.abort() },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("bounded ordinary tool results", () => {
  it("externalizes large plain results to a durable conversation fileRef", async () => {
    const { db, artifacts } = setup();
    const fileSystem = new FileSystemService(db);
    const conversationId = "conversation-tool-result";
    const observation = JSON.stringify({ ok: true, content: "x".repeat(12_000) });
    const budget = { remaining: 8_000, consumed: 0 };
    const result = await createToolResultNormalizer({ artifacts, fileSystem, fetch })(
      { observation },
      {
        ...context,
        conversationId,
        parentRunId: "run-tool-result",
        toolCallId: "provider-call-result",
        toolName: "var_load",
        fileReadBudgetState: budget,
      },
    );
    const receipt = JSON.parse(result.observation) as {
      resultType: string;
      fileRef: string;
      path: string;
      preview: string;
      bytes: number;
      saved: boolean;
      readHint: string;
    };

    expect(receipt).toMatchObject({
      resultType: "file",
      saved: true,
      path: "artifacts/tool-results/provider-call-result.json",
    });
    expect(receipt.fileRef).toBeTruthy();
    expect(receipt.bytes).toBeGreaterThan(12_000);
    // 预览预算提到 10 KiB / 2400 tokens：中等落盘结果靠预览即可直接用，不必再读回。
    expect(receipt.preview.length).toBeGreaterThan(5_000);
    expect(new TextEncoder().encode(receipt.preview).byteLength).toBeLessThanOrEqual(10 * 1024);
    expect(receipt.readHint).toContain("file_system read");
    expect(receipt.readHint).toContain("nextCursor");
    expect(result.observation.length).toBeLessThan(14_000);
    expect(budget.consumed).toBeGreaterThan(0);
    expect(budget.remaining).toBeLessThan(8_000);

    const restartedFileSystem = new FileSystemService(db);
    const stored = (await restartedFileSystem.execute(
      {
        action: "read",
        fileRef: receipt.fileRef,
        maxChars: 30_000,
        maxBytes: 2 * 1024 * 1024,
        maxOutputTokens: 8_000,
      },
      { workspaceId: `origin:https://fixture.test:conversation:${conversationId}` },
    )) as { content: string; complete: boolean };
    expect(stored.complete).toBe(true);
    expect(JSON.parse(stored.content)).toEqual(JSON.parse(observation));
    expect(stored.content).toContain("\n");
  });

  it("preserves nested data URLs in ordinary results and externalizes them when oversized", async () => {
    const { db, artifacts } = setup();
    const fileSystem = new FileSystemService(db);
    const normalize = createToolResultNormalizer({ artifacts, fileSystem, fetch });
    const smallObservation = JSON.stringify({
      ok: true,
      preview: { image: `data:image/png;base64,${"A".repeat(1_024)}` },
    });
    const small = await normalize({ observation: smallObservation }, context);

    expect(small.observation).toBe(smallObservation);

    const largeObservation = JSON.stringify({
      ok: true,
      preview: { image: `data:image/png;base64,${"B".repeat(16_000)}` },
    });
    const large = await normalize(
      { observation: largeObservation },
      {
        ...context,
        conversationId: "conversation-nested-data-url",
        parentRunId: "run-nested-data-url",
        toolCallId: "provider-call-nested-data-url",
        toolName: "web_extract",
      },
    );
    const receipt = JSON.parse(large.observation) as { fileRef: string; saved: boolean };

    expect(receipt).toMatchObject({
      fileRef: expect.any(String),
      saved: true,
      previewTruncated: true,
    });
    expect(large.observation).not.toContain("B".repeat(16_000));
    const stored = (await fileSystem.execute(
      {
        action: "read",
        fileRef: receipt.fileRef,
        maxChars: 30_000,
        maxBytes: 2 * 1024 * 1024,
        maxOutputTokens: 8_000,
      },
      { workspaceId: "origin:https://fixture.test:conversation:conversation-nested-data-url" },
    )) as { content: string; complete: boolean };
    expect(stored.complete).toBe(true);
    expect(JSON.parse(stored.content)).toEqual(JSON.parse(largeObservation));
  });

  it("keeps a successful durable fileRef when the shared round budget cannot carry a preview", async () => {
    const { db, artifacts } = setup();
    const fileSystem = new FileSystemService(db);
    const budget = { remaining: 64, consumed: 0 };
    const result = await createToolResultNormalizer({ artifacts, fileSystem, fetch })(
      { observation: JSON.stringify({ content: "x".repeat(12_000) }) },
      {
        ...context,
        conversationId: "conversation-small-budget",
        parentRunId: "run-small-budget",
        toolCallId: "provider-call-small-budget",
        toolName: "var_load",
        fileReadBudgetState: budget,
      },
    );
    const receipt = JSON.parse(result.observation);

    expect(receipt).toMatchObject({
      ok: true,
      resultType: "file",
      saved: true,
      fileRef: expect.any(String),
      preview: "",
      projectionBudgetExceeded: true,
    });
    expect(receipt.code).toBeUndefined();
    expect(receipt.retryRecommended).toBeUndefined();
    expect(budget.remaining).toBe(0);
    expect(budget.consumed).toBe(64);
  });

  it("does not externalize sensitive results and caps oversized inline observations", async () => {
    const { artifacts } = setup();
    const execute = vi.fn(async () => ({ file: { fileRef: "should-not-be-used" } }));
    const fileSystem = { execute } as unknown as FileSystemService;
    const secret = "fixture-output-private-canary";
    const observation = JSON.stringify({ password: secret, content: "x".repeat(220_000) });

    const result = await createToolResultNormalizer({ artifacts, fileSystem, fetch })(
      { observation },
      {
        ...context,
        conversationId: "conversation-sensitive-result",
        parentRunId: "run-sensitive-result",
        toolCallId: "provider-call-sensitive",
        toolName: "var_load",
      },
    );

    expect(execute).not.toHaveBeenCalled();
    expect(result.observation).toHaveLength(200_000 + "\n…(结果已截断)".length);
    expect(result.observation).toContain(secret);
    expect(result.observation.endsWith("…(结果已截断)")).toBe(true);
  });

  it("keeps existing file references while removing duplicated file bodies from history", async () => {
    const { artifacts } = setup();
    const observation = JSON.stringify({
      ok: true,
      resultType: "file",
      filename: "report.json",
      fileRef: "file_ref_existing",
      path: "reports/report.json",
      revision: "revision_1",
      contentType: "application/json",
      content: "x".repeat(20_000),
      preview: '{"ok":true}',
    });
    const result = await createToolResultNormalizer({ artifacts, fetch })(
      { observation },
      { ...context, toolName: "file_system", toolAction: "write" },
    );
    const projected = JSON.parse(result.observation);

    expect(projected).toMatchObject({
      resultType: "file",
      fileRef: "file_ref_existing",
      path: "reports/report.json",
      saved: true,
      preview: '{"ok":true}',
    });
    expect(projected.content).toBeUndefined();
    expect(result.observation).not.toContain("x".repeat(1_000));
  });

  it("preserves a saved file result when the shared round budget cannot carry its projection", async () => {
    const { artifacts } = setup();
    const budget = { remaining: 0, consumed: 8_000 };
    const observation = JSON.stringify({
      ok: true,
      resultType: "file",
      filename: "report.json",
      fileRef: "file_ref_saved_result",
      path: "reports/report.json",
      revision: "revision_saved_result",
      contentType: "application/json",
      bytes: 20_000,
      saved: true,
      content: "x".repeat(20_000),
      preview: "x".repeat(1_000),
    });
    const result = await createToolResultNormalizer({ artifacts, fetch })(
      { observation },
      {
        ...context,
        toolName: "create_file",
        fileReadBudgetState: budget,
      },
    );
    const projected = JSON.parse(result.observation);

    expect(projected).toMatchObject({
      ok: true,
      resultType: "file",
      saved: true,
      fileRef: "file_ref_saved_result",
      preview: "",
      previewTruncated: true,
      projectionBudgetExceeded: true,
      projectionAvailableTokens: 0,
    });
    expect(projected.code).toBeUndefined();
    expect(projected.retryRecommended).toBeUndefined();
    expect(budget).toEqual({ remaining: 0, consumed: 8_000 });
  });

  it("keeps a bounded saved:false receipt when automatic externalization fails", async () => {
    const { artifacts } = setup();
    const fileSystem = {
      execute: vi.fn(async () => {
        throw new Error("synthetic storage failure".repeat(500));
      }),
    } as unknown as FileSystemService;
    const budget = { remaining: 64, consumed: 0 };
    const observation = JSON.stringify({ ok: true, content: "x".repeat(12_000) });

    const result = await createToolResultNormalizer({ artifacts, fileSystem, fetch })(
      { observation },
      {
        ...context,
        conversationId: "conversation-result-failure",
        parentRunId: "run-result-failure",
        toolCallId: "provider-call-failure",
        toolName: "var_load",
        fileReadBudgetState: budget,
      },
    );
    const receipt = JSON.parse(result.observation);

    expect(receipt).toMatchObject({
      ok: false,
      code: "file_projection_budget_exceeded",
      resultType: "file",
      saved: false,
      previewTruncated: true,
      projectionBudgetExceeded: true,
      projectionAvailableTokens: 64,
      retryRecommended: false,
    });
    expect(receipt.storageError).toHaveLength(512);
    expect(budget).toEqual({ remaining: 0, consumed: 64 });
    expect(result.observation.length).toBeLessThan(5_000);
    expect(result.observation).not.toContain("x".repeat(2_000));
  });

  it("does not pass through an invalid inline media payload as ordinary tool data", async () => {
    const { artifacts } = setup();
    const observation = JSON.stringify({
      resultType: "asset",
      kind: "image",
      dataUrl: `data:image/png;base64,${"A".repeat(16_000)}`,
    });
    const result = await createToolResultNormalizer({ artifacts, fetch })({ observation }, context);

    expect(JSON.parse(result.observation)).toMatchObject({
      ok: false,
      code: "invalid_asset",
      retryRecommended: false,
    });
    expect(result.observation).not.toContain("data:image/");
  });

  it("externalizes medium-large (>12 KiB) non-file tool outputs at entry time with bounded preview", async () => {
    const { db, artifacts } = setup();
    const fileSystem = new FileSystemService(db);
    const observation = JSON.stringify({
      ok: true,
      items: Array.from({ length: 120 }, (_, index) => ({
        id: index,
        text: `entry-${index}-${"a".repeat(90)}`,
      })),
    });
    expect(new TextEncoder().encode(observation).byteLength).toBeGreaterThan(12 * 1024);
    expect(new TextEncoder().encode(observation).byteLength).toBeLessThan(16 * 1024);

    const result = await createToolResultNormalizer({ artifacts, fileSystem, fetch })(
      { observation },
      {
        ...context,
        conversationId: "conversation-12k-threshold",
        parentRunId: "run-12k-threshold",
        toolCallId: "provider-call-12k",
        toolName: "web_extract",
      },
    );
    const receipt = JSON.parse(result.observation) as {
      resultType: string;
      saved: boolean;
      path: string;
      preview: string;
    };
    expect(receipt).toMatchObject({
      resultType: "file",
      saved: true,
      path: "artifacts/tool-results/provider-call-12k.json",
    });
    expect(new TextEncoder().encode(receipt.preview).byteLength).toBeLessThanOrEqual(8 * 1024);
  });

  it("keeps self-bounded page_snapshot outlines inline between 12 KiB and 16 KiB so 80/20 tail controls are not chopped off", async () => {
    const { db, artifacts } = setup();
    const fileSystem = new FileSystemService(db);
    const outline =
      Array.from(
        { length: 205 },
        (_, index) =>
          `[${index + 1}] link "Product Item Number ${index + 1} — View Details & Pricing"`,
      ).join("\n") + '\n[206] button "Save Changes"';
    const observation = JSON.stringify({
      documentId: "doc-inline",
      revision: 1,
      url: "https://shop.example/admin",
      title: "Admin Grid",
      truncated: false,
      outline,
      nodeCount: 206,
    });
    const bytes = new TextEncoder().encode(observation).byteLength;
    expect(bytes).toBeGreaterThan(12 * 1024);
    expect(bytes).toBeLessThan(16 * 1024);

    const result = await createToolResultNormalizer({ artifacts, fileSystem, fetch })(
      { observation },
      {
        ...context,
        conversationId: "conversation-snapshot-inline",
        parentRunId: "run-snapshot-inline",
        toolCallId: "provider-call-snapshot-inline",
        toolName: "page_snapshot",
      },
    );
    expect(result.observation).toBe(observation);
    expect((JSON.parse(result.observation) as { outline: string }).outline).toContain(
      'button "Save Changes"',
    );
  });

  it("projects get_page_text pagination metadata onto spilled file receipts without colliding with file_system nextCursor", async () => {
    const { db, artifacts } = setup();
    const fileSystem = new FileSystemService(db);
    const observation = JSON.stringify({
      ok: true,
      snapshotRef: "snapshot_abc123",
      documentId: "doc-1",
      pageKey: "https://example.test/long-article",
      text: "长文章正文内容。".repeat(2_000),
      nextCursor: "cursor_550e8400-e29b-41d4-a716-446655440000",
      returnedChars: 16_000,
      totalChars: 24_000,
      complete: false,
    });

    const result = await createToolResultNormalizer({ artifacts, fileSystem, fetch })(
      { observation },
      {
        ...context,
        conversationId: "conversation-page-text-spill",
        parentRunId: "run-page-text-spill",
        toolCallId: "provider-call-page-text-spill",
        toolName: "get_page_text",
      },
    );
    const receipt = JSON.parse(result.observation) as Record<string, unknown>;
    expect(receipt).toMatchObject({
      ok: true,
      resultType: "file",
      saved: true,
      snapshotRef: "snapshot_abc123",
      complete: false,
      returnedChars: 16_000,
      totalChars: 24_000,
      pageNextCursor: "cursor_550e8400-e29b-41d4-a716-446655440000",
    });
    expect(receipt.nextCursor).toBeUndefined();
    expect(String(receipt.readHint)).toContain("pageNextCursor");
    expect(String(receipt.readHint)).toContain("get_page_text");
  });
});
