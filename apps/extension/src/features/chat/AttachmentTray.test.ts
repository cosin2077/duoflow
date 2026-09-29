import { describe, expect, it } from "vitest";

import {
  clipboardFiles,
  pastedTextAttachment,
  pastedTextAttachmentThreshold,
} from "./AttachmentTray";

describe("attachment clipboard helpers", () => {
  it("collects pasted files of any MIME type and ignores non-file clipboard items", () => {
    const image = new File(["pixels"], "image.png", { type: "image/png" });
    const document = new File(["text"], "notes.txt", { type: "text/plain" });
    const clipboard = {
      items: [
        { kind: "string", type: "text/plain", getAsFile: () => null },
        { kind: "file", type: image.type, getAsFile: () => image },
        { kind: "file", type: document.type, getAsFile: () => document },
        { kind: "file", type: "application/octet-stream", getAsFile: () => null },
      ],
    } as unknown as DataTransfer;

    expect(clipboardFiles(clipboard)).toEqual([image, document]);
  });

  it("converts plain text only when it exceeds the upstream threshold", () => {
    const makeClipboard = (text: string) =>
      ({ getData: (type: string) => (type === "text/plain" ? text : "") }) as DataTransfer;

    expect(pastedTextAttachment(makeClipboard("x".repeat(pastedTextAttachmentThreshold)))).toBe(
      undefined,
    );
    const attachment = pastedTextAttachment(
      makeClipboard("x".repeat(pastedTextAttachmentThreshold + 1)),
    );
    expect(attachment).toMatchObject({ name: "粘贴的文本.txt", type: "text/plain" });
    expect(attachment?.size).toBe(pastedTextAttachmentThreshold + 1);
  });
});
