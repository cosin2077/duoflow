import "fake-indexeddb/auto";

import { createId } from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DuoFlowDatabase, type StoredArtifact } from "../../platform/storage/database";
import {
  ConversationDraftRepository,
  maximumDraftAttachmentBytes,
  maximumDraftBytes,
} from "./drafts";

const databases: DuoFlowDatabase[] = [];

function setup() {
  const database = new DuoFlowDatabase(`web-assist-drafts-${crypto.randomUUID()}`);
  databases.push(database);
  return { database, drafts: new ConversationDraftRepository(database, () => 1_000) };
}

async function storeArtifact(
  database: DuoFlowDatabase,
  size: number,
  name = "fixture.txt",
): Promise<StoredArtifact> {
  const artifact: StoredArtifact = {
    id: createId("artifact"),
    kind: "file",
    mimeType: "text/plain",
    name,
    size,
    sha256: crypto.randomUUID().replaceAll("-", "").repeat(2),
    createdAt: 1,
  };
  await database.artifacts.add(artifact);
  return artifact;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("ConversationDraftRepository", () => {
  it("creates and restores a blank canonical draft for a conversation", async () => {
    const { database, drafts } = setup();
    const conversationId = createId("conversation");

    const created = await drafts.get(conversationId);
    const restored = await new ConversationDraftRepository(database, () => 2_000).get(
      conversationId,
    );

    expect(created).toEqual({
      conversationId,
      text: "",
      artifactIds: [],
      revision: 0,
      updatedAt: 1_000,
    });
    expect(restored).toEqual(created);
  });

  it("allows 20 attachments and rejects the 21st without changing the draft", async () => {
    const { database, drafts } = setup();
    const conversationId = createId("conversation");
    const artifacts = await Promise.all(
      Array.from({ length: 21 }, (_, index) => storeArtifact(database, 1, `${index}.txt`)),
    );
    const initial = await drafts.get(conversationId);
    const twenty = await drafts.update(conversationId, initial.revision, {
      text: "review",
      artifactIds: artifacts.slice(0, 20).map(({ id }) => id),
    });

    await expect(
      drafts.update(conversationId, twenty.revision, {
        artifactIds: artifacts.map(({ id }) => id),
      }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    await expect(drafts.get(conversationId)).resolves.toEqual(twenty);
  });

  it("rejects an oversized attachment and a draft over 50 MB atomically", async () => {
    const { database, drafts } = setup();
    const conversationId = createId("conversation");
    const oversized = await storeArtifact(database, maximumDraftAttachmentBytes + 1);
    const initial = await drafts.get(conversationId);

    await expect(
      drafts.update(conversationId, initial.revision, { artifactIds: [oversized.id] }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });

    const large = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        storeArtifact(database, index === 5 ? 1 : maximumDraftBytes / 5, `large-${index}.txt`),
      ),
    );
    await expect(
      drafts.update(conversationId, initial.revision, {
        artifactIds: large.map(({ id }) => id),
      }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    await expect(drafts.get(conversationId)).resolves.toEqual(initial);
  });

  it("uses revision CAS and consumes only the exact text and artifact IDs that were sent", async () => {
    const { database, drafts } = setup();
    const conversationId = createId("conversation");
    const [sent, retained] = await Promise.all([
      storeArtifact(database, 10, "sent.txt"),
      storeArtifact(database, 10, "retained.txt"),
    ]);
    const initial = await drafts.get(conversationId);
    const ready = await drafts.update(conversationId, initial.revision, {
      text: "send this",
      artifactIds: [sent.id, retained.id],
    });

    await expect(
      drafts.update(conversationId, initial.revision, { text: "stale overwrite" }),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    const consumed = await drafts.consume(conversationId, ready.revision, {
      text: "send this",
      artifactIds: [sent.id],
    });

    expect(consumed).toMatchObject({
      text: "",
      artifactIds: [retained.id],
      revision: ready.revision + 1,
    });
  });

  it("preserves the complete draft when persistence fails and notifies subscribers after commit", async () => {
    const { database, drafts } = setup();
    const conversationId = createId("conversation");
    const initial = await drafts.get(conversationId);
    const listener = vi.fn();
    const unsubscribe = drafts.subscribe(conversationId, listener);
    const updated = await drafts.update(conversationId, initial.revision, { text: "persisted" });
    vi.spyOn(database.conversationDrafts, "put").mockRejectedValueOnce(new Error("disk full"));

    await expect(
      drafts.update(conversationId, updated.revision, { text: "must not partially save" }),
    ).rejects.toThrow("disk full");

    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledWith(updated);
    await expect(drafts.get(conversationId)).resolves.toEqual(updated);
    unsubscribe();
  });

  it("reads existing drafts without opening a read-write IndexedDB transaction", async () => {
    const { database, drafts } = setup();
    const conversationId = createId("conversation");
    const created = await drafts.get(conversationId);
    const txSpy = vi.spyOn(database, "transaction");

    await expect(drafts.get(conversationId)).resolves.toEqual(created);
    expect(txSpy).not.toHaveBeenCalled();
  });
});
