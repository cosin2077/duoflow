import "@testing-library/jest-dom/vitest";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AgentRunSchema,
  type AgentSessionSnapshot,
  AnnotationRecordSchema,
  ArtifactIdSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  QueuedInstructionSchema,
  ResearchAnchorRecordSchema,
  SettingsSnapshotSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentSource } from "../features/agent/source";
import type { ArtifactSource } from "../features/artifacts/source";
import type { ResearchSource } from "../features/research/source";
import { PageAgentApp } from "./PageAgentApp";

const defaultShortcuts = SettingsSnapshotSchema.parse({
  providers: { profiles: [] },
  enhancedControl: { enabled: false },
}).shortcuts;

function extensionReadiness(shortcuts: typeof defaultShortcuts = defaultShortcuts) {
  return {
    providerConfigured: true,
    historyDisplayMode: "context" as const,
    showUsageStats: true,
    maxTurns: 2_000,
    contextWindow: 1_000_000,
    shortcuts,
  };
}

afterEach(cleanup);

function session(
  status: "created" | "running" | "waiting_model" | "completed" | "failed" | "aborted",
  contents: string[],
): AgentSessionSnapshot {
  const conversationId = createId("conversation");
  const messages = contents.map((content, index) =>
    CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: index === 0 ? "user" : "assistant",
      content,
      createdAt: index + 1,
      updatedAt: index + 1,
    }),
  );
  return {
    run: AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId,
      mode: "autonomous",
      status,
      target: {
        tabId: 1,
        frameId: 0,
        documentId: "document-1",
        url: "https://example.test/",
      },
      revision: status === "running" ? 2 : 3,
      eventSequence: status === "running" ? 2 : 3,
      createdAt: 1,
      updatedAt: status === "running" ? 2 : 3,
    }),
    conversation: ConversationSchema.parse({
      id: conversationId,
      title: contents[0] ?? "会话",
      messageIds: messages.map(({ id }) => id),
      createdAt: 1,
      updatedAt: messages.length,
      revision: messages.length,
    }),
    messages,
  };
}

function agentSource(overrides: Partial<AgentSource>): AgentSource {
  return {
    current: vi.fn(async () => undefined),
    list: vi.fn(async () => []),
    create: vi.fn(async () => session("created", [])),
    start: vi.fn(async () => session("running", [])),
    rename: vi.fn(async () => session("created", [])),
    delete: vi.fn(async () => undefined),
    compact: vi.fn(async () => session("completed", [])),
    fork: vi.fn(async () => session("created", [])),
    restart: vi.fn(async () => session("running", [])),
    get: vi.fn(async () => undefined),
    recoveryPending: vi.fn(async () => false),
    resolveRecovery: vi.fn(async () => session("aborted", [])),
    steer: vi.fn(async () => undefined),
    listQueue: vi.fn(async () => []),
    enqueue: vi.fn(async () => {
      throw new Error("not configured");
    }),
    updateQueued: vi.fn(async () => {
      throw new Error("not configured");
    }),
    removeQueued: vi.fn(async () => undefined),
    reorderQueue: vi.fn(async () => []),
    steerQueued: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    subscribe: () => () => undefined,
    ...overrides,
  };
}

function researchSource(overrides: Partial<ResearchSource> = {}): ResearchSource {
  return {
    listAnnotations: vi.fn(async () => []),
    listResearchAnchors: vi.fn(async () => []),
    createAnnotation: vi.fn(async () => {
      throw new Error("not configured");
    }),
    createResearchAnchor: vi.fn(async (input) => {
      const { pageUrl, ...payload } = input;
      return ResearchAnchorRecordSchema.parse({
        id: createId("research"),
        ...payload,
        pageKey: pageUrl,
        createdAt: 1,
        updatedAt: 1,
      });
    }),
    deleteResearchAnchor: vi.fn(async () => undefined),
    updateResearchTranslation: vi.fn(async () => {
      throw new Error("not configured");
    }),
    updateAnnotation: vi.fn(async () => {
      throw new Error("not configured");
    }),
    deleteAnnotation: vi.fn(async () => undefined),
    complete: vi.fn(async () => ({ text: "研究结果", model: "test-model" })),
    ...overrides,
  };
}

function artifactSource(id = "artifact_00000000-0000-4000-8000-000000000001") {
  const artifactId = ArtifactIdSchema.parse(id);
  const source: ArtifactSource = {
    create: vi.fn(async (file: File) => ({
      id: artifactId,
      kind: "file" as const,
      mimeType: file.type,
      name: file.name,
      size: file.size,
      sha256: "a".repeat(64),
      createdAt: 1,
    })),
    list: vi.fn(async () => []),
    get: vi.fn(async () => {
      throw new Error("not configured");
    }),
  };
  return { artifactId, source };
}

describe("PageAgentApp agent workflow", () => {
  it("opens region capture from the configured screenshot shortcut", async () => {
    const captureSource = {
      capture: vi.fn(async () => ({
        dataUrl: "data:image/png;base64,fixture",
        width: 1280,
        height: 800,
      })),
      crop: vi.fn(),
      copy: vi.fn(),
      download: vi.fn(),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness({
          ...defaultShortcuts,
          screenshot: "alt+s",
          screenshotMode: "page",
        }),
      })),
      openSettings: vi.fn(async () => undefined),
      savePageLayout: vi.fn(async () => undefined),
    };

    render(<PageAgentApp extensionSource={extensionSource} captureSource={captureSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.keyDown(document, { key: "s", altKey: true });

    await waitFor(() => expect(captureSource.capture).toHaveBeenCalledWith("page"));
    expect(await screen.findByRole("dialog", { name: "区域截图" })).toBeInTheDocument();
  });

  it("routes an Agent screenshot into the open Inline conversation and persists it on send", async () => {
    const screenshot = new File(["pixels"], "capture.png", { type: "image/png" });
    const captureSource = {
      capture: vi.fn(async () => ({
        dataUrl: "data:image/png;base64,fixture",
        width: 1_000,
        height: 500,
      })),
      crop: vi.fn(async () => screenshot),
      copy: vi.fn(),
      download: vi.fn(),
    };
    const extensionSource = {
      readiness: vi.fn(async () =>
        extensionReadiness({
          ...defaultShortcuts,
          screenshot: "alt+s",
          screenshotMode: "page",
        }),
      ),
      openSettings: vi.fn(async () => undefined),
      savePageLayout: vi.fn(async () => undefined),
    };
    const agents = agentSource({
      start: vi.fn(async () => session("completed", ["检查截图", "截图结论"])),
    });
    const artifacts = artifactSource();
    const user = userEvent.setup();
    const view = render(
      <PageAgentApp
        agentSource={agents}
        artifactSource={artifacts.source}
        captureSource={captureSource}
        extensionSource={extensionSource}
        researchSource={researchSource()}
      />,
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: {
            type: "web-assist.shell.ask-selection",
            selectionText: "需要结合截图分析的文本",
          },
        }),
      );
    });
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.keyDown(document, { key: "s", altKey: true });

    const dialog = await screen.findByRole("dialog", { name: "区域截图" });
    const stage = view.container.querySelector<HTMLElement>(".wa-capture-stage");
    if (!stage) throw new Error("capture stage missing");
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1_000,
      bottom: 500,
      width: 1_000,
      height: 500,
      toJSON: () => ({}),
    });
    const pointer = (type: string, x: number, y: number) => {
      const event = new MouseEvent(type, {
        bubbles: true,
        button: 0,
        clientX: x,
        clientY: y,
      });
      Object.defineProperty(event, "pointerId", { value: 1 });
      fireEvent(stage, event);
    };
    pointer("pointerdown", 100, 100);
    pointer("pointermove", 400, 300);
    pointer("pointerup", 400, 300);
    await user.click(screen.getByRole("button", { name: /交给 Agent/ }));

    expect(await screen.findByText("capture.png")).toBeInTheDocument();
    expect(dialog).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Web Assist 对话" })).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "围绕选区提问" }), "检查截图证据");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));

    await waitFor(() => expect(artifacts.source.create).toHaveBeenCalledWith(screenshot));
    expect(agents.start).toHaveBeenCalledWith(expect.stringContaining("检查截图证据"), undefined, [
      artifacts.artifactId,
    ]);
    expect(screen.queryByText("capture.png")).not.toBeInTheDocument();
  });

  it("restores saved launcher and panel geometry from trusted settings", async () => {
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness(),
        pageLayout: {
          launcher: { x: 24, y: 32 },
          panel: { x: 140, y: 96, width: 520, height: 580 },
        },
      })),
      openSettings: vi.fn(async () => undefined),
      savePageLayout: vi.fn(async () => undefined),
    };

    render(<PageAgentApp extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());

    const launcher = screen.getByRole("button", { name: "打开 Web Assist" });
    await waitFor(() => {
      expect(launcher).toHaveStyle({ left: "24px", top: "32px" });
    });
    fireEvent.click(launcher);
    const panel = screen.getByRole("region", { name: "Web Assist 对话" }).parentElement;
    expect(panel).toHaveStyle({ left: "140px", top: "96px", width: "520px", height: "580px" });
  });

  it("saves panel geometry after a completed drag", async () => {
    const savePageLayout = vi.fn(async () => undefined);
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness(),
        pageLayout: {
          launcher: { x: 900, y: 680 },
          panel: { x: 140, y: 96, width: 520, height: 580 },
        },
      })),
      openSettings: vi.fn(async () => undefined),
      savePageLayout,
    };

    render(<PageAgentApp extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    const header = document.querySelector(".wa-chat-header");
    if (!(header instanceof HTMLElement)) throw new Error("Page Agent header is missing");

    fireEvent(header, new MouseEvent("pointerdown", { bubbles: true, clientX: 200, clientY: 120 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 240, clientY: 170 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true }));

    await waitFor(() =>
      expect(savePageLayout).toHaveBeenCalledWith({
        launcher: { x: 900, y: 680 },
        panel: { x: 180, y: 146, width: 520, height: 580 },
      }),
    );
  });

  it("moves and saves the launcher without opening the panel", async () => {
    const savePageLayout = vi.fn(async () => undefined);
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness(),
        pageLayout: { launcher: { x: 24, y: 32 } },
      })),
      openSettings: vi.fn(async () => undefined),
      savePageLayout,
    };

    render(<PageAgentApp extensionSource={extensionSource} />);
    const launcher = await screen.findByRole("button", { name: "打开 Web Assist" });
    await waitFor(() => expect(launcher).toHaveStyle({ left: "24px", top: "32px" }));

    fireEvent(launcher, new MouseEvent("pointerdown", { bubbles: true, clientX: 30, clientY: 40 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 70, clientY: 90 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true }));

    await waitFor(() =>
      expect(savePageLayout).toHaveBeenCalledWith({
        launcher: { x: 64, y: 82 },
      }),
    );
    expect(screen.queryByRole("region", { name: "Web Assist 对话" })).not.toBeInTheDocument();
  });

  it("loads page shortcuts on mount and hides the selection toolbar for the current site", async () => {
    const article = document.createElement("p");
    article.textContent = "由网站处理的选区";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const extensionSource = {
      readiness: vi.fn(async () =>
        extensionReadiness({
          ...defaultShortcuts,
          hostSelectionBySite: { [location.hostname]: true },
        }),
      ),
      openSettings: vi.fn(async () => undefined),
    };

    render(<PageAgentApp extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.pointerUp(document);

    expect(screen.queryByRole("toolbar", { name: /选中文本/ })).not.toBeInTheDocument();
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("uses configured panel and highlight shortcuts with the configured highlight color", async () => {
    const article = document.createElement("p");
    article.textContent = "快捷高亮文本";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const research = researchSource({
      createAnnotation: vi.fn(async (input) =>
        AnnotationRecordSchema.parse({
          id: createId("annotation"),
          pageKey: input.pageUrl,
          anchor: input.anchor,
          color: input.color,
          createdAt: 1,
          updatedAt: 1,
        }),
      ),
    });
    const extensionSource = {
      readiness: vi
        .fn()
        .mockResolvedValueOnce(extensionReadiness())
        .mockResolvedValue(
          extensionReadiness({
            ...defaultShortcuts,
            panel: "ctrl+shift+x",
            highlight: "alt+h",
            highlightColor: "green",
          }),
        ),
      openSettings: vi.fn(async () => undefined),
    };

    render(<PageAgentApp researchSource={research} extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    await act(async () => {
      await extensionSource.readiness.mock.results[0]?.value;
    });
    window.dispatchEvent(new Event("web-assist:settings-changed"));
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledTimes(2));
    await act(async () => {
      await extensionSource.readiness.mock.results[1]?.value;
    });
    fireEvent.keyDown(document, { key: "x", ctrlKey: true, shiftKey: true });
    expect(screen.getByRole("region", { name: "Web Assist 对话" })).toBeInTheDocument();

    fireEvent.pointerUp(document);
    fireEvent.keyDown(document, { key: "h", altKey: true });
    await waitFor(() =>
      expect(research.createAnnotation).toHaveBeenCalledWith(
        expect.objectContaining({ color: "green" }),
      ),
    );
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("opens annotation editing with the configured note shortcut and default color", async () => {
    const article = document.createElement("p");
    article.textContent = "快捷批注文本";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const extensionSource = {
      readiness: vi.fn(async () =>
        extensionReadiness({ ...defaultShortcuts, note: "ctrl+n", noteColor: "pink" }),
      ),
      openSettings: vi.fn(async () => undefined),
    };

    render(<PageAgentApp extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.pointerUp(document);
    fireEvent.keyDown(document, { key: "n", ctrlKey: true });

    expect(screen.getByRole("dialog", { name: "编辑批注" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "粉色批注" })).toBeChecked();
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("uses the configured translation shortcut for the active selection", async () => {
    const article = document.createElement("p");
    article.textContent = "translate with shortcut";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const research = researchSource({
      complete: vi.fn(async () => ({ text: "快捷键译文", model: "translation-model" })),
    });
    const extensionSource = {
      readiness: vi.fn(async () => extensionReadiness({ ...defaultShortcuts, translate: "alt+g" })),
      openSettings: vi.fn(async () => undefined),
    };

    render(<PageAgentApp researchSource={research} extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.pointerUp(document);
    fireEvent.keyDown(document, { key: "g", altKey: true });

    expect(await screen.findByText("快捷键译文")).toBeInTheDocument();
    expect(research.complete).toHaveBeenCalledWith({
      kind: "translate",
      text: "translate with shortcut",
      targetLanguage: "zh-CN",
      pageUrl: location.href,
    });
    expect(research.createResearchAnchor).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "translation",
        content: "快捷键译文",
        model: "translation-model",
        targetLanguage: "zh-CN",
      }),
    );
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("reloads page research records after SPA navigation", async () => {
    const originalUrl = location.href;
    const research = researchSource();
    render(<PageAgentApp researchSource={research} />);
    await waitFor(() => expect(research.listAnnotations).toHaveBeenCalledWith(originalUrl));

    history.pushState({}, "", "/spa-next");

    await waitFor(
      () => {
        expect(research.listAnnotations).toHaveBeenCalledWith(location.href);
        expect(research.listResearchAnchors).toHaveBeenCalledWith(location.href);
      },
      { timeout: 1_500 },
    );
    history.replaceState({}, "", new URL(originalUrl).pathname);
  });

  it("toggles the page Agent from the browser command event", () => {
    render(<PageAgentApp />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: { type: "web-assist.shell.toggle" },
        }),
      );
    });

    expect(screen.getByRole("region", { name: "Web Assist 对话" })).toBeInTheDocument();
  });

  it("opens the page Agent from an explicit browser command", () => {
    render(<PageAgentApp />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: { type: "web-assist.shell.open" },
        }),
      );
    });

    expect(screen.getByRole("region", { name: "Web Assist 对话" })).toBeInTheDocument();
  });

  it("uses the active conversation title in the compact page Agent header", async () => {
    const current = session("completed", ["页面研究会话", "已完成"]);
    render(
      <PageAgentApp
        agentSource={agentSource({
          current: vi.fn(async () => current),
          list: vi.fn(async () => [current]),
        })}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "打开 Web Assist" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));

    expect(await screen.findByRole("heading", { name: "页面研究会话" })).toBeInTheDocument();
  });

  it("renders persisted usage using the active model limits", async () => {
    const current = session("completed", ["页面研究会话", "已完成"]);
    const withUsage = {
      ...current,
      run: AgentRunSchema.parse({
        ...current.run,
        usage: {
          turns: 2,
          inputTokens: 900,
          outputTokens: 100,
          totalTokens: 1_000,
          lastTurnMs: 1_500,
        },
      }),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({
        providerConfigured: true,
        historyDisplayMode: "context" as const,
        showUsageStats: true,
        maxTurns: 2_000,
        contextWindow: 1_000_000,
        shortcuts: defaultShortcuts,
      })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        agentSource={agentSource({
          current: vi.fn(async () => withUsage),
          list: vi.fn(async () => [withUsage]),
        })}
        extensionSource={extensionSource}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));

    expect(await screen.findByRole("status", { name: "Agent 用量" })).toHaveTextContent(
      "轮次 2/2000",
    );
  });

  it("offers an explicit resume action for an interrupted durable run", async () => {
    const interrupted = session("waiting_model", ["继续检查页面"]);
    const recovered = {
      ...interrupted,
      run: AgentRunSchema.parse({ ...interrupted.run, status: "running", updatedAt: 3 }),
    };
    const source = agentSource({
      current: vi.fn(async () => interrupted),
      list: vi.fn(async () => [interrupted]),
      recoveryPending: vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false),
      resolveRecovery: vi.fn(async () => recovered),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    expect(await screen.findByText("检测到未完成任务")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "继续任务" }));

    await waitFor(() =>
      expect(source.resolveRecovery).toHaveBeenCalledWith(interrupted.run.id, "resume"),
    );
    expect(screen.queryByText("检测到未完成任务")).not.toBeInTheDocument();
  });

  it("allows recovery after reaching the display-only provider turn limit", async () => {
    const interrupted = session("waiting_model", ["继续检查页面"]);
    const atDisplayLimit: AgentSessionSnapshot = {
      ...interrupted,
      run: AgentRunSchema.parse({
        ...interrupted.run,
        usage: {
          turns: 1,
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 120,
          lastTurnMs: 500,
        },
      }),
    };
    const source = agentSource({
      current: vi.fn(async () => atDisplayLimit),
      list: vi.fn(async () => [atDisplayLimit]),
      recoveryPending: vi.fn(async () => true),
    });
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness(),
        maxTurns: 1,
      })),
      openSettings: vi.fn(async () => undefined),
    };
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} extensionSource={extensionSource} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));

    expect(await screen.findByRole("button", { name: "继续任务" })).toBeVisible();
  });

  it("opens Inline Agent for a browser context-menu selection", async () => {
    const article = document.createElement("p");
    article.textContent = "需要询问的文本";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    render(<PageAgentApp />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: {
            type: "web-assist.shell.ask-selection",
            selectionText: "需要询问的文本",
          },
        }),
      );
    });

    expect(screen.getByRole("textbox", { name: "围绕选区提问" })).toBeInTheDocument();
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("runs Inline questions through an isolated full Agent conversation", async () => {
    const started = session("completed", ["围绕选区分析", "内联完整 Agent 回答"]);
    const agents = agentSource({ start: vi.fn(async () => started) });
    const research = researchSource();
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={agents} researchSource={research} />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: {
            type: "web-assist.shell.ask-selection",
            selectionText: "需要深入检查的文本",
          },
        }),
      );
    });
    await user.type(screen.getByRole("textbox", { name: "围绕选区提问" }), "核对页面证据");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));

    await waitFor(() =>
      expect(agents.start).toHaveBeenCalledWith(
        expect.stringContaining("需要深入检查的文本"),
        undefined,
      ),
    );
    expect(agents.start).toHaveBeenCalledWith(expect.stringContaining("核对页面证据"), undefined);
    expect(research.complete).not.toHaveBeenCalled();
    expect(await screen.findByText("内联完整 Agent 回答")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "打开主会话" }));

    expect(agents.start).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("region", { name: "Web Assist 对话" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "围绕选区分析" })).toBeInTheDocument();
    expect(screen.getByText("内联完整 Agent 回答")).toBeInTheDocument();
  });

  it("keeps the Inline composer available and queues follow-up instructions while running", async () => {
    const started = session("running", ["正在核对选区"]);
    const queued = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: started.conversation.id,
      content: "补充核对链接来源",
      position: 0,
      createdAt: 3,
      updatedAt: 3,
    });
    const agents = agentSource({
      start: vi.fn(async () => started),
      enqueue: vi.fn(async () => queued),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={agents} researchSource={researchSource()} />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: {
            type: "web-assist.shell.ask-selection",
            selectionText: "需要持续检查的文本",
          },
        }),
      );
    });
    await user.type(screen.getByRole("textbox", { name: "围绕选区提问" }), "先检查页面");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));

    const composer = await screen.findByRole("textbox", { name: "围绕选区提问" });
    await user.clear(composer);
    await user.type(composer, "补充核对链接来源");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));

    await waitFor(() =>
      expect(agents.enqueue).toHaveBeenCalledWith(started.run.id, "补充核对链接来源"),
    );
    expect(screen.getByRole("region", { name: "待运行队列" })).toHaveTextContent(
      "补充核对链接来源",
    );
    expect(agents.start).toHaveBeenCalledTimes(1);
  });

  it("keeps an Inline message and attachment while its Agent run is active", async () => {
    const started = session("running", ["正在核对选区"]);
    const agents = agentSource({
      start: vi.fn(async () => started),
      enqueue: vi.fn(),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={agents} researchSource={researchSource()} />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: {
            type: "web-assist.shell.ask-selection",
            selectionText: "需要持续检查的文本",
          },
        }),
      );
    });
    const composer = screen.getByRole("textbox", { name: "围绕选区提问" });
    await user.type(composer, "先检查页面");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
    const file = new File(["evidence"], "inline-evidence.png", { type: "image/png" });
    await user.upload(screen.getByLabelText("添加 Inline 附件"), file);
    await user.type(composer, "结合图片继续核对");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));

    expect(agents.enqueue).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("带附件的消息请等待当前运行结束");
    expect(composer).toHaveValue("结合图片继续核对");
    expect(screen.getByText("inline-evidence.png")).toBeInTheDocument();
  });

  it("adds pasted images to the Inline attachment tray and lets the user remove them", () => {
    render(<PageAgentApp />);
    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: {
            type: "web-assist.shell.ask-selection",
            selectionText: "需要结合图片判断的文本",
          },
        }),
      );
    });
    const image = new File(["pixels"], "clipboard.png", { type: "image/png" });
    const composer = screen.getByRole("textbox", { name: "围绕选区提问" });

    fireEvent.paste(composer, {
      clipboardData: {
        items: [{ kind: "file", type: image.type, getAsFile: () => image }],
      },
    });

    expect(screen.getByText("clipboard.png")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "移除附件 clipboard.png" }));
    expect(screen.queryByText("clipboard.png")).not.toBeInTheDocument();
  });

  it("keeps Inline queue items and exposes every queue action failure", async () => {
    const started = session("running", ["正在核对选区"]);
    const first = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: started.conversation.id,
      content: "先核对链接来源",
      position: 0,
      createdAt: 3,
      updatedAt: 3,
    });
    const second = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: started.conversation.id,
      content: "再检查发布日期",
      position: 1,
      createdAt: 4,
      updatedAt: 4,
    });
    const agents = agentSource({
      start: vi.fn(async () => started),
      listQueue: vi.fn(async () => [first, second]),
      steerQueued: vi.fn(async () => {
        throw new Error("RPC unavailable");
      }),
      updateQueued: vi.fn(async () => {
        throw new Error("RPC unavailable");
      }),
      removeQueued: vi.fn(async () => {
        throw new Error("RPC unavailable");
      }),
      reorderQueue: vi.fn(async () => {
        throw new Error("RPC unavailable");
      }),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={agents} researchSource={researchSource()} />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: {
            type: "web-assist.shell.ask-selection",
            selectionText: "需要持续检查的文本",
          },
        }),
      );
    });
    await user.type(screen.getByRole("textbox", { name: "围绕选区提问" }), "开始检查");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
    const queue = await screen.findByRole("region", { name: "待运行队列" });

    await user.click(screen.getByRole("button", { name: "立即转向：先核对链接来源" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法立即调整方向");

    await user.click(screen.getByRole("button", { name: "编辑队列项：先核对链接来源" }));
    await user.clear(screen.getByRole("textbox", { name: "编辑队列项" }));
    await user.type(screen.getByRole("textbox", { name: "编辑队列项" }), "修改后的来源检查");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("无法编辑队列项"));

    await user.click(screen.getByRole("button", { name: "删除队列项：先核对链接来源" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("无法删除队列项"));

    await user.click(screen.getByRole("button", { name: "下移队列项：先核对链接来源" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("无法调整队列顺序"));
    expect(queue).toHaveTextContent("先核对链接来源");
    expect(queue).toHaveTextContent("再检查发布日期");
  });

  it("translates a browser context-menu selection inline", async () => {
    const research = researchSource({
      complete: vi.fn(async () => ({ text: "浏览器入口译文", model: "translation-model" })),
    });
    render(<PageAgentApp researchSource={research} />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: {
            type: "web-assist.shell.translate-selection",
            selectionText: "browser selection",
          },
        }),
      );
    });

    expect(await screen.findByText("浏览器入口译文")).toBeInTheDocument();
    expect(research.complete).toHaveBeenCalledWith({
      kind: "translate",
      text: "browser selection",
      targetLanguage: "zh-CN",
      pageUrl: location.href,
    });
  });

  it("persists a browser context-menu highlight from the live selection range", async () => {
    const article = document.createElement("p");
    article.textContent = "需要高亮的文本";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const research = researchSource({
      createAnnotation: vi.fn(async (input) =>
        AnnotationRecordSchema.parse({
          id: createId("annotation"),
          pageKey: input.pageUrl,
          anchor: input.anchor,
          color: input.color,
          createdAt: 1,
          updatedAt: 1,
        }),
      ),
    });
    render(<PageAgentApp researchSource={research} />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: {
            type: "web-assist.shell.highlight-selection",
            selectionText: "需要高亮的文本",
          },
        }),
      );
    });

    await waitFor(() =>
      expect(research.createAnnotation).toHaveBeenCalledWith(
        expect.objectContaining({
          pageUrl: location.href,
          color: "yellow",
          anchor: expect.objectContaining({ exact: "需要高亮的文本" }),
        }),
      ),
    );
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("persists attachments before starting the run and sends only artifact references", async () => {
    const source = agentSource({
      start: vi.fn(async () => session("running", ["分析附件"])),
    });
    const artifacts = artifactSource();
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} artifactSource={artifacts.source} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.upload(
      screen.getByLabelText("添加附件"),
      new File(["evidence"], "evidence.txt", { type: "text/plain" }),
    );
    await user.type(screen.getByRole("textbox", { name: "给 Agent 的指令" }), "分析附件");
    await user.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() => expect(artifacts.source.create).toHaveBeenCalledOnce());
    expect(source.start).toHaveBeenCalledWith("分析附件", undefined, [artifacts.artifactId]);
  });

  it("sends a safe page selection as transient main-Agent context", async () => {
    const article = document.createElement("p");
    article.textContent = "页面中的关键证据与补充说明";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 8);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const source = agentSource({
      start: vi.fn(async () => session("running", ["解释这段"])),
    });
    const user = userEvent.setup();

    render(<PageAgentApp agentSource={source} />);
    fireEvent.pointerUp(document);
    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.type(screen.getByRole("textbox", { name: "给 Agent 的指令" }), "解释这段");
    await user.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() =>
      expect(source.start).toHaveBeenCalledWith("解释这段", undefined, [], {
        selection: {
          text: "页面中的关键证据",
          elementTag: "p",
          elementText: "页面中的关键证据与补充说明",
        },
      }),
    );
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("translates a selection inline and promotes the result into the main conversation", async () => {
    const article = document.createElement("p");
    article.textContent = "需要翻译的文本";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const research = researchSource({
      complete: vi.fn(async () => ({ text: "Translated answer", model: "translation-model" })),
    });
    const source = agentSource({
      start: vi.fn(async () => session("running", ["继续讨论译文"])),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} researchSource={research} />);

    fireEvent.pointerUp(document);
    await user.click(await screen.findByRole("button", { name: "翻译选中文本" }));

    expect(await screen.findByText("Translated answer")).toBeInTheDocument();
    expect(research.complete).toHaveBeenCalledWith({
      kind: "translate",
      text: "需要翻译的文本",
      targetLanguage: "zh-CN",
      pageUrl: location.href,
    });
    await user.click(screen.getByRole("button", { name: "打开主会话" }));
    await waitFor(() =>
      expect(source.start).toHaveBeenCalledWith(
        expect.stringContaining("Translated answer"),
        undefined,
      ),
    );
  });

  it("retranslates an existing selection and updates the persisted anchor in place", async () => {
    const article = document.createElement("p");
    article.textContent = "需要重新翻译的文本";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const persisted = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      kind: "translation",
      pageKey: location.href,
      anchor: { exact: article.textContent, prefix: "", suffix: "", start: 0, end: 9 },
      content: "第一次译文",
      model: "translation-model",
      targetLanguage: "zh-CN",
      createdAt: 1,
      updatedAt: 1,
    });
    const complete = vi
      .fn()
      .mockResolvedValueOnce({ text: "第一次译文", model: "translation-model" })
      .mockResolvedValueOnce({ text: "第二次译文", model: "translation-model-2" });
    const research = researchSource({
      complete,
      createResearchAnchor: vi.fn(async () => persisted),
      updateResearchTranslation: vi.fn(async () => ({
        ...persisted,
        content: "第二次译文",
        model: "translation-model-2",
        updatedAt: 2,
      })),
    });
    const user = userEvent.setup();
    render(<PageAgentApp researchSource={research} />);

    fireEvent.pointerUp(document);
    await user.click(await screen.findByRole("button", { name: "翻译选中文本" }));
    expect(await screen.findByText("第一次译文")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重新翻译" }));

    expect(await screen.findByText("第二次译文")).toBeInTheDocument();
    expect(research.updateResearchTranslation).toHaveBeenCalledWith(persisted.id, {
      content: "第二次译文",
      model: "translation-model-2",
    });
    expect(research.createResearchAnchor).toHaveBeenCalledOnce();
  });

  it("updates and deletes persisted annotations from the page Agent", async () => {
    const annotation = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: location.href,
      anchor: { exact: "目标文本", prefix: "", suffix: "", start: 0, end: 4 },
      color: "yellow",
      note: "旧备注",
      createdAt: 1,
      updatedAt: 1,
    });
    const updated = AnnotationRecordSchema.parse({
      ...annotation,
      color: "blue",
      note: "新备注",
      updatedAt: 2,
    });
    const research = researchSource({
      listAnnotations: vi.fn(async () => [annotation]),
      updateAnnotation: vi.fn(async () => updated),
      deleteAnnotation: vi.fn(async () => undefined),
    });
    const user = userEvent.setup();
    render(<PageAgentApp researchSource={research} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.click(await screen.findByRole("button", { name: "会话列表" }));
    await user.click(screen.getByRole("menuitem", { name: "管理页面批注（1）" }));
    const summary = screen.getByText("目标文本").closest("button");
    if (!summary) throw new Error("annotation summary is missing");
    await user.click(summary);
    await user.selectOptions(screen.getByRole("combobox", { name: "编辑批注颜色" }), "blue");
    const note = screen.getByRole("textbox", { name: "编辑批注备注" });
    await user.clear(note);
    await user.type(note, "新备注");
    await user.click(screen.getByRole("button", { name: "保存批注修改" }));

    await waitFor(() =>
      expect(research.updateAnnotation).toHaveBeenCalledWith(annotation.id, {
        color: "blue",
        note: "新备注",
      }),
    );
    await user.click(screen.getByRole("button", { name: "删除批注 目标文本" }));
    await waitFor(() => expect(research.deleteAnnotation).toHaveBeenCalledWith(annotation.id));
  });
  it("starts a background run and refreshes its transcript from live run snapshots", async () => {
    const running = session("running", ["读取标题"]);
    const assistant = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: running.conversation.id,
      role: "assistant",
      content: "页面标题是 Example",
      createdAt: 3,
      updatedAt: 3,
    });
    const completed: AgentSessionSnapshot = {
      run: AgentRunSchema.parse({
        ...running.run,
        status: "completed",
        revision: 3,
        eventSequence: 3,
      }),
      conversation: ConversationSchema.parse({
        ...running.conversation,
        messageIds: [...running.conversation.messageIds, assistant.id],
        revision: 2,
      }),
      messages: [...running.messages, assistant],
    };
    let publish: (run: typeof running.run) => void = () => undefined;
    const source = agentSource({
      current: vi.fn(async () => undefined),
      start: vi.fn(async () => running),
      get: vi.fn(async () => completed),
      steer: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    });
    render(<PageAgentApp agentSource={source} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    fireEvent.change(screen.getByRole("textbox", { name: "给 Agent 的指令" }), {
      target: { value: "读取标题" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() => expect(source.start).toHaveBeenCalledWith("读取标题", undefined));
    act(() => publish(completed.run));
    await waitFor(() => expect(screen.getByText("页面标题是 Example")).toBeInTheDocument());
    await waitFor(() => expect(source.get).toHaveBeenCalledWith(running.run.id));
  });

  it("marks hidden tabs while a run is active and restores the site title and favicon on focus", async () => {
    const originalTitle = "E2E 工作台";
    document.title = originalTitle;
    const favicon = document.createElement("link");
    favicon.rel = "icon";
    favicon.setAttribute("href", "/favicon.ico");
    document.head.append(favicon);
    Object.defineProperty(document, "hidden", { configurable: true, value: true });

    const running = session("running", ["检查后台任务"]);
    const completed: AgentSessionSnapshot = {
      ...running,
      run: AgentRunSchema.parse({
        ...running.run,
        status: "completed",
        revision: 3,
        eventSequence: 3,
      }),
    };
    let publish: (run: typeof running.run) => void = () => undefined;
    const source = agentSource({
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      get: vi.fn(async () => completed),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    });

    render(<PageAgentApp agentSource={source} />);

    await waitFor(() => expect(document.title).toBe(`[运行中] ${originalTitle}`));
    expect(favicon.dataset.webAssistStatus).toBe("running");

    act(() => publish(completed.run));
    await waitFor(() => expect(document.title).toBe(`[完成] ${originalTitle}`));
    expect(favicon.dataset.webAssistStatus).toBe("success");

    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(document.title).toBe(originalTitle));
    expect(favicon.getAttribute("href")).toBe("/favicon.ico");

    Reflect.deleteProperty(document, "hidden");
    favicon.remove();
  });

  it("shows page toasts when a live Agent run completes", async () => {
    const running = session("running", ["检查页面"]);
    const completed: AgentSessionSnapshot = {
      ...running,
      run: AgentRunSchema.parse({
        ...running.run,
        status: "completed",
        revision: running.run.revision + 1,
        eventSequence: running.run.eventSequence + 1,
      }),
    };
    let publish: (run: typeof running.run) => void = () => undefined;
    const source = agentSource({
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      get: vi.fn(async () => completed),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    });

    render(<PageAgentApp agentSource={source} />);
    expect(screen.queryByText("Agent 任务已完成")).not.toBeInTheDocument();

    act(() => publish(completed.run));

    expect(await screen.findByText("Agent 任务已完成")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "页面通知" })).toBeInTheDocument();
  });

  it("shows a recovery toast for a live runtime_recovered event without a status change", async () => {
    const running = session("running", ["检查页面"]);
    const recovered = AgentRunSchema.parse({
      ...running.run,
      revision: running.run.revision + 1,
      eventSequence: running.run.eventSequence + 1,
    });
    let publish: (run: typeof running.run, eventType?: "runtime_recovered") => void = () =>
      undefined;
    const source = agentSource({
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      get: vi.fn(async () => ({ ...running, run: recovered })),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    });

    render(<PageAgentApp agentSource={source} />);
    await waitFor(() => expect(source.current).toHaveBeenCalledOnce());

    act(() => publish(recovered, "runtime_recovered"));

    expect(await screen.findByText("Agent 任务已恢复")).toBeInTheDocument();
  });

  it("shows a start failure instead of silently dropping the instruction", async () => {
    const source = agentSource({
      current: vi.fn(async () => undefined),
      start: vi.fn(async () => {
        throw new Error("请先配置活动模型服务");
      }),
      get: vi.fn(async () => undefined),
      steer: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      subscribe: () => () => undefined,
    });
    render(<PageAgentApp agentSource={source} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    fireEvent.change(screen.getByRole("textbox", { name: "给 Agent 的指令" }), {
      target: { value: "读取标题" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("请先配置活动模型服务");
  });

  it("shows actionable guidance when a background run fails", async () => {
    const failed = session("failed", ["读取标题"]);
    const source = agentSource({
      current: vi.fn(async () => failed),
      list: vi.fn(async () => [failed]),
    });

    render(<PageAgentApp agentSource={source} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Agent 运行失败，请检查模型配置和网络后重试",
    );
  });

  it("reports when the settings surface cannot be opened", async () => {
    const extensionSource = {
      readiness: vi.fn(async () => extensionReadiness()),
      openSettings: vi.fn(async () => {
        throw new Error("side panel unavailable");
      }),
    };
    render(<PageAgentApp extensionSource={extensionSource} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    expect(await screen.findByText("无法打开设置，请重新加载扩展后重试")).toBeInTheDocument();
  });

  it("loads, switches, creates, renames, and deletes page conversations through the source", async () => {
    const first = session("completed", ["读取标题", "页面标题是 Example"]);
    const second = session("completed", ["填写表单", "表单已填写"]);
    const draft = session("created", []);
    const renamed: AgentSessionSnapshot = {
      ...second,
      conversation: ConversationSchema.parse({
        ...second.conversation,
        title: "资料整理",
        revision: second.conversation.revision + 1,
      }),
    };
    const source = agentSource({
      current: vi.fn(async () => first),
      list: vi.fn(async () => [first, second]),
      create: vi.fn(async () => draft),
      rename: vi.fn(async () => renamed),
      delete: vi.fn(async () => undefined),
      fork: vi.fn(async () => draft),
      restart: vi.fn(async () => draft),
      start: vi.fn(async () => first),
      get: vi.fn(async () => first),
      steer: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      subscribe: () => () => undefined,
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    expect(await screen.findByText("页面标题是 Example")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "会话列表" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到 填写表单" }));
    expect(await screen.findByText("表单已填写")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "会话列表" }));
    await user.click(screen.getByRole("button", { name: "重命名 填写表单" }));
    const editor = screen.getByRole("textbox", { name: "重命名会话" });
    await user.clear(editor);
    await user.type(editor, "资料整理");
    await user.click(screen.getByRole("button", { name: "保存会话名称" }));
    await waitFor(() => expect(source.rename).toHaveBeenCalledWith(second.run.id, "资料整理"));

    await user.click(screen.getByRole("button", { name: "新建会话" }));
    await waitFor(() => expect(source.create).toHaveBeenCalledOnce());
    expect(screen.getByTestId("message-scroll-boundary")).toBeEmptyDOMElement();

    await user.click(screen.getByRole("button", { name: "会话列表" }));
    await user.click(screen.getByRole("button", { name: "删除 读取标题" }));
    await user.click(screen.getByRole("button", { name: "确认删除 读取标题" }));
    await waitFor(() => expect(source.delete).toHaveBeenCalledWith(first.run.id));
  });

  it("keeps one conversation entry when continuing it in a new run", async () => {
    const completed = session("completed", ["读取标题", "页面标题是 Example"]);
    const continued: AgentSessionSnapshot = {
      ...completed,
      run: AgentRunSchema.parse({
        ...completed.run,
        id: createId("run"),
        status: "running",
        revision: 1,
        eventSequence: 1,
        updatedAt: 4,
      }),
      conversation: ConversationSchema.parse({
        ...completed.conversation,
        updatedAt: 4,
        revision: completed.conversation.revision + 1,
      }),
    };
    const source = agentSource({
      current: vi.fn(async () => completed),
      list: vi.fn(async () => [completed]),
      start: vi.fn(async () => continued),
      get: vi.fn(async () => undefined),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await screen.findByText("页面标题是 Example");
    await user.type(screen.getByRole("textbox", { name: "给 Agent 的指令" }), "继续分析");
    await user.click(screen.getByRole("button", { name: "发送指令" }));
    await waitFor(() => expect(source.start).toHaveBeenCalledWith("继续分析", completed.run.id));
    await user.click(screen.getByRole("button", { name: "会话列表" }));

    expect(screen.getAllByRole("menuitem", { name: "切换到 读取标题" })).toHaveLength(1);
  });

  it("refreshes a background conversation without switching the visible transcript", async () => {
    const current = session("completed", ["读取标题", "页面标题是 Example"]);
    const background = session("completed", ["填写表单", "等待执行"]);
    const updated: AgentSessionSnapshot = {
      ...background,
      run: AgentRunSchema.parse({
        ...background.run,
        status: "running",
        revision: background.run.revision + 1,
        eventSequence: background.run.eventSequence + 1,
        updatedAt: 5,
      }),
      conversation: ConversationSchema.parse({
        ...background.conversation,
        updatedAt: 5,
        revision: background.conversation.revision + 1,
      }),
    };
    let publish: (run: typeof background.run) => void = () => undefined;
    const source = agentSource({
      current: vi.fn(async () => current),
      list: vi.fn(async () => [current, background]),
      get: vi.fn(async (runId) => (runId === background.run.id ? updated : undefined)),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    expect(await screen.findByText("页面标题是 Example")).toBeInTheDocument();
    act(() => publish(updated.run));
    await waitFor(() => expect(source.get).toHaveBeenCalledWith(background.run.id));
    expect(screen.getByText("页面标题是 Example")).toBeInTheDocument();
    expect(screen.queryByText("等待执行")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "会话列表" }));
    expect(screen.getByRole("menuitem", { name: "切换到 填写表单" })).toHaveTextContent("运行中");
  });

  it("maps raw provider errors to a Chinese recovery message", async () => {
    const source = agentSource({
      current: vi.fn(async () => undefined),
      start: vi.fn(async () => {
        throw new Error("NetworkError: failed to fetch provider-secret");
      }),
      get: vi.fn(async () => undefined),
      steer: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      subscribe: () => () => undefined,
    });
    render(<PageAgentApp agentSource={source} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    fireEvent.change(screen.getByRole("textbox", { name: "给 Agent 的指令" }), {
      target: { value: "读取标题" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Agent 启动失败，请检查模型连接后重试",
    );
    expect(screen.queryByText(/provider-secret/i)).not.toBeInTheDocument();
  });

  it("keeps the draft and opens settings instead of creating a run when no model is configured", async () => {
    const source = agentSource({
      current: vi.fn(async () => undefined),
      start: vi.fn(async () => session("running", ["不应启动"])),
      get: vi.fn(async () => undefined),
      steer: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      subscribe: () => () => undefined,
    });
    const extensionSource = {
      readiness: vi.fn(async () => ({
        providerConfigured: false,
        historyDisplayMode: "context" as const,
        showUsageStats: true,
        maxTurns: 2_000,
        contextWindow: 1_000_000,
        shortcuts: defaultShortcuts,
      })),
      openSettings: vi.fn(async () => undefined),
    };
    render(<PageAgentApp agentSource={source} extensionSource={extensionSource} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    const composer = screen.getByRole("textbox", { name: "给 Agent 的指令" });
    await waitFor(() =>
      expect(screen.getByText("配置模型后即可开始使用 Web Assist")).toBeInTheDocument(),
    );
    fireEvent.change(composer, { target: { value: "读取标题" } });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    expect(composer).toHaveValue("读取标题");
    expect(source.start).not.toHaveBeenCalled();
    expect(extensionSource.openSettings).toHaveBeenCalledOnce();
  });

  it("refreshes provider readiness when the page Agent opens after settings changed", async () => {
    const started = session("running", ["读取标题"]);
    const source = agentSource({ start: vi.fn(async () => started) });
    const extensionSource = {
      readiness: vi.fn(async () => ({
        providerConfigured: true,
        historyDisplayMode: "context" as const,
        showUsageStats: true,
        maxTurns: 2_000,
        contextWindow: 1_000_000,
        shortcuts: defaultShortcuts,
      })),
      openSettings: vi.fn(async () => undefined),
    };
    render(<PageAgentApp agentSource={source} extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());

    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByRole("textbox", { name: "给 Agent 的指令" }), {
      target: { value: "读取标题" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() => expect(source.start).toHaveBeenCalledWith("读取标题", undefined));
    expect(screen.queryByText("配置模型后即可开始使用 Web Assist")).not.toBeInTheDocument();
  });
});
