// @vitest-environment node

import { describe, expect, it } from "vitest";
import { buildTrajectoryZip, trajectoryExportFiles, trajectoryFilename } from "./export";
import type { TrajectorySnapshot } from "./recorder";

function snapshot(): TrajectorySnapshot {
  return {
    manifest: {
      schemaVersion: 1,
      traceId: "trace-example",
      scope: "site",
      origin: "https://example.test",
      origins: ["https://example.test"],
      conversationId: "conversation-example",
      title: "Example task",
      startedAt: 1,
      updatedAt: 2,
      status: "complete",
      complete: true,
      integrity: { complete: true, failureReasons: [], truncated: false },
      coverage: "origin-only",
      partial: false,
      taskOutcome: "not_evaluated",
      runCount: 1,
      bytes: 200,
    },
    events: [
      {
        id: "event-1",
        traceRecordId: "record-1",
        traceId: "trace-example",
        scope: "site",
        storageOrigin: "https://example.test",
        origin: "https://example.test",
        runId: "run-example",
        parentRunId: "",
        sessionId: "session-example",
        conversationId: "conversation-example",
        taskCycleId: "message-example",
        writerId: "writer-example",
        sequence: 1,
        timestamp: 1,
        type: "model.request",
        data: { prompt: { $chunks: ["payload-hash"], encoding: "text" } },
        missing: false,
        redacted: false,
      },
    ],
    payloads: [
      {
        id: "record-1:payload-hash",
        traceRecordId: "record-1",
        hash: "payload-hash",
        text: "sensitive page text",
        bytes: 19,
      },
    ],
  };
}

describe("trajectory export", () => {
  it("builds the documented files and preserves payload references", () => {
    const files = trajectoryExportFiles(snapshot());
    expect(files.map(({ path }) => path)).toEqual([
      "manifest.json",
      "events.jsonl",
      "summary.md",
      "README.md",
      "restore.js",
      "payloads/payload-hash.txt",
    ]);
    expect(files.find(({ path }) => path === "restore.js")?.content).toContain("restoreTrajectory");
    expect(files.find(({ path }) => path === "events.jsonl")?.content).toContain("payload-hash");
  });

  it("writes a valid stored ZIP directory with UTF-8 file names", async () => {
    const blob = await buildTrajectoryZip(snapshot());
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    expect(blob.type).toBe("application/zip");
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    const localNames: string[] = [];
    let offset = 0;
    while (view.getUint32(offset, true) === 0x04034b50) {
      const compressedSize = view.getUint32(offset + 18, true);
      const nameLength = view.getUint16(offset + 26, true);
      const extraLength = view.getUint16(offset + 28, true);
      const nameStart = offset + 30;
      localNames.push(new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength)));
      offset = nameStart + nameLength + extraLength + compressedSize;
    }
    expect(localNames).toContain("manifest.json");
    expect(localNames).toContain("payloads/payload-hash.txt");
    expect(view.getUint32(bytes.byteLength - 22, true)).toBe(0x06054b50);
  });

  it("bundles every trace from one conversation without overwriting trace files", async () => {
    const first = snapshot();
    const second = snapshot();
    second.manifest.traceId = "trace-second";
    second.manifest.title = "Second task";
    const files = trajectoryExportFiles(first);
    const bundle = await buildTrajectoryZip([first, second]);
    const bytes = new Uint8Array(await bundle.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const names: string[] = [];
    let offset = 0;
    while (view.getUint32(offset, true) === 0x04034b50) {
      const compressedSize = view.getUint32(offset + 18, true);
      const nameLength = view.getUint16(offset + 26, true);
      const extraLength = view.getUint16(offset + 28, true);
      const nameStart = offset + 30;
      names.push(new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength)));
      offset = nameStart + nameLength + extraLength + compressedSize;
    }

    expect(files).toHaveLength(6);
    expect(names).toContain("manifest.json");
    expect(names).toContain("traces/001-trace-example/manifest.json");
    expect(names).toContain("traces/002-trace-second/manifest.json");
  });

  it("marks a missing payload reference incomplete in the manifest", () => {
    const broken = snapshot();
    broken.payloads = [];
    const manifest = JSON.parse(trajectoryExportFiles(broken)[0]?.content ?? "{}") as {
      complete: boolean;
      status: string;
      integrity: { missingPayloadIds: string[] };
    };
    expect(manifest.complete).toBe(false);
    expect(manifest.status).toBe("incomplete");
    expect(manifest.integrity.missingPayloadIds).toEqual(["payload-hash"]);
  });

  it("supports cancellation and produces filesystem-safe filenames", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      buildTrajectoryZip(snapshot(), { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(trajectoryFilename("../unsafe: task?")).toBe("..-unsafe- task--trajectory.zip");
  });
});
