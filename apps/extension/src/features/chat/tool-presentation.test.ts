import { describe, expect, it } from "vitest";
import {
  conversationAttachmentMetadata,
  toolApprovalDetails,
  toolSummary,
} from "./tool-presentation";

describe("toolSummary", () => {
  it("shows the delegated target for dynamic call_tool calls", () => {
    expect(
      toolSummary({
        id: "call-1",
        name: "call_tool",
        targetName: "page_snapshot",
        arguments: { name: "page_snapshot", arguments: {} },
      }),
    ).toBe("获取页面快照");
  });
});

describe("toolApprovalDetails", () => {
  it("summarizes upload file names and byte sizes without exposing file contents", () => {
    const attachments = conversationAttachmentMetadata(
      ["artifact_private", "artifact_foreign"],
      [
        { id: "artifact_private", name: "private-report.pdf", size: 2048 },
        { id: "artifact_foreign", name: "shared-data.txt", size: 1024 },
      ],
      ["artifact_private", "artifact_foreign"],
    );
    const details = toolApprovalDetails(
      {
        name: "upload_files",
        arguments: {
          idx: 3,
          files: [
            { name: "report.txt", content: "é" },
            {
              name: "photo.png",
              mimeType: "image/png",
              base64: "aGVsbG8=",
              secret: "must-not-show",
            },
            { fileRef: "artifact_private" },
            { fileRef: "artifact_foreign" },
          ],
        },
      },
      attachments,
    );

    expect(details).toContain("上传控件：3");
    expect(details).toContain("report.txt（2 B）");
    expect(details).toContain("photo.png（5 B）");
    expect(details).toContain("private-report.pdf（2.0 KiB）");
    expect(details).toContain("shared-data.txt（1.0 KiB）");
    expect(details).toContain("大小：合计 3.0 KiB");
    expect(details).toContain("总量上限 64.0 MiB");
    expect(details).not.toContain("aGVsbG8=");
    expect(details).not.toContain("secret");
    expect(details).not.toContain("artifact_private");
  });

  it("only resolves attachment details for references present in the conversation", () => {
    const attachments = conversationAttachmentMetadata(
      ["artifact-current"],
      [
        { id: "artifact-current", name: "current.txt", size: 4 },
        { id: "artifact-other", name: "other-private.txt", size: 800 },
      ],
      ["artifact-current", "artifact-other"],
    );
    const details = toolApprovalDetails(
      {
        name: "upload_files",
        arguments: { files: [{ fileRef: "artifact-other" }] },
      },
      attachments,
    );

    expect(details).toContain("会话附件 1（大小待读取校验）");
    expect(details).not.toContain("other-private.txt");
  });

  it("bounds the number of displayed upload file names", () => {
    const details = toolApprovalDetails({
      name: "upload_files",
      arguments: {
        files: Array.from({ length: 12 }, (_, index) => ({
          name: `file-${index}.txt`,
          content: "",
        })),
      },
    });

    expect(details).toContain("文件（12 项）");
    expect(details).toContain("另有 2 项");
    expect(details).not.toContain("file-10.txt");
  });

  it("keeps the existing argument display for other tools", () => {
    expect(
      toolApprovalDetails({ name: "navigate", arguments: { url: "https://example.test" } }),
    ).toBe('{\n  "url": "https://example.test"\n}');
  });
});
