import "fake-indexeddb/auto";
import { Blob as NodeBlob } from "node:buffer";
import { projectToolOutput } from "@web-assist/agent-core";
import { ArtifactIdSchema } from "@web-assist/contracts";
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
      context,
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
      context,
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
