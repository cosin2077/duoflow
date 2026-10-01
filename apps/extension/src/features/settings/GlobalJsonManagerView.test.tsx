import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type GlobalJsonManagerSource,
} from "./global-json-source";
import { GlobalJsonManagerView } from "./GlobalJsonManagerView";

afterEach(cleanup);

function sourceForTest(): GlobalJsonManagerSource {
  const namespace = { namespace: "global", count: 1, description: "Shared state" };
  const entry = {
    namespace: "global",
    key: "project.state",
    description: "Current project",
    size: 18,
    updatedAt: 100,
    revision: "2",
  };
  return {
    info: vi.fn(async () => ({
      ok: true as const,
      scope: "global" as const,
      namespaceCount: 1,
      itemCount: 1,
      maxItemChars: 128_000,
      maxTotalChars: 2_000_000,
    })),
    listNamespaces: vi.fn(async () => ({ ok: true as const, total: 1, items: [namespace], nextOffset: null })),
    listEntries: vi.fn(async () => ({ ok: true as const, total: 1, items: [entry], nextOffset: null })),
    search: vi.fn(async () => ({ ok: true as const, total: 0, items: [], nextOffset: null })),
    read: vi.fn(async () => ({
      ok: true as const,
      ...entry,
      totalChars: 18,
      offset: 0,
      content: '{"ready":true}',
      truncated: false,
      nextOffset: null,
    })),
    remove: vi.fn(async () => undefined),
  };
}

describe("GlobalJsonManagerView", () => {
  it("requires explicit confirmation and deletes with the displayed revision", async () => {
    const source = sourceForTest();
    const user = userEvent.setup();
    render(<GlobalJsonManagerView source={source} />);

    await user.click(await screen.findByRole("button", { name: "打开 global" }));
    await screen.findByText("project.state");
    await user.click(screen.getByRole("button", { name: "删除 global / project.state" }));

    expect(screen.getByRole("alertdialog")).toHaveTextContent("此操作不可恢复");
    expect(source.remove).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "永久删除" }));

    await waitFor(() =>
      expect(source.remove).toHaveBeenCalledWith("global", "project.state", "2"),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("已删除 global / project.state");
  });
});
