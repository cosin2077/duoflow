import "@testing-library/jest-dom/vitest";
import { PRODUCT_NAME } from "@duoflow/brand";
import {
  AgentRunSchema,
  AnnotationRecordSchema,
  createId,
  PageAnnotationRecordSchema,
  type ResearchAnchorRecord,
  ResearchAnchorRecordSchema,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { publishShellCommand } from "../content/shell-command-bus";
import type { AgentSource, AgentStatusSummary } from "../features/agent/source";
import type { ArtifactSource } from "../features/artifacts/source";
import type { ScreenshotCaptureSource } from "../features/capture/source";
import type { ResearchSource } from "../features/research/source";
import { createTextQuote } from "../features/research/text-quote";
import {
  applyPublicSettingsPatch,
  type PublicSettingsSource,
  projectPublicSettings,
} from "../features/settings/public";
import type { OpenSidePanelResult } from "../platform/open-side-panel";
import type { SidePanelIntent } from "../platform/side-panel-intent";
import { isDuoFlowServerConsolePage, PageOverlayApp } from "./PageOverlayApp";

const NativePointerEvent = globalThis.PointerEvent;

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
  }
}

beforeAll(() => {
  Object.defineProperty(globalThis, "PointerEvent", {
    configurable: true,
    value: TestPointerEvent,
  });
});

afterAll(() => {
  Object.defineProperty(globalThis, "PointerEvent", {
    configurable: true,
    value: NativePointerEvent,
  });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  document.getSelection()?.removeAllRanges();
});

function createAgentSource(summary?: AgentStatusSummary): AgentSource {
  return {
    getStatusSummary: vi.fn(
      async () =>
        summary ?? {
          activeCount: 0,
          approvalCount: 0,
          uncertainCount: 0,
          tabActiveCount: 0,
        },
    ),
    stop: vi.fn(async () => undefined),
    subscribe: vi.fn(() => () => undefined),
  } as unknown as AgentSource;
}

function createResearchSource(overrides: Partial<ResearchSource> = {}): ResearchSource {
  return {
    listAnnotations: vi.fn(async () => []),
    listPageAnnotations: vi.fn(async () => []),
    listLibrary: vi.fn(async () => ({ annotations: [], researchAnchors: [] })),
    listResearchAnchors: vi.fn(async () => []),
    createAnnotation: vi.fn(),
    createAnnotationBatch: vi.fn(async () => []),
    updateAnnotation: vi.fn(),
    updatePageAnnotation: vi.fn(),
    deleteAnnotation: vi.fn(),
    createResearchAnchor: vi.fn(),
    updateResearchTranslation: vi.fn(),
    deleteResearchAnchor: vi.fn(),
    complete: vi.fn(async () => ({
      text: "这是翻译结果",
      model: "gpt-test",
    })),
    ...overrides,
  };
}

function createPublicSettingsSource(
  agentOverrides: {
    extensionEnabled?: boolean;
    fabEnabled?: boolean;
    selectionToolbarEnabled?: boolean;
  } = {},
): PublicSettingsSource {
  let snapshot = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });
  snapshot = {
    ...snapshot,
    agent: {
      ...snapshot.agent,
      ...agentOverrides,
    },
  };
  return {
    load: vi.fn(async () => projectPublicSettings(snapshot)),
    patch: vi.fn(async (patch) => {
      snapshot = applyPublicSettingsPatch(snapshot, patch);
      return projectPublicSettings(snapshot);
    }),
  };
}

describe("PageOverlayApp", () => {
  it("renders minimal status FAB from agent.status.summary and opens Side Panel with focus_run intent", async () => {
    const attentionRunId = createId("run");
    const openSidePanel = vi.fn<(intent?: SidePanelIntent) => Promise<OpenSidePanelResult>>(
      async () => ({ ok: true }),
    );
    const agent = createAgentSource({
      activeCount: 1,
      approvalCount: 1,
      uncertainCount: 0,
      attentionRunId,
      tabActiveCount: 1,
      tabStatus: "waiting_tool",
    });

    render(
      <PageOverlayApp
        agentSource={agent}
        researchSource={createResearchSource()}
        publicSettingsSource={createPublicSettingsSource()}
        openSidePanel={openSidePanel}
      />,
    );

    const fab = await screen.findByRole("button", { name: new RegExp(PRODUCT_NAME, "u") });
    await waitFor(() => expect(agent.getStatusSummary).toHaveBeenCalled());
    await userEvent.click(fab);

    expect(openSidePanel).toHaveBeenCalledWith({
      view: "chat",
      action: "focus_run",
      runId: attentionRunId,
    });
  });

  it("shows a fallback toast when opening Side Panel fails", async () => {
    const openSidePanel = vi.fn(async () => ({ ok: false, error: "user gesture expired" }));

    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={createResearchSource()}
        publicSettingsSource={createPublicSettingsSource()}
        openSidePanel={openSidePanel}
      />,
    );

    const fab = await screen.findByRole("button", { name: new RegExp(PRODUCT_NAME, "u") });
    await userEvent.click(fab);

    expect(
      await screen.findByText(new RegExp(`无法自动展开侧边栏.*${PRODUCT_NAME}`, "u")),
    ).toBeInTheDocument();
  });

  it("hides the minimal status FAB when fabEnabled is false", async () => {
    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={createResearchSource()}
        publicSettingsSource={createPublicSettingsSource({ fabEnabled: false })}
        openSidePanel={vi.fn(async () => ({ ok: true }))}
      />,
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: new RegExp(PRODUCT_NAME, "u") }),
      ).not.toBeInTheDocument(),
    );
  });

  it("immediately toggles FAB visibility from duoflow:settings-changed detail even if RPC reload fails", async () => {
    const publicSettings = createPublicSettingsSource({ extensionEnabled: true, fabEnabled: true });
    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={createResearchSource()}
        publicSettingsSource={publicSettings}
        openSidePanel={vi.fn(async () => ({ ok: true }))}
      />,
    );

    expect(
      await screen.findByRole("button", { name: new RegExp(PRODUCT_NAME, "u") }),
    ).toBeInTheDocument();

    // Simulate MV3 SW restart where subsequent settings.public.get RPC rejects with PERMISSION_DENIED.
    publicSettings.load = vi.fn(async () => {
      throw new Error("PERMISSION_DENIED");
    });

    window.dispatchEvent(new CustomEvent("__wa_sc", { detail: { fabEnabled: false } }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: new RegExp(PRODUCT_NAME, "u") }),
      ).not.toBeInTheDocument(),
    );

    window.dispatchEvent(new CustomEvent("__wa_sc", { detail: { fabEnabled: true } }));
    expect(
      await screen.findByRole("button", { name: new RegExp(PRODUCT_NAME, "u") }),
    ).toBeInTheDocument();

    // Disabling the master switch also hides the FAB immediately.
    window.dispatchEvent(
      new CustomEvent("__wa_sc", {
        detail: { extensionEnabled: false, fabEnabled: true },
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: new RegExp(PRODUCT_NAME, "u") }),
      ).not.toBeInTheDocument(),
    );
  });

  it("sends selected text to Side Panel draft when clicking Ask Agent on SelectionToolbar", async () => {
    const paragraph = document.createElement("p");
    paragraph.textContent = "前置 重点选区 后置";
    document.body.append(paragraph);
    const textNode = paragraph.firstChild as Text;
    const range = document.createRange();
    range.setStart(textNode, 3);
    range.setEnd(textNode, 7);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);

    const openSidePanel = vi.fn<(intent?: SidePanelIntent) => Promise<OpenSidePanelResult>>(
      async () => ({ ok: true }),
    );
    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={createResearchSource()}
        publicSettingsSource={createPublicSettingsSource()}
        openSidePanel={openSidePanel}
      />,
    );

    fireEvent.pointerUp(document);
    await userEvent.click(await screen.findByRole("button", { name: "问 Agent" }));

    expect(openSidePanel).toHaveBeenCalledWith(
      expect.objectContaining({
        view: "chat",
        action: "compose_context",
        context: { kind: "selection", text: "重点选区", prefix: "前置", suffix: "后置" },
      }),
    );
  });

  it("asks for confirmation with re-enable guidance before disabling SelectionToolbar and respects re-enable events", async () => {
    const paragraph = document.createElement("p");
    paragraph.textContent = "前置 重点选区 后置";
    document.body.append(paragraph);
    const selectText = () => {
      const textNode = paragraph.firstChild as Text;
      const range = document.createRange();
      range.setStart(textNode, 3);
      range.setEnd(textNode, 7);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
      fireEvent.pointerUp(document);
    };

    const publicSettings = createPublicSettingsSource({ selectionToolbarEnabled: true });
    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={createResearchSource()}
        publicSettingsSource={publicSettings}
      />,
    );

    selectText();
    const disableBtn = await screen.findByRole("button", { name: "关闭划词操作面板" });
    await userEvent.click(disableBtn);

    const dialog = await screen.findByRole("alertdialog", { name: "关闭划词操作面板？" });
    expect(dialog).toHaveTextContent("侧边栏设置 → 通用 → 通用偏好 → 显示划词操作面板");
    expect(dialog).toHaveTextContent("扩展设置 → 通用与数据管理 → 通用偏好 → 显示划词操作面板");

    // While the confirmation modal is open, SelectionToolbar must stay dismissed and must not reopen on new text selections.
    expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    selectText();
    expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();

    // Cancelling keeps selectionToolbarEnabled untouched.
    await userEvent.click(within(dialog).getByRole("button", { name: "暂不关闭" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(publicSettings.patch).not.toHaveBeenCalled();

    // Selecting again still shows the toolbar; confirming disables and persists it.
    selectText();
    await userEvent.click(await screen.findByRole("button", { name: "关闭划词操作面板" }));
    const confirmDialog = await screen.findByRole("alertdialog", { name: "关闭划词操作面板？" });
    await userEvent.click(within(confirmDialog).getByRole("button", { name: "确认关闭" }));

    await waitFor(() =>
      expect(publicSettings.patch).toHaveBeenCalledWith({
        agent: { selectionToolbarEnabled: false },
      }),
    );
    expect(
      await screen.findByText("已关闭划词操作面板，可在「侧边栏设置 → 通用」随时重新开启"),
    ).toBeInTheDocument();

    // Selecting text while disabled no longer opens the toolbar.
    selectText();
    expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();

    // Re-enabling via settings broadcast immediately restores the toolbar.
    await publicSettings.patch({ agent: { selectionToolbarEnabled: true } });
    window.dispatchEvent(new CustomEvent("__wa_sc", { detail: { selectionToolbarEnabled: true } }));
    await waitFor(() => {
      selectText();
      expect(screen.getByRole("toolbar")).toBeInTheDocument();
    });
  });

  it("does not pop up SelectionToolbar when selectionToolbarEnabled starts false", async () => {
    const paragraph = document.createElement("p");
    paragraph.textContent = "前置 重点选区 后置";
    document.body.append(paragraph);
    const publicSettings = createPublicSettingsSource({ selectionToolbarEnabled: false });
    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={createResearchSource()}
        publicSettingsSource={publicSettings}
      />,
    );

    await waitFor(() => expect(publicSettings.load).toHaveBeenCalled());
    const textNode = paragraph.firstChild as Text;
    const range = document.createRange();
    range.setStart(textNode, 3);
    range.setEnd(textNode, 7);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    fireEvent.pointerUp(document);

    expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
  });

  it("persists selection toolbar drag offset in pageLayout and resets on double-click without clearing selection", async () => {
    const paragraph = document.createElement("p");
    paragraph.textContent = "前置 重点选区 后置";
    document.body.append(paragraph);
    const textNode = paragraph.firstChild as Text;
    const range = document.createRange();
    range.setStart(textNode, 3);
    range.setEnd(textNode, 7);
    const originalGetClientRects = Object.getOwnPropertyDescriptor(
      Range.prototype,
      "getClientRects",
    );
    const originalGetBoundingClientRect = Object.getOwnPropertyDescriptor(
      Range.prototype,
      "getBoundingClientRect",
    );
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [{ left: 200, top: 300, bottom: 324, right: 320, width: 120, height: 24 }],
    });
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 200,
        top: 300,
        bottom: 324,
        right: 320,
        width: 120,
        height: 24,
        x: 200,
        y: 300,
        toJSON: () => ({}),
      }),
    });
    try {
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);

      const publicSettings = createPublicSettingsSource({ selectionToolbarEnabled: true });
      render(
        <PageOverlayApp
          agentSource={createAgentSource()}
          researchSource={createResearchSource()}
          publicSettingsSource={publicSettings}
        />,
      );

      fireEvent.pointerUp(document);
      const toolbar = await screen.findByRole("toolbar");
      vi.spyOn(toolbar, "getBoundingClientRect").mockReturnValue({
        left: 200,
        top: 262,
        right: 520,
        bottom: 292,
        width: 320,
        height: 30,
        x: 200,
        y: 262,
        toJSON: () => ({}),
      } as DOMRect);

      const dragBtn = screen.getByRole("button", { name: "移动划词操作面板" });
      fireEvent.pointerDown(dragBtn, { button: 0, pointerId: 7, clientX: 200, clientY: 262 });
      fireEvent.pointerMove(window, { pointerId: 7, clientX: 280, clientY: 214 });
      fireEvent.pointerUp(window, { pointerId: 7, clientX: 280, clientY: 214 });

      await waitFor(() =>
        expect(publicSettings.patch).toHaveBeenCalledWith({
          pageLayout: {
            selectionToolbarOffset: { anchor: "top", dx: 80, dy: -48 },
          },
        }),
      );
      expect(toolbar).toHaveAttribute("data-custom-offset", "true");
      expect(document.getSelection()?.toString()).toBe("重点选区");

      fireEvent.doubleClick(dragBtn);
      await waitFor(() =>
        expect(publicSettings.patch).toHaveBeenLastCalledWith({
          pageLayout: {
            selectionToolbarOffset: null,
          },
        }),
      );
      expect(toolbar).not.toHaveAttribute("data-custom-offset");
    } finally {
      if (originalGetClientRects) {
        Object.defineProperty(Range.prototype, "getClientRects", originalGetClientRects);
      } else {
        delete (Range.prototype as Partial<Range>).getClientRects;
      }
      if (originalGetBoundingClientRect) {
        Object.defineProperty(
          Range.prototype,
          "getBoundingClientRect",
          originalGetBoundingClientRect,
        );
      } else {
        delete (Range.prototype as Partial<Range>).getBoundingClientRect;
      }
    }
  });

  it("translates selection in-page and promotes follow-up discussion to Side Panel", async () => {
    const paragraph = document.createElement("p");
    paragraph.textContent = "Read Chromium architecture carefully";
    document.body.append(paragraph);
    const textNode = paragraph.firstChild as Text;
    const range = document.createRange();
    range.setStart(textNode, 5);
    range.setEnd(textNode, 26);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);

    const openSidePanel = vi.fn<(intent?: SidePanelIntent) => Promise<OpenSidePanelResult>>(
      async () => ({ ok: true }),
    );
    const research = createResearchSource({
      complete: vi.fn(async () => ({ text: "Chromium 架构", model: "gpt-test" })),
    });
    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={research}
        publicSettingsSource={createPublicSettingsSource()}
        openSidePanel={openSidePanel}
      />,
    );

    fireEvent.pointerUp(document);
    await userEvent.click(await screen.findByRole("button", { name: "翻译" }));
    await screen.findByText("Chromium 架构");
    await userEvent.click(screen.getByRole("button", { name: "带到侧栏继续聊" }));

    expect(openSidePanel).toHaveBeenCalledWith(
      expect.objectContaining({
        view: "chat",
        action: "compose_context",
        context: {
          kind: "translation_followup",
          selectedText: "Chromium architecture",
          resultText: "Chromium 架构",
          mode: "translation",
        },
      }),
    );
  });

  it("handles region capture command, saves artifact, and opens Side Panel with artifact intent", async () => {
    const artifactId = createId("artifact");
    const artifacts: ArtifactSource = {
      create: vi.fn(async () => ({
        id: artifactId,
        kind: "screenshot" as const,
        mimeType: "image/png",
        name: "capture.png",
        size: 128,
        sha256: "a".repeat(64),
        createdAt: 1,
      })),
      list: vi.fn(async () => []),
      get: vi.fn(),
    };
    const capture: ScreenshotCaptureSource = {
      capture: vi.fn(async () => ({
        dataUrl: "data:image/png;base64,iVBORw0KGgo=",
        width: 800,
        height: 600,
        viewportWidth: 800,
        viewportHeight: 600,
        devicePixelRatio: 1,
      })),
      crop: vi.fn(async () => new File(["png"], "capture.png", { type: "image/png" })),
      copy: vi.fn(async () => undefined),
      download: vi.fn(),
    };
    const openSidePanel = vi.fn<(intent?: SidePanelIntent) => Promise<OpenSidePanelResult>>(
      async () => ({ ok: true }),
    );

    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={createResearchSource()}
        artifactSource={artifacts}
        captureSource={capture}
        publicSettingsSource={createPublicSettingsSource()}
        openSidePanel={openSidePanel}
      />,
    );

    act(() => {
      publishShellCommand({ type: "duoflow.shell.region-capture", captureId: "cap-1" });
    });

    const overlay = await screen.findByRole("dialog", { name: /区域截图|框选截图|截图/u });
    const stage = overlay.querySelector<HTMLElement>(".wa-capture-stage") ?? overlay;
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    fireEvent.pointerDown(stage, { button: 0, clientX: 40, clientY: 40, pointerId: 1 });
    fireEvent.pointerMove(stage, { clientX: 240, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(stage, { clientX: 240, clientY: 200, pointerId: 1 });

    await userEvent.click(await screen.findByRole("button", { name: /交给 Agent/u }));

    await waitFor(() => expect(artifacts.create).toHaveBeenCalled());
    expect(openSidePanel).toHaveBeenCalledWith(
      expect.objectContaining({
        view: "chat",
        action: "compose_context",
        context: expect.objectContaining({
          kind: "artifact",
          artifactId,
        }),
      }),
    );
  });

  it("scrolls matching highlight into view on duoflow.shell.reveal-clip", async () => {
    const paragraph = document.createElement("p");
    paragraph.textContent = "之前 需要定位的高亮 之后";
    const scrollIntoView = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    document.body.append(paragraph);
    const textNode = paragraph.firstChild as Text;
    const range = document.createRange();
    range.setStart(textNode, 3);
    range.setEnd(textNode, 10);
    const annotation = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: location.href,
      anchor: createTextQuote(range),
      color: "yellow",
      createdAt: 1,
      updatedAt: 1,
    });
    const research = createResearchSource({
      listAnnotations: vi.fn(async () => [annotation]),
    });

    try {
      render(
        <PageOverlayApp
          agentSource={createAgentSource()}
          researchSource={research}
          publicSettingsSource={createPublicSettingsSource()}
          openSidePanel={vi.fn(async () => ({ ok: true }))}
        />,
      );

      await waitFor(() => expect(research.listAnnotations).toHaveBeenCalled());
      act(() => {
        publishShellCommand({
          type: "duoflow.shell.reveal-clip",
          sourceId: annotation.id,
          kind: "highlight",
        });
      });

      expect(scrollIntoView).toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("sends explain kind for Chinese selections and enforces single active reading card (#13, #21)", async () => {
    const article = document.createElement("p");
    article.textContent = "这是一段需要解释的中文术语";
    document.body.append(article);
    const research = createResearchSource({
      complete: vi.fn(async () => ({
        kind: "explanation" as const,
        explanation: "中文术语的释义内容。",
        text: "释义：中文术语的释义内容。",
        model: "translation-model",
      })),
    });
    const user = userEvent.setup();
    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={research}
        publicSettingsSource={createPublicSettingsSource()}
        openSidePanel={vi.fn(async () => ({ ok: true }))}
      />,
    );

    const selectAll = () => {
      const text = article.firstChild as Text;
      const range = document.createRange();
      range.selectNodeContents(text);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
      fireEvent.pointerUp(document);
    };

    // First select Chinese text and click 解释: must send kind="explain" & save kind="explanation"
    selectAll();
    await user.click(await screen.findByRole("button", { name: "解释" }));
    expect(await screen.findByRole("dialog", { name: "解释" })).toBeInTheDocument();
    expect(research.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "explain",
        text: "这是一段需要解释的中文术语",
      }),
    );
    await waitFor(() =>
      expect(research.createResearchAnchor).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "explanation",
        }),
      ),
    );

    // Since TranslationCard is non-modal, selecting again and clicking 注释 must open AnnotationEditor and dismiss 解释
    selectAll();
    await user.click(await screen.findByRole("button", { name: "注释" }));
    expect(screen.getByRole("dialog", { name: "编辑批注" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "解释" })).not.toBeInTheDocument();
  });

  it("arbitrates overlapping V3 and Research anchors into one card with a unified candidate switcher (#2, #3)", async () => {
    const { PageAnnotationRenderer } = await import("../features/research/annotation-renderer");
    const article = document.createElement("p");
    article.textContent = "Alpha shared overlap text Omega";
    document.body.append(article);
    const translationAnchor = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      kind: "translation",
      pageKey: location.href,
      anchor: {
        exact: "shared overlap",
        prefix: "Alpha ",
        suffix: " text Omega",
        start: 6,
        end: 20,
      },
      content: "共享重叠译文",
      translation: "共享重叠译文",
      model: "translation-model",
      targetLanguage: "zh-CN",
      createdAt: 1,
      updatedAt: 1,
    });
    const v3Record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: location.href,
      target: {
        kind: "text",
        anchor: { exact: "Alpha shared overlap text", prefix: "", suffix: " Omega", startHint: 0 },
      },
      presentation: { style: "note", color: "yellow" },
      purpose: "note",
      content: { sections: [{ title: "注释", markdown: "重叠笔记" }] },
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "user" },
      tombstone: false,
    });
    const research = createResearchSource({
      listResearchAnchors: vi.fn(async () => [translationAnchor]),
      listLibrary: vi.fn(async () => ({ annotations: [], researchAnchors: [translationAnchor] })),
    });
    const v3Renderer = new PageAnnotationRenderer(undefined, document, false);
    const user = userEvent.setup();
    try {
      v3Renderer.render([v3Record], document.body);
      render(
        <PageOverlayApp
          agentSource={createAgentSource()}
          researchSource={research}
          publicSettingsSource={createPublicSettingsSource()}
          openSidePanel={vi.fn(async () => ({ ok: true }))}
        />,
      );
      await waitFor(() =>
        expect(document.querySelector("mark[data-duoflow-research]")).toBeTruthy(),
      );
      const researchMark = document.querySelector<HTMLElement>("mark[data-duoflow-research]");
      if (!researchMark) throw new Error("Expected research mark");
      fireEvent.click(researchMark);

      const switcher = await screen.findByRole("group", { name: "重叠标注目标" });
      const v3Pill = Array.from(switcher.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("注释"),
      );
      if (!v3Pill) throw new Error("V3 overlap candidate pill missing");
      await user.click(v3Pill);
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "翻译" })).not.toBeInTheDocument(),
      );
      const openedV3Card = document.querySelector<HTMLElement>("[data-duoflow-annotation-card]");
      expect(openedV3Card?.hidden).toBe(false);
      expect(openedV3Card?.shadowRoot?.textContent).toContain("重叠笔记");
    } finally {
      v3Renderer.dispose();
    }
  });

  it("removes translation underline and closes open card when deleted externally or from the card", async () => {
    const paragraph = document.createElement("p");
    paragraph.textContent = "Parametric Memory stores knowledge in model weights.";
    document.body.append(paragraph);

    const anchor = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      kind: "translation",
      pageKey: "https://example.test/memory",
      anchor: { exact: "Parametric", prefix: "", suffix: " Memory", start: 0, end: 10 },
      content: "参数化",
      translation: "参数化",
      explanation: "指知识直接存储在模型参数内部。",
      model: "test-model",
      targetLanguage: "zh-CN",
      createdAt: 1,
      updatedAt: 1,
    });

    let stored: ResearchAnchorRecord[] = [anchor];
    const deleteResearchAnchor = vi.fn(async (id: string) => {
      stored = stored.filter((item) => item.id !== id);
    });
    const updateResearchTranslation = vi.fn(async () => ({ ...anchor, content: "参数化（新版）" }));
    const createResearchAnchor = vi.fn(async () => anchor);
    const research = createResearchSource({
      listResearchAnchors: vi.fn(async () => [...stored]),
      deleteResearchAnchor,
      updateResearchTranslation,
      createResearchAnchor,
      complete: vi.fn(async () => ({
        text: "参数化（新版）",
        translation: "参数化（新版）",
        model: "test-model",
      })),
    });
    const user = userEvent.setup();
    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={research}
        publicSettingsSource={createPublicSettingsSource()}
        openSidePanel={vi.fn(async () => ({ ok: true }))}
      />,
    );

    await waitFor(() => expect(document.querySelector("mark[data-duoflow-research]")).toBeTruthy());
    const mark = document.querySelector<HTMLElement>("mark[data-duoflow-research]");
    if (!mark) throw new Error("Expected research mark");
    fireEvent.click(mark);
    expect(await screen.findByRole("dialog", { name: "翻译" })).toBeVisible();

    // Retry on a saved card updates the existing record instead of creating a duplicate.
    await user.click(screen.getByRole("button", { name: "重新翻译" }));
    await waitFor(() => expect(updateResearchTranslation).toHaveBeenCalledOnce());
    expect(createResearchAnchor).not.toHaveBeenCalled();

    // External deletion (e.g. deleted from Side Panel Clips) triggers refresh-research and removes the mark & open card.
    stored = [];
    act(() => {
      publishShellCommand({ type: "duoflow.shell.refresh-research" });
    });
    await waitFor(() => expect(document.querySelector("mark[data-duoflow-research]")).toBeNull());
    expect(screen.queryByRole("dialog", { name: "翻译" })).not.toBeInTheDocument();

    // Re-seed and verify direct deletion from the TranslationCard button.
    stored = [anchor];
    act(() => {
      publishShellCommand({ type: "duoflow.shell.refresh-research" });
    });
    await waitFor(() => expect(document.querySelector("mark[data-duoflow-research]")).toBeTruthy());
    const reopenedMark = document.querySelector<HTMLElement>("mark[data-duoflow-research]");
    if (!reopenedMark) throw new Error("Expected research mark after refresh");
    fireEvent.click(reopenedMark);
    expect(await screen.findByRole("dialog", { name: "翻译" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "删除翻译" }));
    await waitFor(() =>
      expect(deleteResearchAnchor).toHaveBeenCalledWith(anchor.id, location.href),
    );
    await waitFor(() => expect(document.querySelector("mark[data-duoflow-research]")).toBeNull());
    expect(screen.queryByRole("dialog", { name: "翻译" })).not.toBeInTheDocument();
  });

  it("keeps an in-flight explanation running in background when dismissed, saves its underline, and opens even when host containers stop click propagation", async () => {
    const user = userEvent.setup();
    const wrapper = document.createElement("div");
    wrapper.addEventListener("click", (event) => {
      event.stopPropagation();
    });
    const paragraph = document.createElement("p");
    paragraph.textContent = "女性趸交100万为例（数据最完整）";
    wrapper.append(paragraph);
    document.body.append(wrapper);

    let capturedSignal: AbortSignal | undefined;
    let resolveStream!: (value: {
      kind: "explanation";
      text: string;
      explanation: string;
      model: string;
    }) => void;
    let stored: ResearchAnchorRecord[] = [];
    const createResearchAnchor = vi.fn(async (input) => {
      const record: ResearchAnchorRecord = {
        id: "ra_bg_1" as ResearchAnchorRecord["id"],
        pageKey: "example.test/article",
        kind: "explanation",
        source: "selection",
        anchor: input.anchor,
        content: input.content,
        explanation: input.explanation,
        model: input.model,
        sources: [],
        createdAt: 100,
        updatedAt: 100,
      };
      stored = [record];
      return record;
    });

    const research = createResearchSource({
      listResearchAnchors: vi.fn(async () => stored),
      createResearchAnchor,
      completeStreaming: vi.fn<NonNullable<ResearchSource["completeStreaming"]>>(
        (_input, _onContent, signal) =>
          new Promise((resolve) => {
            capturedSignal = signal;
            resolveStream = resolve;
          }),
      ),
    });

    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={research}
        publicSettingsSource={createPublicSettingsSource()}
        openSidePanel={vi.fn()}
      />,
    );

    // Select "趸交" and trigger 解释
    const textNode = paragraph.firstChild;
    if (!textNode) throw new Error("Expected paragraph text node");
    const range = document.createRange();
    range.setStart(textNode, 2);
    range.setEnd(textNode, 4);
    const sel = document.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    fireEvent.pointerUp(paragraph);

    await user.click(await screen.findByRole("button", { name: "解释" }));
    expect(await screen.findByRole("dialog", { name: "解释" })).toBeVisible();
    expect(capturedSignal?.aborted).toBe(false);

    // Dismissing the popup by clicking outside does NOT abort the background explanation.
    fireEvent.pointerDown(document.body);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "解释" })).not.toBeInTheDocument(),
    );
    expect(capturedSignal?.aborted).toBe(false);

    // When the background explanation finishes, it persists and renders the underlined mark.
    await act(async () => {
      resolveStream({
        kind: "explanation",
        text: "一次性缴清全部保费",
        explanation: "一次性缴清全部保费",
        model: "gpt-4o",
      });
    });

    await waitFor(() => expect(createResearchAnchor).toHaveBeenCalledOnce());
    await waitFor(() => expect(document.querySelector("mark[data-duoflow-research]")).toBeTruthy());

    const mark = document.querySelector<HTMLElement>("mark[data-duoflow-research]");
    if (!mark) throw new Error("Expected underlined explanation mark");
    expect(mark.style.cursor).toBe("pointer");

    // Clicking the underlined mark opens the saved explanation even though `wrapper` calls stopPropagation().
    document.getSelection()?.removeAllRanges();
    fireEvent.click(mark);
    const dialog = await screen.findByRole("dialog", { name: "解释" });
    expect(dialog).toBeVisible();
    expect(dialog).toHaveTextContent("一次性缴清全部保费");
  });

  it("aborts an in-flight explanation when the user explicitly clicks the stop button", async () => {
    const user = userEvent.setup();
    const paragraph = document.createElement("p");
    paragraph.textContent = "女性趸交100万为例";
    document.body.append(paragraph);

    let capturedSignal: AbortSignal | undefined;
    const research = createResearchSource({
      completeStreaming: vi.fn<NonNullable<ResearchSource["completeStreaming"]>>(
        (_input, _onContent, signal) =>
          new Promise(() => {
            capturedSignal = signal;
          }),
      ),
    });

    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={research}
        publicSettingsSource={createPublicSettingsSource()}
        openSidePanel={vi.fn()}
      />,
    );

    const textNode = paragraph.firstChild;
    if (!textNode) throw new Error("Expected paragraph text node");
    const range = document.createRange();
    range.setStart(textNode, 2);
    range.setEnd(textNode, 4);
    const sel = document.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    fireEvent.pointerUp(paragraph);

    await user.click(await screen.findByRole("button", { name: "解释" }));
    expect(await screen.findByRole("dialog", { name: "解释" })).toBeVisible();
    expect(capturedSignal?.aborted).toBe(false);

    await user.click(screen.getByRole("button", { name: "取消解释" }));
    expect(capturedSignal?.aborted).toBe(true);
  });

  it("clears the operation pointer when its owning run switches tabs, is deleted, or the page hides", async () => {
    let listener:
      | ((run: ReturnType<typeof AgentRunSchema.parse>, eventType?: string) => void)
      | undefined;
    const getRun = vi.fn<AgentSource["get"]>(async () => undefined);
    const agent = {
      ...createAgentSource(),
      get: getRun,
      subscribe: vi.fn((cb) => {
        listener = cb as typeof listener;
        return () => {
          listener = undefined;
        };
      }),
    } as unknown as AgentSource;
    const pointerSource = {
      documentId: "doc-a",
      update: vi.fn(),
      clear: vi.fn(),
    };

    render(
      <PageOverlayApp
        agentSource={agent}
        publicSettingsSource={createPublicSettingsSource()}
        operationPointerSource={pointerSource}
        openSidePanel={vi.fn()}
      />,
    );

    const runId = createId("run");
    const sessionId = createId("session");
    const conversationId = createId("conversation");
    const makeRun = (overrides: Record<string, unknown> = {}) =>
      AgentRunSchema.parse({
        id: runId,
        sessionId,
        conversationId,
        mode: "guarded",
        status: "paused",
        revision: 2,
        eventSequence: 2,
        createdAt: 1,
        updatedAt: 2,
        target: { tabId: 1, frameId: 0, documentId: "doc-a", url: "https://a.example" },
        activity: { phase: "approval", detail: "等待确认", startedAt: 1 },
        ...overrides,
      });

    // Active approval run binds to doc-a.
    act(() => {
      listener?.(makeRun(), "paused");
    });
    expect(pointerSource.update).toHaveBeenCalledWith(
      expect.objectContaining({ runId, phase: "approval", active: true }),
      expect.any(Object),
    );

    // Historical completed run replay on the same document must NOT clobber the active owning run.
    const oldRun = makeRun({
      id: createId("run"),
      conversationId: createId("conversation"),
      status: "completed",
      activity: undefined,
    });
    pointerSource.update.mockClear();
    act(() => {
      listener?.(oldRun, "completed");
    });
    expect(pointerSource.update).not.toHaveBeenCalled();

    // Switching tabs (document_rebound to doc-b) clears doc-a's pointer immediately.
    act(() => {
      listener?.(
        makeRun({
          revision: 3,
          target: { tabId: 2, frameId: 0, documentId: "doc-b", url: "https://b.example" },
        }),
        "document_rebound",
      );
    });
    expect(pointerSource.clear).toHaveBeenCalledTimes(1);

    // Re-bind to doc-a, then simulate run deletion while user returns focus to the page.
    act(() => {
      listener?.(makeRun({ revision: 4 }), "paused");
    });
    getRun.mockResolvedValueOnce(undefined);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(pointerSource.clear).toHaveBeenCalledTimes(2));

    // Re-bind to doc-a, then pagehide clears it immediately.
    act(() => {
      listener?.(makeRun({ revision: 5 }), "paused");
    });
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(pointerSource.clear).toHaveBeenCalledTimes(3);
  });

  it("paints a dashed pending underline immediately during translation and reopens live progress on click after focus loss", async () => {
    const user = userEvent.setup();
    const paragraph = document.createElement("p");
    paragraph.textContent = "Reading Unhobbling Agent Harnesses in detail.";
    document.body.append(paragraph);

    let emitPartial: ((text: string) => void) | undefined;
    const gate = Promise.withResolvers<{
      text: string;
      model: string;
      kind: "translation";
      translation: string;
    }>();
    let stored: ResearchAnchorRecord[] = [];
    const createResearchAnchor = vi.fn(async (input) => {
      const created: ResearchAnchorRecord = {
        id: "ra_pending_done_1" as ResearchAnchorRecord["id"],
        pageKey: "example.test/article",
        kind: "translation",
        source: "selection",
        anchor: input.anchor,
        content: input.content,
        translation: input.translation,
        model: input.model,
        targetLanguage: "zh-CN",
        sources: [],
        createdAt: 1,
        updatedAt: 1,
      };
      stored = [created];
      return created;
    });
    const research = createResearchSource({
      listResearchAnchors: vi.fn(async () => stored),
      createResearchAnchor: createResearchAnchor as ResearchSource["createResearchAnchor"],
      completeStreaming: vi.fn<NonNullable<ResearchSource["completeStreaming"]>>(
        (_input, onContent) => {
          emitPartial = onContent;
          return gate.promise;
        },
      ),
    });

    render(
      <PageOverlayApp
        agentSource={createAgentSource()}
        researchSource={research}
        publicSettingsSource={createPublicSettingsSource()}
        openSidePanel={vi.fn()}
      />,
    );

    const textNode = paragraph.firstChild;
    if (!textNode) throw new Error("Expected paragraph text node");
    const range = document.createRange();
    range.setStart(textNode, 8);
    range.setEnd(textNode, 34);
    const sel = document.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    fireEvent.pointerUp(paragraph);

    await user.click(await screen.findByRole("button", { name: "翻译" }));
    expect(await screen.findByRole("dialog", { name: "翻译" })).toBeVisible();

    // Pending dashed underline appears immediately before translation completes.
    await waitFor(() => {
      const pendingMark = document.querySelector<HTMLElement>(
        "mark[data-duoflow-research].is-pending",
      );
      expect(pendingMark).not.toBeNull();
      expect(pendingMark?.textContent).toBe("Unhobbling Agent Harnesses");
    });

    // Clicking outside closes the popover, but the pending underline stays on the page.
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "翻译" })).toBeNull());
    const pendingMark = document.querySelector<HTMLElement>(
      "mark[data-duoflow-research].is-pending",
    );
    if (!pendingMark) throw new Error("Expected pending mark to stay mounted");

    // Streaming continues in background without recreating the mark; clicking it reopens live progress.
    act(() => {
      emitPartial?.("译文：解放智能体框架");
    });
    expect(pendingMark.isConnected).toBe(true);
    document.getSelection()?.removeAllRanges();
    fireEvent.click(pendingMark);
    const reopened = await screen.findByRole("dialog", { name: "翻译" });
    expect(reopened).toBeVisible();
    expect(reopened).toHaveTextContent("解放智能体框架");

    // Finishing persists the anchor and transitions the mark out of pending state.
    act(() => {
      gate.resolve({
        text: "译文：解放智能体框架",
        model: "fast-model",
        kind: "translation",
        translation: "解放智能体框架",
      });
    });
    await waitFor(() => expect(createResearchAnchor).toHaveBeenCalledOnce());
    await waitFor(() => {
      const finalMark = document.querySelector<HTMLElement>("mark[data-duoflow-research]");
      expect(finalMark).not.toBeNull();
      expect(finalMark?.classList.contains("is-pending")).toBe(false);
    });
  });

  it("only recognizes DuoFlow Server Console pages matching configured origin, base path, and shell DOM", () => {
    const makeConsoleDoc = () => {
      const doc = document.implementation.createHTMLDocument("DuoFlow Console");
      const baseMeta = doc.createElement("meta");
      baseMeta.name = "duoflow-console-base";
      baseMeta.content = "/duoflow/console";
      const appMeta = doc.createElement("meta");
      appMeta.name = "duoflow-console-app";
      appMeta.content = "server-console";
      const boot = doc.createElement("div");
      boot.className = "df-boot";
      doc.head.append(baseMeta, appMeta);
      doc.body.append(boot);
      return doc;
    };

    const consoleDoc = makeConsoleDoc();
    // Exact configured origin + console base path + confirmed console markers -> true
    expect(
      isDuoFlowServerConsolePage("http://127.0.0.1:8787", consoleDoc, {
        origin: "http://127.0.0.1:8787",
        pathname: "/duoflow/console/trajectories",
      }),
    ).toBe(true);

    // Foreign origin spoofing identical meta tags & DOM -> false
    expect(
      isDuoFlowServerConsolePage("http://127.0.0.1:8787", consoleDoc, {
        origin: "https://evil.example",
        pathname: "/duoflow/console/trajectories",
      }),
    ).toBe(false);

    // Same configured origin but outside the Console mount path -> false
    expect(
      isDuoFlowServerConsolePage("http://127.0.0.1:8787", consoleDoc, {
        origin: "http://127.0.0.1:8787",
        pathname: "/docs/api",
      }),
    ).toBe(false);

    // No configured Server origin -> false
    expect(
      isDuoFlowServerConsolePage(undefined, consoleDoc, {
        origin: "http://127.0.0.1:8787",
        pathname: "/duoflow/console",
      }),
    ).toBe(false);

    // Missing Console shell/boot DOM -> false
    const metaOnlyDoc = document.implementation.createHTMLDocument("Meta Only");
    const baseMeta = metaOnlyDoc.createElement("meta");
    baseMeta.name = "duoflow-console-base";
    baseMeta.content = "/console";
    const appMeta = metaOnlyDoc.createElement("meta");
    appMeta.name = "duoflow-console-app";
    appMeta.content = "server-console";
    metaOnlyDoc.head.append(baseMeta, appMeta);
    expect(
      isDuoFlowServerConsolePage("http://127.0.0.1:8787", metaOnlyDoc, {
        origin: "http://127.0.0.1:8787",
        pathname: "/console",
      }),
    ).toBe(false);

    const normalDoc = document.implementation.createHTMLDocument("Ordinary Article");
    expect(
      isDuoFlowServerConsolePage("http://127.0.0.1:8787", normalDoc, {
        origin: "http://127.0.0.1:8787",
        pathname: "/console",
      }),
    ).toBe(false);
  });
});
