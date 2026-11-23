import type { RunId } from "@web-assist/contracts";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { isInternalWorkspacePath } from "./file-visibility";

export type WorkspaceFile = {
  fileId: string;
  fileRef: string;
  path: string;
  contentType: string;
  encoding: "utf-8" | "binary";
  bytes: number;
  contentHash: string;
  revision: string;
  updatedAt: number;
};

export type FilePage = {
  entries: WorkspaceFile[];
  total: number;
  nextCursor: string | null;
};

export type FileInfo = {
  workspaceId: string;
  entries: number;
  versions: number;
  usage: { workspaceBytes: number; activeBytes?: number };
};

export interface FileWorkspaceSource {
  list(input: { runId: RunId; cursor?: string }): Promise<FilePage>;
  info(runId: RunId): Promise<FileInfo>;
  read(
    runId: RunId,
    fileRef: string,
  ): Promise<{ file: WorkspaceFile; content: string | null; complete?: boolean }>;
  download(
    runId: RunId,
    fileRef: string,
  ): Promise<{ downloadId?: number; data?: string; file: WorkspaceFile }>;
  remove(runId: RunId, fileRef: string, expectedRevision: string): Promise<void>;
  clear(runId: RunId): Promise<void>;
}

export const chromeFileWorkspaceSource: FileWorkspaceSource = {
  async list(input) {
    const client = createChromeRpcClient();
    let cursor = input.cursor;
    const visited = new Set<string>();
    if (cursor) visited.add(cursor);
    while (true) {
      const page = await client.call<{
        entries: Array<
          | (WorkspaceFile & { type?: "file" })
          | { type: "directory"; path: string; updatedAt: number }
        >;
        total: number;
        nextCursor: string | null;
      }>("agent.files.list", {
        runId: input.runId,
        limit: 100,
        recursive: true,
        ...(cursor === undefined ? {} : { cursor }),
      });
      const entries = page.entries.filter(
        (entry): entry is WorkspaceFile & { type?: "file" } =>
          entry.type !== "directory" && !isInternalWorkspacePath(entry.path),
      );
      if (entries.length > 0 || page.nextCursor === null) return { ...page, entries };
      if (visited.has(page.nextCursor)) throw new Error("文件列表分页未前进，请刷新后重试");
      visited.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  },
  async info(runId) {
    return createChromeRpcClient().call("agent.files.info", { runId });
  },
  async read(runId, fileRef) {
    return createChromeRpcClient().call("agent.files.read", { runId, fileRef, maxChars: 32_000 });
  },
  async download(runId, fileRef) {
    return createChromeRpcClient().call("agent.files.download", { runId, fileRef });
  },
  async remove(runId, fileRef, expectedRevision) {
    await createChromeRpcClient().call("agent.files.remove", {
      runId,
      fileRef,
      expectedRevision,
    });
  },
  async clear(runId) {
    await createChromeRpcClient().call("agent.files.clear", { runId, confirmed: true });
  },
};
