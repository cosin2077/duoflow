import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createId } from "@web-assist/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { AttachmentTray } from "./AttachmentTray";

const image = {
  id: createId("artifact"),
  kind: "file" as const,
  mimeType: "image/png",
  name: "照片.png",
  size: 10,
  sha256: "a".repeat(64),
  createdAt: 1,
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("loads an image thumbnail, removes by accessible name and releases its URL", async () => {
  const create = vi.fn(() => "blob:photo");
  const revoke = vi.fn();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: create });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoke });
  const remove = vi.fn();
  const preview = vi.fn();
  const { unmount } = render(
    <AttachmentTray
      artifacts={[image]}
      onLoad={async () => ({ ...image, blob: new Blob(["png"], { type: "image/png" }) })}
      onRemove={remove}
      onPreview={preview}
    />,
  );
  expect(await screen.findByRole("img", { name: "照片.png" })).toHaveAttribute("src", "blob:photo");
  expect(screen.getByRole("img")).toHaveAttribute("width", "40");
  await userEvent.setup().click(screen.getByRole("button", { name: "预览附件 照片.png" }));
  expect(preview).toHaveBeenCalledWith(image.id);
  expect(remove).not.toHaveBeenCalled();
  await userEvent.setup().click(screen.getByRole("button", { name: "移除附件 照片.png" }));
  expect(remove).toHaveBeenCalledWith(image.id);
  unmount();
  expect(revoke).toHaveBeenCalledWith("blob:photo");
});
it("shows non-image names and never creates a URL after unmount", async () => {
  let finish!: (value: { blob: Blob } & typeof image) => void;
  const create = vi.fn();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: create });
  const { unmount } = render(
    <AttachmentTray
      artifacts={[
        image,
        { ...image, id: createId("artifact"), name: "长文件名.txt", mimeType: "text/plain" },
      ]}
      onLoad={() =>
        new Promise((resolve) => {
          finish = resolve;
        })
      }
      onRemove={vi.fn()}
    />,
  );
  expect(screen.getByText("长文件名.txt")).toBeVisible();
  unmount();
  await act(async () => {
    finish({ ...image, blob: new Blob(["png"]) });
  });
  expect(create).not.toHaveBeenCalled();
});

it("renders inert attachment information rather than a disabled preview button without a callback", () => {
  render(
    <AttachmentTray artifacts={[{ ...image, mimeType: "application/zip" }]} onRemove={vi.fn()} />,
  );
  expect(screen.getByText("照片.png")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^预览附件/ })).toBeNull();
  expect(screen.getByRole("button", { name: "移除附件 照片.png" })).toBeEnabled();
});
