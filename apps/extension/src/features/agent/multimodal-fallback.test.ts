import "fake-indexeddb/auto";

import {
  ArtifactIdSchema,
  CanonicalMessageSchema,
  createId,
  MessageIdSchema,
  ProviderProfileSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { ModelCapabilityRepository } from "./model-capabilities";
import { MultimodalFallback } from "./multimodal-fallback";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

const profile = ProviderProfileSchema.parse({
  id: "primary",
  name: "Primary",
  kind: "openai-compatible",
  baseUrl: "https://provider.example/v1",
  model: "text-model",
  visionModel: "vision-model",
});

function artifactId() {
  return ArtifactIdSchema.parse(createId("artifact"));
}

function message(input: {
  role?: "user" | "tool";
  artifactIds?: ReturnType<typeof artifactId>[];
  descriptions?: Record<string, string>;
}) {
  const now = Date.now();
  const ids = input.artifactIds ?? [];
  return CanonicalMessageSchema.parse({
    id: MessageIdSchema.parse(createId("message")),
    conversationId: createId("conversation"),
    role: input.role ?? "user",
    content: input.role === "tool" ? "screenshot" : "inspect attachments",
    artifactIds: ids,
    modelArtifactIds: ids,
    ...(input.descriptions === undefined ? {} : { artifactDescriptions: input.descriptions }),
    createdAt: now,
    updatedAt: now,
  });
}

function fixture(
  options: {
    describeImage?: (input: {
      signal: AbortSignal;
      sessionId?: string;
    }) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
    saveDescriptions?: (messageId: string, descriptions: Record<string, string>) => Promise<void>;
    getArtifact?: (
      id: ReturnType<typeof artifactId>,
    ) => Promise<{ mimeType: string; blob: Blob; kind?: string }>;
  } = {},
) {
  const database = new WebAssistDatabase(`multimodal-${crypto.randomUUID()}`);
  databases.push(database);
  const capabilities = new ModelCapabilityRepository(database);
  const describeImage = vi.fn(
    options.describeImage ?? (async () => ({ ok: true as const, text: "visible dashboard" })),
  );
  const saveDescriptions = vi.fn(options.saveDescriptions ?? (async () => undefined));
  const fallback = new MultimodalFallback({
    capabilities,
    getArtifact:
      options.getArtifact ??
      (async () => ({
        mimeType: "image/png",
        blob: new Blob(["image"], { type: "image/png" }),
      })),
    describeImage,
    saveDescriptions,
  });
  return { fallback, capabilities, describeImage, saveDescriptions };
}

describe("MultimodalFallback", () => {
  it("describes only current task screenshots and persists the model artifact description", async () => {
    const oldId = artifactId(),
      modelId = artifactId();
    const old = message({ role: "tool", artifactIds: [oldId] });
    const current = message({});
    const screenshot = message({ role: "tool", artifactIds: [modelId] });
    const setup = fixture({
      getArtifact: async () => ({
        kind: "screenshot",
        mimeType: "image/png",
        blob: new Blob(["image"], { type: "image/png" }),
      }),
    });
    await setup.capabilities.setVisionSupportFor(profile, "unsupported");
    const projected = await setup.fallback.prepare([old, current, screenshot], {
      profile,
      signal: new AbortController().signal,
      currentMessageId: current.id,
    });
    expect(setup.describeImage).toHaveBeenCalledOnce();
    expect(setup.saveDescriptions).toHaveBeenCalledWith(
      screenshot.id,
      { [modelId]: "visible dashboard" },
      expect.any(AbortSignal),
    );
    expect(projected[2]?.content).toContain("visible dashboard");
    expect(projected[2]?.modelArtifactIds).toEqual([]);
    expect(projected[0]?.artifactDescriptions).toEqual({});
  });
  it("projects known descriptions for an estimate without calling or writing auxiliary models", async () => {
    const h = fixture();
    await h.capabilities.setVisionSupportFor(profile, "unsupported");
    const id = artifactId();
    const current = message({ artifactIds: [id], descriptions: { [id]: "already known" } });
    const projected = await h.fallback.prepare([current], {
      profile,
      signal: new AbortController().signal,
      currentMessageId: current.id,
      estimateOnly: true,
    });
    expect(projected[0]?.content).toContain("already known");
    expect(projected[0]?.modelArtifactIds).toEqual([]);
    expect(h.describeImage).not.toHaveBeenCalled();
    expect(h.saveDescriptions).not.toHaveBeenCalled();
    const unknown = message({ artifactIds: [artifactId()] });
    const preview = await h.fallback.prepare([unknown], {
      profile,
      signal: new AbortController().signal,
      currentMessageId: unknown.id,
      estimateOnly: true,
    });
    expect(preview[0]?.content).toContain("当前模型不支持图片输入");
    expect(h.describeImage).not.toHaveBeenCalled();
  });

  it("keeps text attachments when unsupported images are replaced by descriptions", async () => {
    const database = new WebAssistDatabase(`mixed-${crypto.randomUUID()}`);
    databases.push(database);
    const capabilities = new ModelCapabilityRepository(database);
    await capabilities.setVisionSupportFor(profile, "unsupported");
    const image = artifactId();
    const text = artifactId();
    const describeImage = vi.fn(async () => ({ ok: true as const, text: "known picture" }));
    const fallback = new MultimodalFallback({
      capabilities,
      describeImage,
      saveDescriptions: async () => {},
      getArtifact: async (id) => ({
        mimeType: id === image ? "image/png" : "text/plain",
        blob: new Blob(["fixture"]),
      }),
    });
    const current = message({ artifactIds: [image, text] });
    const prepared = await fallback.prepare([current], {
      profile,
      signal: new AbortController().signal,
      currentMessageId: current.id,
    });
    expect(prepared[0]?.modelArtifactIds).toEqual([text]);
    expect(prepared[0]?.content).toContain("known picture");
    expect(describeImage).toHaveBeenCalledOnce();
  });

  it("ignores failures unrelated to image input", async () => {
    const { fallback } = fixture();
    const current = message({ artifactIds: [artifactId()] });

    await expect(
      fallback.recover(new Error("HTTP 503 unavailable"), [current], {
        profile,
        signal: new AbortController().signal,
        currentMessageId: current.id,
      }),
    ).resolves.toBeUndefined();
  });

  it("marks only explicit unsupported capability failures", async () => {
    const { fallback, capabilities } = fixture();
    const current = message({ artifactIds: [artifactId()] });
    const options = {
      profile,
      signal: new AbortController().signal,
      currentMessageId: current.id,
    };

    await fallback.recover(new Error("image processing failed"), [current], options);
    await expect(capabilities.getVisionSupportFor(profile)).resolves.toBe("unknown");

    await fallback.recover(
      new Error("This model does not support image input"),
      [current],
      options,
    );
    await expect(capabilities.getVisionSupportFor(profile)).resolves.toBe("unsupported");
  });

  it("describes only the current user attachments and strips historical tool screenshots", async () => {
    const historicalId = artifactId();
    const currentId = artifactId();
    const tool = message({ role: "tool", artifactIds: [historicalId] });
    const current = message({ artifactIds: [currentId] });
    const { fallback, describeImage, saveDescriptions } = fixture();

    const recovered = await fallback.recover(
      new Error("image input is not supported"),
      [tool, current],
      {
        profile,
        sessionId: "conversation-image-fallback",
        signal: new AbortController().signal,
        currentMessageId: current.id,
      },
    );

    expect(describeImage).toHaveBeenCalledOnce();
    expect(describeImage).toHaveBeenCalledWith(
      expect.objectContaining({
        profile,
        sessionId: "conversation-image-fallback",
      }),
    );
    expect(saveDescriptions).toHaveBeenCalledWith(
      current.id,
      { [currentId]: "visible dashboard" },
      expect.any(AbortSignal),
    );
    expect(recovered?.messages[0]).toMatchObject({ modelArtifactIds: [] });
    expect(recovered?.messages[0]?.content).toContain("当前模型不支持图片输入");
    expect(recovered?.messages[1]?.content).toContain("visible dashboard");
  });

  it("limits description backfill to 20 images with concurrency 2", async () => {
    let active = 0;
    let maximum = 0;
    const ids = Array.from({ length: 25 }, artifactId);
    const current = message({ artifactIds: ids });
    const { fallback, describeImage } = fixture({
      describeImage: async () => {
        active += 1;
        maximum = Math.max(maximum, active);
        await Promise.resolve();
        active -= 1;
        return { ok: true, text: "description" };
      },
    });

    await fallback.recover(new Error("image is unsupported"), [current], {
      profile,
      signal: new AbortController().signal,
      currentMessageId: current.id,
    });

    expect(describeImage).toHaveBeenCalledTimes(20);
    expect(maximum).toBe(2);
  });

  it("does not repeat saved descriptions and does not persist failures", async () => {
    const described = artifactId();
    const failed = artifactId();
    const current = message({
      artifactIds: [described, failed],
      descriptions: { [described]: "already known" },
    });
    const { fallback, describeImage, saveDescriptions } = fixture({
      describeImage: async () => ({ ok: false, error: "vision request failed" }),
    });

    await fallback.recover(new Error("image input failed"), [current], {
      profile,
      signal: new AbortController().signal,
      currentMessageId: current.id,
    });

    expect(describeImage).toHaveBeenCalledOnce();
    expect(saveDescriptions).not.toHaveBeenCalled();
  });

  it("shares cancellation and never persists descriptions after abort", async () => {
    const controller = new AbortController();
    const current = message({ artifactIds: [artifactId(), artifactId()] });
    const seenSignals: AbortSignal[] = [];
    const { fallback, saveDescriptions } = fixture({
      describeImage: async ({ signal }) => {
        seenSignals.push(signal);
        controller.abort();
        return { ok: true, text: "too late" };
      },
    });

    await expect(
      fallback.recover(new Error("image is unsupported"), [current], {
        profile,
        signal: controller.signal,
        currentMessageId: current.id,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(seenSignals.every((signal) => signal === controller.signal)).toBe(true);
    expect(saveDescriptions).not.toHaveBeenCalled();
  });
});
