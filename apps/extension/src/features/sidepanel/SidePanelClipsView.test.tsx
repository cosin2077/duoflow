import "@testing-library/jest-dom/vitest";
import { AnnotationRecordSchema, createId } from "@duoflow/contracts";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchSource } from "../research/source";
import { SidePanelClipsView } from "./SidePanelClipsView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SidePanelClipsView", () => {
  it("loads page clips, locates them in the active tab, edits notes, and deletes annotations", async () => {
    const user = userEvent.setup();
    const annotation = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: "https://example.test/guide",
      anchor: { exact: "重要架构结论", prefix: "", suffix: "", start: 0, end: 6 },
      color: "yellow",
      note: "初始注释",
      createdAt: 100,
      updatedAt: 100,
    });
    const listLibrary = vi.fn(async () => ({
      annotations: [annotation],
      researchAnchors: [],
    }));
    const updateAnnotation = vi.fn(async () => ({ ...annotation, note: "更新后的注释" }));
    const deleteAnnotation = vi.fn(async () => undefined);
    const researchSource = {
      listLibrary,
      updateAnnotation,
      deleteAnnotation,
    } as unknown as ResearchSource;

    const sendMessage = vi.fn(async () => undefined);
    const updateTab = vi.fn(async () => undefined);
    vi.stubGlobal("chrome", {
      tabs: { sendMessage, update: updateTab },
      windows: { update: vi.fn(async () => undefined) },
    });

    render(
      <SidePanelClipsView
        tabSource={{
          follow: (listener) => {
            listener({ id: 5, windowId: 2, title: "Guide", url: "https://example.test/guide" });
            return () => undefined;
          },
        }}
        researchSource={researchSource}
      />,
    );

    expect(await screen.findByText("重要架构结论")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "定位原文: 重要架构结论" }));
    expect(sendMessage).toHaveBeenCalledWith(
      5,
      {
        type: "duoflow.shell.reveal-clip",
        kind: "note",
        sourceId: annotation.id,
      },
      { frameId: 0 },
    );

    await user.click(screen.getByRole("button", { name: "编辑注释：重要架构结论" }));
    const noteInput = screen.getByLabelText("注释内容");
    await user.clear(noteInput);
    await user.type(noteInput, "更新后的注释");
    await user.click(screen.getByRole("button", { name: "保存注释" }));
    await waitFor(() =>
      expect(updateAnnotation).toHaveBeenCalledWith(
        annotation.id,
        { note: "更新后的注释" },
        "https://example.test/guide",
      ),
    );

    await user.click(screen.getByRole("button", { name: "删除摘录：重要架构结论" }));
    await user.click(
      within(screen.getByRole("alert")).getByRole("button", { name: "删除摘录：重要架构结论" }),
    );
    await waitFor(() =>
      expect(deleteAnnotation).toHaveBeenCalledWith(annotation.id, "https://example.test/guide"),
    );
  });

  it("shows a clear empty hint on restricted browser pages", async () => {
    render(
      <SidePanelClipsView
        tabSource={{
          follow: (listener) => {
            listener({ id: 1, title: "Extensions", url: "chrome://extensions/" });
            return () => undefined;
          },
        }}
      />,
    );
    expect(await screen.findByText(/当前页面不支持摘录/u)).toBeVisible();
  });
});
