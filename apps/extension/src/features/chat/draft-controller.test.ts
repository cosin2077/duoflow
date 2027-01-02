import { ConversationDraftSchema, createId } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";

import type { ArtifactSource } from "../artifacts/source";
import { ConversationDraftController } from "./draft-controller";
import type { ConversationDraftSource } from "./draft-source";
import { maximumDraftAttachmentBytes } from "./drafts";

function setup() {
  const stored = new Map<string, ReturnType<typeof ConversationDraftSchema.parse>>();
  const source: ConversationDraftSource = {
    async get(conversationId) {
      const current = stored.get(conversationId);
      if (current) return current;
      const created = ConversationDraftSchema.parse({
        conversationId,
        text: "",
        artifactIds: [],
        revision: 0,
        updatedAt: 1,
      });
      stored.set(conversationId, created);
      return created;
    },
    async update(conversationId, expectedRevision, patch) {
      const current = await source.get(conversationId);
      if (current.revision !== expectedRevision) throw new Error("stale");
      const next = ConversationDraftSchema.parse({
        ...current,
        ...patch,
        revision: current.revision + 1,
        updatedAt: current.updatedAt + 1,
      });
      stored.set(conversationId, next);
      return next;
    },
    async consume(conversationId, expectedRevision, consumed) {
      const current = await source.get(conversationId);
      if (current.revision !== expectedRevision || current.text !== consumed.text) {
        throw new Error("stale");
      }
      const ids = new Set(consumed.artifactIds);
      const next = ConversationDraftSchema.parse({
        ...current,
        text: "",
        artifactIds: current.artifactIds.filter((id) => !ids.has(id)),
        revision: current.revision + 1,
        updatedAt: current.updatedAt + 1,
      });
      stored.set(conversationId, next);
      return next;
    },
  };
  const artifacts = new Map<string, Awaited<ReturnType<ArtifactSource["create"]>>>();
  const artifactSource: ArtifactSource = {
    async create(file) {
      const artifact = {
        id: createId("artifact"),
        kind: "file" as const,
        mimeType: file.type || "application/octet-stream",
        name: file.name,
        size: file.size,
        sha256: "a".repeat(64),
        createdAt: 1,
      };
      artifacts.set(artifact.id, artifact);
      return artifact;
    },
    async list() {
      return [...artifacts.values()];
    },
    async get() {
      throw new Error("not needed");
    },
  };
  return {
    source,
    artifactSource,
    controller: new ConversationDraftController(source, artifactSource),
  };
}

describe("ConversationDraftController", () => {
  it("sends the prepared command while preserving typing made during its save", async () => {
    const { source, controller } = setup();
    const conversationId = createId("conversation");
    await controller.setText(conversationId, "first command");
    let release: (() => void) | undefined;
    const update = source.update.bind(source);
    vi.spyOn(source, "update").mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return update(...args);
    });
    const preparing = controller.prepareSubmission(conversationId, "expanded first command");
    await vi.waitFor(() => expect(release).toBeDefined());
    const typing = controller.setText(conversationId, "next command");
    release?.();
    const prepared = await preparing;
    expect(prepared.draft.text).toBe("expanded first command");
    await typing;
    await expect(
      controller.consume(conversationId, prepared.draft.revision, {
        text: prepared.draft.text,
        artifactIds: [],
      }),
    ).rejects.toThrow("stale");
    expect((await controller.load(conversationId)).draft.text).toBe("next command");
    expect((await source.get(conversationId)).text).toBe("next command");
  });

  it("does not restore failed typing after a successful submission consumes it", async () => {
    const { source, controller } = setup();
    const conversationId = createId("conversation");
    vi.spyOn(source, "update").mockRejectedValueOnce(new Error("temporary write failure"));
    await expect(controller.setText(conversationId, "send this once")).rejects.toThrow("temporary");
    const prepared = await controller.prepareSubmission(conversationId, "send this once");
    await controller.consume(conversationId, prepared.draft.revision, {
      text: prepared.draft.text,
      artifactIds: [],
    });
    expect((await controller.flush(conversationId)).draft.text).toBe("");
    expect((await source.get(conversationId)).text).toBe("");
  });

  it.each(["add", "remove"] as const)(
    "flush persists failed text even after a successful %s attachment operation",
    async (operation) => {
      const { source, artifactSource, controller } = setup();
      const conversationId = createId("conversation");
      await controller.setText(conversationId, "saved");
      const attached = await controller.addFiles(conversationId, [new File(["a"], "old.txt")]);
      vi.spyOn(source, "update").mockRejectedValueOnce(new Error("storage failed"));
      await expect(controller.setText(conversationId, "UNSAVED")).rejects.toThrow("storage failed");
      if (operation === "add") {
        await controller.addFiles(conversationId, [new File(["b"], "new.txt")]);
      } else {
        const id = attached.draft.artifactIds[0];
        if (!id) throw new Error("missing fixture attachment");
        await controller.removeAttachment(conversationId, id);
      }
      const flushed = await controller.flush(conversationId);
      const receiver = new ConversationDraftController(source, artifactSource);
      const received = await receiver.load(conversationId);
      expect(received.draft).toEqual(flushed.draft);
      expect(received.draft.text).toBe("UNSAVED");
    },
  );

  it("rejects flush when attachment success is followed by another failed text retry", async () => {
    const { source, controller } = setup();
    const conversationId = createId("conversation");
    const update = source.update.bind(source);
    vi.spyOn(source, "update").mockImplementation((id, revision, patch) => {
      if (patch.text !== undefined) throw new Error("text storage unavailable");
      return update(id, revision, patch);
    });
    await expect(controller.setText(conversationId, "keep this")).rejects.toThrow("text storage");
    await controller.addFiles(conversationId, [new File(["a"], "saved.txt")]);
    expect(controller.hasPendingChanges(conversationId)).toBe(true);
    await expect(controller.flush(conversationId)).rejects.toThrow("text storage");
    expect((await controller.load(conversationId)).draft.text).toBe("keep this");
  });

  it("does not acknowledge a handoff flush after a draft write failed", async () => {
    const { source, artifactSource } = setup();
    const controller = new ConversationDraftController(
      {
        ...source,
        update: async () => {
          throw new Error("磁盘写入失败");
        },
      },
      artifactSource,
    );
    const conversationId = createId("conversation");
    await controller.load(conversationId);
    await expect(controller.setText(conversationId, "必须保留的草稿")).rejects.toThrow(
      "磁盘写入失败",
    );
    await expect(controller.flush(conversationId)).rejects.toThrow("磁盘写入失败");
  });

  it("persists a selected file before appending only its Artifact ID", async () => {
    const { controller } = setup();
    const conversationId = createId("conversation");
    const file = new File(["report"], "report.txt", { type: "text/plain" });

    const view = await controller.addFiles(conversationId, [file]);

    expect(view.draft.artifactIds).toHaveLength(1);
    expect(view.attachments).toEqual([
      expect.objectContaining({
        id: view.draft.artifactIds[0],
        name: "report.txt",
        size: file.size,
      }),
    ]);
    expect(JSON.stringify(view.draft)).not.toContain("report");
  });

  it("keeps valid files when another selected attachment exceeds the per-file limit", async () => {
    const { controller } = setup();
    const conversationId = createId("conversation");
    const oversized = new File(["x"], "large.txt");
    Object.defineProperty(oversized, "size", { value: maximumDraftAttachmentBytes + 1 });
    const valid = new File(["keep"], "kept.txt");

    const view = await controller.addFiles(conversationId, [oversized, valid]);

    expect(view.draft.artifactIds).toHaveLength(1);
    expect(view.attachments.map(({ name }) => name)).toEqual(["kept.txt"]);
    expect(view.attachmentWarnings).toEqual(["large.txt：单个附件不能超过 30 MiB"]);
  });

  it("accepts a file larger than the previous 10 MiB attachment cap", async () => {
    const { controller } = setup();
    const conversationId = createId("conversation");
    const file = new File(["x"], "large.txt", { type: "text/plain" });
    Object.defineProperty(file, "size", { value: 20 * 1024 * 1024 });

    const view = await controller.addFiles(conversationId, [file]);

    expect(view.attachments).toEqual([
      expect.objectContaining({ name: "large.txt", size: 20 * 1024 * 1024 }),
    ]);
  });

  it("binds asynchronous conversion to the originating conversation", async () => {
    const { artifactSource, controller } = setup();
    const first = createId("conversation");
    const second = createId("conversation");
    let release: (() => void) | undefined;
    const create = artifactSource.create.bind(artifactSource);
    vi.spyOn(artifactSource, "create").mockImplementation(async (file) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return create(file);
    });

    const pending = controller.addFiles(first, [new File(["a"], "first.txt")]);
    await vi.waitFor(() => expect(release).toBeDefined());
    const secondView = await controller.load(second);
    release?.();
    const firstView = await pending;

    expect(firstView.draft.artifactIds).toHaveLength(1);
    expect(secondView.draft.artifactIds).toEqual([]);
    await expect(controller.load(second)).resolves.toMatchObject({
      draft: { artifactIds: [] },
    });
  });

  it("preserves text and IDs when artifact persistence fails", async () => {
    const { artifactSource, controller } = setup();
    const conversationId = createId("conversation");
    await controller.setText(conversationId, "keep this");
    vi.spyOn(artifactSource, "create").mockRejectedValueOnce(new Error("storage failed"));

    await expect(
      controller.addFiles(conversationId, [new File(["a"], "failed.txt")]),
    ).rejects.toThrow("storage failed");

    await expect(controller.load(conversationId)).resolves.toMatchObject({
      draft: { text: "keep this", artifactIds: [] },
    });
  });

  it("consumes exactly the submitted draft after the caller reports success", async () => {
    const { controller } = setup();
    const conversationId = createId("conversation");
    await controller.setText(conversationId, "send this");
    const ready = await controller.addFiles(conversationId, [
      new File(["a"], "sent.txt"),
      new File(["b"], "retained.txt"),
    ]);
    const sentId = ready.draft.artifactIds[0];
    if (!sentId) throw new Error("sent artifact is missing");

    const consumed = await controller.consume(conversationId, ready.draft.revision, {
      text: "send this",
      artifactIds: [sentId],
    });

    expect(consumed.draft).toMatchObject({ text: "", artifactIds: [ready.draft.artifactIds[1]] });
  });

  it("prepares the latest canonical revision when text is submitted immediately after input", async () => {
    const { controller } = setup();
    const conversationId = createId("conversation");

    const pendingText = controller.setText(conversationId, "send immediately");
    const prepared = await controller.prepareSubmission(conversationId, "send immediately");

    await pendingText;
    expect(prepared.draft).toMatchObject({
      text: "send immediately",
      revision: 1,
    });
  });

  it("waits for an in-flight attachment before preparing the submitted draft", async () => {
    const { artifactSource, controller } = setup();
    const conversationId = createId("conversation");
    let release: (() => void) | undefined;
    const create = artifactSource.create.bind(artifactSource);
    vi.spyOn(artifactSource, "create").mockImplementation(async (file) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return create(file);
    });

    const pendingAttachment = controller.addFiles(conversationId, [
      new File(["evidence"], "evidence.txt"),
    ]);
    await vi.waitFor(() => expect(release).toBeDefined());
    const pendingSubmission = controller.prepareSubmission(conversationId, "send with evidence");
    release?.();
    const [attachmentView, prepared] = await Promise.all([pendingAttachment, pendingSubmission]);

    expect(prepared.draft).toMatchObject({
      text: "send with evidence",
      artifactIds: attachmentView.draft.artifactIds,
    });
  });

  it("coalesces debounced setText calls into a single update and skips artifacts.list() for text-only edits", async () => {
    const { source, artifactSource, controller } = setup();
    const conversationId = createId("conversation");
    const listSpy = vi.spyOn(artifactSource, "list");
    const updateSpy = vi.spyOn(source, "update");

    await controller.load(conversationId);
    expect(listSpy).not.toHaveBeenCalled();

    const p1 = controller.setText(conversationId, "/", { debounceMs: 40 });
    const p2 = controller.setText(conversationId, "/s", { debounceMs: 40 });
    const p3 = controller.setText(conversationId, "/summarize", { debounceMs: 40 });
    expect(controller.getCurrentText(conversationId)).toBe("/summarize");
    expect(controller.hasPendingChanges(conversationId)).toBe(true);

    const [v1, v2, v3] = await Promise.all([p1, p2, p3]);
    expect(v1.draft.text).toBe("/summarize");
    expect(v2.draft.text).toBe("/summarize");
    expect(v3.draft.text).toBe("/summarize");
    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(listSpy).not.toHaveBeenCalled();
  });

  it("cancels a pending debounced setText when prepareSubmission runs immediately", async () => {
    const { source, controller } = setup();
    const conversationId = createId("conversation");
    await controller.load(conversationId);
    const updateSpy = vi.spyOn(source, "update");

    const debounced = controller.setText(conversationId, "/summarize", { debounceMs: 250 });
    const prepared = await controller.prepareSubmission(conversationId, "总结当前页面");

    await expect(debounced).resolves.toMatchObject({ draft: { text: "总结当前页面" } });
    expect(prepared.draft.text).toBe("总结当前页面");
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it("immediately flushes pending debounced text saves when flushPending is invoked", async () => {
    const { source, controller } = setup();
    const conversationId = createId("conversation");
    await controller.load(conversationId);
    const updateSpy = vi.spyOn(source, "update");

    const debounced = controller.setText(conversationId, "不要丢失的草稿", { debounceMs: 5_000 });
    expect(updateSpy).not.toHaveBeenCalled();

    controller.flushPending(conversationId);
    await expect(debounced).resolves.toMatchObject({ draft: { text: "不要丢失的草稿" } });
    expect(updateSpy).toHaveBeenCalledTimes(1);
    await expect(source.get(conversationId)).resolves.toMatchObject({ text: "不要丢失的草稿" });
  });

  it("seeds a fresh local draft synchronously and persists cleanly on first edit", async () => {
    const { source, controller } = setup();
    const getSpy = vi.spyOn(source, "get");
    const updateSpy = vi.spyOn(source, "update");
    const conversationId = createId("conversation");

    const seeded = controller.seedEmpty(conversationId);
    expect(seeded.draft).toMatchObject({ conversationId, text: "", artifactIds: [], revision: 0 });
    expect(controller.getCachedView(conversationId)).toEqual(seeded);
    expect(controller.isLocallySeeded(conversationId)).toBe(true);
    expect(getSpy).not.toHaveBeenCalled();

    const saved = await controller.setText(conversationId, "fresh prompt");
    expect(saved.draft.text).toBe("fresh prompt");
    expect(saved.draft.revision).toBe(1);
    expect(controller.isLocallySeeded(conversationId)).toBe(false);
    expect(updateSpy).toHaveBeenCalledWith(conversationId, 0, { text: "fresh prompt" });
  });

  it("deduplicates concurrent load calls for the same conversation and allows retry after error", async () => {
    const { source, controller } = setup();
    const conversationId = createId("conversation");
    let release!: () => void;
    const realGet = source.get.bind(source);
    const getSpy = vi
      .spyOn(source, "get")
      .mockImplementationOnce(async (id) => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return realGet(id);
      })
      .mockRejectedValueOnce(new Error("transient"))
      .mockImplementationOnce((id) => realGet(id));

    const first = controller.load(conversationId);
    const second = controller.load(conversationId);
    expect(getSpy).toHaveBeenCalledTimes(1);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);

    const otherId = createId("conversation");
    await expect(controller.load(otherId)).rejects.toThrow("transient");
    await expect(controller.load(otherId)).resolves.toMatchObject({
      draft: { conversationId: otherId, text: "" },
    });
  });
});
