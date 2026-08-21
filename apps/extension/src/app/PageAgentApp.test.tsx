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
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentSource } from "../features/agent/source";
import type { ArtifactSource } from "../features/artifacts/source";
import type { ResearchSource } from "../features/research/source";
import { PageAgentApp } from "./PageAgentApp";

afterEach(cleanup);

function session(
  status: "created" | "running" | "completed" | "failed",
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
    fork: vi.fn(async () => session("created", [])),
    restart: vi.fn(async () => session("running", [])),
    get: vi.fn(async () => undefined),
    steer: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    subscribe: () => () => undefined,
    ...overrides,
  };
}

function researchSource(overrides: Partial<ResearchSource> = {}): ResearchSource {
  return {
    listAnnotations: vi.fn(async () => []),
    createAnnotation: vi.fn(async () => {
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

describe("PageAgentApp agent workflow", () => {
  it("persists attachments before starting the run and sends only artifact references", async () => {
    const artifactId = ArtifactIdSchema.parse("artifact_00000000-0000-4000-8000-000000000001");
    const source = agentSource({
      start: vi.fn(async () => session("running", ["分析附件"])),
    });
    const artifacts: ArtifactSource = {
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
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} artifactSource={artifacts} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.upload(
      screen.getByLabelText("添加附件"),
      new File(["evidence"], "evidence.txt", { type: "text/plain" }),
    );
    await user.type(screen.getByRole("textbox", { name: "给 Agent 的指令" }), "分析附件");
    await user.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() => expect(artifacts.create).toHaveBeenCalledOnce());
    expect(source.start).toHaveBeenCalledWith("分析附件", undefined, [artifactId]);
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
    await user.click(screen.getByRole("button", { name: "转到主会话" }));
    await waitFor(() =>
      expect(source.start).toHaveBeenCalledWith(
        expect.stringContaining("Translated answer"),
        undefined,
      ),
    );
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
    await user.click(await screen.findByRole("button", { name: "管理批注（1）" }));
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

    expect(await screen.findByText("读取标题")).toBeInTheDocument();
    act(() => publish(completed.run));
    await waitFor(() => expect(screen.getByText("页面标题是 Example")).toBeInTheDocument());
    await waitFor(() => expect(source.get).toHaveBeenCalledWith(running.run.id));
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
    expect(screen.getByRole("heading", { name: "告诉我你想完成什么" })).toBeInTheDocument();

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
      readiness: vi.fn(async () => ({ providerConfigured: false })),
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
      readiness: vi.fn(async () => ({ providerConfigured: true })),
      openSettings: vi.fn(async () => undefined),
    };
    render(<PageAgentApp agentSource={source} extensionSource={extensionSource} />);
    expect(extensionSource.readiness).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByRole("textbox", { name: "给 Agent 的指令" }), {
      target: { value: "读取标题" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() => expect(source.start).toHaveBeenCalledWith("读取标题", undefined));
    expect(screen.queryByText("配置模型后即可开始使用 Web Assist")).not.toBeInTheDocument();
  });
});
