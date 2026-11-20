import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PRODUCT_NAME } from "@web-assist/brand";
import { AnnotationRecordSchema, createId, SettingsSnapshotSchema } from "@web-assist/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { publishShellCommand } from "../content/shell-command-bus";
import type { AgentSource, AgentStatusSummary } from "../features/agent/source";
import type { ArtifactSource } from "../features/artifacts/source";
import type { ScreenshotCaptureSource } from "../features/capture/source";
import type { ResearchSource } from "../features/research/source";
import { createTextQuote } from "../features/research/text-quote";
import { type PublicSettingsSource, projectPublicSettings } from "../features/settings/public";
import type { OpenSidePanelResult } from "../platform/open-side-panel";
import type { SidePanelIntent } from "../platform/side-panel-intent";
import { PageOverlayApp } from "./PageOverlayApp";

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
  agentOverrides: { extensionEnabled?: boolean; fabEnabled?: boolean } = {},
): PublicSettingsSource {
  const base = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });
  const projected = projectPublicSettings({
    ...base,
    agent: {
      ...base.agent,
      ...agentOverrides,
    },
  });
  return {
    load: vi.fn(async () => projected),
    patch: vi.fn(async () => projected),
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
        context: { kind: "selection", text: "重点选区" },
      }),
    );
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
      publishShellCommand({ type: "web-assist.shell.region-capture", captureId: "cap-1" });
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

  it("scrolls matching highlight into view on web-assist.shell.reveal-clip", async () => {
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
          type: "web-assist.shell.reveal-clip",
          sourceId: annotation.id,
          kind: "highlight",
        });
      });

      expect(scrollIntoView).toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });
});
