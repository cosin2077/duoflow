import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { SharedStoreManagerView } from "./SharedStoreManagerView";
import type {
  SharedStoreItem,
  SharedStoreManagerSource,
  SharedStorePage,
  SharedStoreRead,
} from "./shared-store-source";

const dataItem: SharedStoreItem = {
  kind: "data",
  namespace: "global",
  key: "state",
  description: "progress",
  revision: "shared_fixture",
  updatedAt: 10,
  bytes: 42,
};
const memoItem: SharedStoreItem = {
  kind: "memo",
  namespace: "task:batch_1",
  title: "handoff",
  description: "next step",
  revision: "shared_memo",
  updatedAt: 11,
  bytes: 48,
};

function createSource(): SharedStoreManagerSource {
  return {
    info: vi.fn(async () => ({
      ok: true as const,
      bytes: 100,
      maxBytes: 3_000_000,
      maxItemBytes: 512_000,
      dataCount: 1,
      memoCount: 1,
    })),
    list: vi.fn(
      async (kind: "data" | "memo", _query?: string, _offset?: number, _limit?: number) =>
        ({
          ok: true,
          total: 1,
          items: [kind === "data" ? dataItem : memoItem],
          nextOffset: null,
        }) as SharedStorePage,
    ),
    read: vi.fn(
      async (item: SharedStoreItem, offset: number, _limit: number) =>
        ({
          ok: true,
          found: true,
          revision: item.revision,
          content: item.kind === "data" ? '{"done":true}' : "continue at step 2",
          offset,
          totalChars: item.kind === "data" ? 13 : 18,
          nextOffset: null,
        }) as SharedStoreRead,
    ),
    remove: vi.fn(async () => undefined),
  };
}

describe("SharedStoreManagerView", () => {
  it("switches between data and memos, previews content and confirms revision delete", async () => {
    const user = userEvent.setup();
    const source = createSource();
    render(<SharedStoreManagerView source={source} />);

    expect(await screen.findByText("state")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "预览 state" }));
    expect(await screen.findByText('{"done":true}')).toBeTruthy();
    expect(source.read).toHaveBeenCalledWith(dataItem, 0, 8_000);

    await user.click(screen.getByRole("tab", { name: "备忘录" }));
    expect(await screen.findByText("handoff")).toBeTruthy();
    const search = screen.getByRole("searchbox", { name: "搜索备忘录" });
    await user.type(search, "step");
    fireEvent.submit(search.closest("form") as HTMLFormElement);
    await waitFor(() => expect(source.list).toHaveBeenLastCalledWith("memo", "step", 0, 20));

    await user.click(screen.getByRole("button", { name: "删除 handoff" }));
    const dialog = screen.getByRole("alertdialog", { name: "确认删除共享资料" });
    await user.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(source.remove).toHaveBeenCalledWith(memoItem));
  });
});
