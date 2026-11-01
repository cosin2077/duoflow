import "fake-indexeddb/auto";
import { Blob as NodeBlob } from "node:buffer";
import { projectToolOutput } from "@web-assist/agent-core";
import { ArtifactIdSchema, isImageToolObservation } from "@web-assist/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { readBlobBytes } from "./blob-bytes";
import { ArtifactService } from "./service";
import { createToolResultNormalizer } from "./tool-result";

const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5HkAAAAASUVORK5CYII=",
  dataUrl = `data:image/png;base64,${png}`;
const databases: WebAssistDatabase[] = [];
function setup() {
  const db = new WebAssistDatabase(`tool-assets-${crypto.randomUUID()}`);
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
