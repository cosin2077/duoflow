import "fake-indexeddb/auto";

import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { ArtifactService } from "./service";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("ArtifactService", () => {
  it("does not persist an artifact after its owning Run is aborted", async () => {
    const database = new WebAssistDatabase(`artifact-abort-${crypto.randomUUID()}`);
    databases.push(database);
    const controller = new AbortController();
    controller.abort(new DOMException("stopped", "AbortError"));

    await expect(
      new ArtifactService(database).create(
        {
          kind: "screenshot",
          mimeType: "image/png",
          blob: new Blob(["png"], { type: "image/png" }),
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    await expect(database.artifacts.count()).resolves.toBe(0);
    await expect(database.artifactBlobs.count()).resolves.toBe(0);
  });
});
