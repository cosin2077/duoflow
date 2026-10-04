import type { RunId } from "@web-assist/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chromeFileWorkspaceSource } from "./file-workspace-source";

const { call } = vi.hoisted(() => ({ call: vi.fn() }));

vi.mock("../../platform/messaging/client", () => ({
  createChromeRpcClient: () => ({ call }),
}));

describe("Chrome file workspace source", () => {
  it("skips hidden result pages and rejects repeating opaque cursors", async () => {
    const runId = "run-file-workspace" as RunId;
    call
      .mockResolvedValueOnce({
        entries: [{ type: "file", path: "artifacts/extensions/secret.json" }],
        total: 1,
        nextCursor: "again",
      })
      .mockResolvedValueOnce({
        entries: [{ type: "file", path: "artifacts/tool-results/result.json" }],
        total: 1,
        nextCursor: "again",
      });
    await expect(chromeFileWorkspaceSource.list({ runId })).rejects.toThrow("分页未前进");
    expect(call).toHaveBeenCalledTimes(2);
  });

  beforeEach(() => call.mockReset());

  it("skips directory-only recursive pages and projects a flat file list", async () => {
    const runId = "run-file-workspace" as RunId;
    const file = {
      type: "file" as const,
      fileId: "file-1",
      fileRef: "file-ref-1",
      path: "nested/result.txt",
      contentType: "text/plain",
      encoding: "utf-8" as const,
      bytes: 12,
      contentHash: "hash-1",
      revision: "revision-1",
      updatedAt: 1,
    };
    call
      .mockResolvedValueOnce({
        entries: [{ type: "directory", path: "nested", updatedAt: 1 }],
        total: 2,
        nextCursor: "after-directory",
      })
      .mockResolvedValueOnce({
        entries: [file],
        total: 2,
        nextCursor: null,
      });

    await expect(chromeFileWorkspaceSource.list({ runId })).resolves.toEqual({
      entries: [file],
      total: 2,
      nextCursor: null,
    });
    expect(call).toHaveBeenNthCalledWith(1, "agent.files.list", {
      runId,
      limit: 100,
      recursive: true,
    });
    expect(call).toHaveBeenNthCalledWith(2, "agent.files.list", {
      runId,
      limit: 100,
      recursive: true,
      cursor: "after-directory",
    });
  });
});
