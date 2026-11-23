import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createId, RunIdSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FileWorkspaceDialog, fileNameForDisplay } from "./FileWorkspaceDialog";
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
    expect(source.read).toHaveBeenCalledWith(runId, `ref-${rawPath}`);
  });
});
