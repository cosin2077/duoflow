import "@testing-library/jest-dom/vitest";
import { createId, RunIdSchema } from "@duoflow/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FileWorkspaceDialog,
  fileNameForDisplay,
  formatPreviewContent,
} from "./FileWorkspaceDialog";
import type { FileWorkspaceSource, WorkspaceFile } from "./file-workspace-source";

afterEach(cleanup);

const runId = RunIdSchema.parse(createId("run"));

function file(path: string): WorkspaceFile {
  return {
    fileId: `file-${path}`,
    fileRef: `ref-${path}`,
    path,
    contentType: "text/markdown",
    encoding: "utf-8",
    bytes: 42,
    contentHash: "0".repeat(64),
    revision: "revision-0123456789",
    updatedAt: 1,
  };
}

function sourceFor(entries: WorkspaceFile[]): FileWorkspaceSource {
  const first: WorkspaceFile = entries[0] ?? file("outputs/fallback.txt");
  return {
    list: vi.fn(async () => ({ entries, total: entries.length, nextCursor: null })),
    info: vi.fn(async () => ({
      workspaceId: "origin:https://fixture.test:conversation:test",
      entries: entries.length,
      versions: entries.length,
      usage: { workspaceBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0) },
    })),
    read: vi.fn(async (_runId, fileRef) => ({
      file: entries.find((entry) => entry.fileRef === fileRef) ?? first,
      content: "正文",
    })),
    download: vi.fn(async () => ({ downloadId: 1, file: first })),
    remove: vi.fn(async () => undefined),
    clear: vi.fn(async () => undefined),
  };
}

describe("fileNameForDisplay", () => {
  it("strips the internal tool call prefix while keeping the real file name", () => {
    expect(
      fileNameForDisplay("outputs/tool_8a8c72bf-49e3-443e-a76f-b2f06db8ca87-audit-note.md"),
    ).toBe("audit-note.md");
    expect(fileNameForDisplay("outputs/audit-note.md")).toBe("audit-note.md");
    expect(fileNameForDisplay("outputs/tool_8a8c72bf-49e3-443e-a76f-b2f06db8ca87-")).toBe(
      "tool_8a8c72bf-49e3-443e-a76f-b2f06db8ca87-",
    );
  });
});

describe("FileWorkspaceDialog", () => {
  it("shows the clean display name and keeps the raw path available", async () => {
    const rawPath = "outputs/tool_8a8c72bf-49e3-443e-a76f-b2f06db8ca87-audit-note.md";
    const source = sourceFor([file(rawPath)]);
    render(<FileWorkspaceDialog runId={runId} source={source} onClose={() => undefined} />);

    const title = await screen.findByText("audit-note.md");
    expect(title).toHaveAttribute("title", rawPath);
    expect(screen.queryByText(rawPath)).toBeNull();
    expect(screen.getByText(/revision 01234567/)).toBeInTheDocument();
    expect(screen.queryByText(/revision revision/)).toBeNull();

    const preview = screen.getByRole("button", { name: "预览 audit-note.md" });
    await userEvent.setup().click(preview);
    const dialog = await screen.findByRole("dialog", { name: "预览 audit-note.md" });
    expect(dialog).toBeInTheDocument();
    // Preview must mount on the outer overlay rather than inside the compact file-list card.
    const workspaceCard = document.querySelector(".wa-file-workspace-dialog");
    expect(workspaceCard?.contains(dialog)).toBe(false);
    expect(source.read).toHaveBeenCalledWith(runId, `ref-${rawPath}`);
  });

  it("pretty-prints JSON in preview, supports backdrop/Escape dismiss without closing workspace", async () => {
    const jsonFile: WorkspaceFile = {
      ...file("outputs/douyin_comments_100.json"),
      contentType: "application/json",
      bytes: 19_763,
    };
    const rawJson = '{"video":"做旅行博主5年后","count":100,"items":[{"user":"alice","likes":42}]}';
    const source: FileWorkspaceSource = {
      ...sourceFor([jsonFile]),
      read: vi.fn(async () => ({ file: jsonFile, content: rawJson })),
    };
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<FileWorkspaceDialog runId={runId} source={source} onClose={onClose} />);

    await user.click(await screen.findByRole("button", { name: "预览 douyin_comments_100.json" }));
    const previewDialog = await screen.findByRole("dialog", {
      name: "预览 douyin_comments_100.json",
    });
    expect(previewDialog.querySelector("pre")?.textContent).toBe(
      JSON.stringify(JSON.parse(rawJson), null, 2),
    );
    expect(formatPreviewContent(jsonFile, "{truncated")).toBe("{truncated");

    // Pressing Escape closes only preview, not the parent FileWorkspaceDialog.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "预览 douyin_comments_100.json" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "文件工作区" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
