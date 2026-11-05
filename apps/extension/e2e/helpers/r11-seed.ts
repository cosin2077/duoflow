import type { BrowserContext } from "@playwright/test";
import {
  AgentSessionSnapshotSchema,
  createId,
  PageSourceResourceSchema,
  RuntimeTaskSchema,
  ToolCallSchema,
} from "@web-assist/contracts";

export const visualTime = new Date("2026-11-04T10:42:00Z").getTime();
export function visualSeeds(tabId: number) {
  const titles = [
    "总结 PR 改动并评论",
    "对比三款显示器价格",
    "填写注册表单",
    "导出表格为 CSV",
    "翻译 RFC 9110 第 3 章",
    "每日未读 issue 汇总",
  ];
  const snapshots = titles.map((title, index) => {
    const conversationId = createId("conversation");
    const historyTimes = [
      "2026-11-04T09:15:00Z",
      "2026-11-04T10:42:00Z",
      "2026-11-04T08:03:00Z",
      "2026-11-03T10:42:00Z",
      "2026-11-02T10:42:00Z",
      "2026-10-30T10:42:00Z",
    ];
    const updatedAt = new Date(historyTimes[index] ?? visualTime).getTime();
    const createdAt = index === 0 ? visualTime - 18_000 : updatedAt;
    const message = {
      id: createId("message"),
      conversationId,
      role: "user",
      content: "总结这个 PR 的改动，并帮我提交一条 review 评论",
      createdAt,
      updatedAt: createdAt,
    };
    const messages =
      index === 0
        ? [
            message,
            {
              ...message,
              id: createId("message"),
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: "read-1",
                  name: "page_snapshot",
                  arguments: {},
                  status: "committed",
                  durationMs: 500,
                },
                {
                  id: "read-2",
                  name: "get_page_text",
                  arguments: { selector: ".diff" },
                  status: "committed",
                  durationMs: 400,
                },
              ],
            },
            {
              ...message,
              id: createId("message"),
              role: "assistant",
              reasoning: "检查改动与测试覆盖。",
              traceDurationMs: 6000,
              content:
                "这个 PR 主要做了三件事：\n\n1. **迷你条**改为单行状态，运行中显示进度。\n2. 修复长回复时自动跟随失效。\n3. 补充 e2e：连续 8 次回复保持贴底。\n\n我已起草评论，提交前需要你确认。",
            },
          ]
        : [message];
    return AgentSessionSnapshotSchema.parse({
      run: {
        id: createId("run"),
        sessionId: createId("session"),
        conversationId,
        mode: "guarded",
        status: index === 0 ? "waiting_tool" : index === 2 ? "uncertain" : "completed",
        target: {
          tabId,
          frameId: 0,
          documentId: "r11-document",
          url: "https://github.com/cosin2077/web-assist/pull/42",
        },
        revision: 1,
        eventSequence: 1,
        createdAt,
        updatedAt,
        ...(index === 0
          ? { activity: { phase: "approval", detail: "等待你的确认", startedAt: createdAt } }
          : {}),
      },
      conversation: {
        id: conversationId,
        title,
        titleSource: "manual",
        messageIds: messages.map((m) => m.id),
        createdAt,
        updatedAt,
        revision: 1,
      },
      messages,
    });
  });
  const approval = ToolCallSchema.parse({
    id: createId("tool"),
    runId: snapshots[0]?.run.id,
    name: "click",
    arguments: { selector: "button#comment-submit" },
    capability: {
      scope: "page",
      effect: "external-write",
      risk: "high",
      executor: "content",
      replay: "never",
      permissions: [],
    },
    definitionDigest: "a".repeat(64),
    status: "planned",
    idempotencyKey: "r11-comment",
    approvalContext: {
      kind: "page_commit",
      action: "点击「Comment」",
      target: "button#comment-submit",
      formAction: "https://github.com/cosin2077/web-assist/pull/42",
      method: "POST",
      fields: [],
    },
    createdAt: visualTime - 18_000,
    updatedAt: visualTime,
  });
  const resources = [
    ["index.html", "html", "text/html", 42_000],
    ["main.4f2a.js", "script", "text/javascript", 318_000],
    ["app.css", "stylesheet", "text/css", 26_000],
    ["vendor.91c.js", "script", "text/javascript", 1_200_000],
  ].map(([name, kind, mimeType, size], i) =>
    PageSourceResourceSchema.parse({
      id: `r11-resource-${i}`,
      tabId,
      documentId: "r11-document",
      kind,
      source: "page",
      url: `https://github.com/${name}`,
      mimeType,
      size,
      sha256: "b".repeat(64),
      artifactId: createId("artifact"),
      capturedAt: visualTime - 120_000,
      availability: "available",
      redacted: false,
      truncated: false,
    }),
  );
  const overlay = {
    id: "r11-overlay",
    tabId,
    documentId: "r11-document",
    origin: "https://github.com",
    urlPattern: "https://github.com/*",
    kind: "css",
    code: ".advertisement { display: none; }",
    persistent: false,
    enabled: true,
    applications: [{ tabId, documentId: "r11-document" }],
    createdAt: visualTime,
    updatedAt: visualTime,
  };
  const runtimeTasks = [
    RuntimeTaskSchema.parse({
      id: "r11-daily-issues",
      pluginId: "r11-fixture",
      conversationId: snapshots[5]?.conversation.id,
      schedule: { type: "interval", intervalMs: 86_400_000 },
      action: {
        type: "agent",
        instruction: "每日 9:00 汇总未读 issue",
        trigger: "queue",
        allowSteer: false,
      },
      enabled: true,
      nextRunAt: visualTime + 86_400_000,
      lastStatus: "pending",
      misfire: "coalesce",
      failureCount: 0,
      createdAt: visualTime,
      updatedAt: visualTime,
    }),
  ];
  const taskSnapshots = [
    ["总结当前页面要点", "running", "https://github.com/cosin2077/web-assist/pull/42", 72_000],
    ["填写注册表单", "uncertain", "https://example.com/register", 120_000],
    ["对比三款显示器价格", "completed", "https://shop.example.com/monitors", 120_000],
    ["导出表格为 CSV", "completed", "https://sheet.app/table", 86_400_000],
  ].map(([title, status, url, elapsed], index) => {
    const template = snapshots[index];
    if (!template) throw new Error("Missing task template");
    return AgentSessionSnapshotSchema.parse({
      ...template,
      messages: template.messages.map((message) => ({
        ...message,
        createdAt: visualTime - Number(elapsed),
        updatedAt: visualTime - Number(elapsed),
      })),
      run: {
        ...template.run,
        id: createId("run"),
        status,
        createdAt: visualTime - Number(elapsed),
        updatedAt: visualTime - Number(elapsed),
        target: { ...template.run.target, url },
      },
      conversation: { ...template.conversation, title },
    });
  });
  return { snapshots, taskSnapshots, approval, resources, overlay, runtimeTasks };
}

/** Fixture-only RPC seeding, rendered by the installed production extension. */
export async function installVisualSeed(
  context: BrowserContext,
  tabId: number,
  running: boolean | "live",
) {
  const seed = visualSeeds(tabId);
  await context.addInitScript(
    ({ seed, running, time }) => {
      if (!location.pathname.endsWith("sidepanel.html")) return;
      if (running !== "live") Date.now = () => time;
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      if (running !== "live")
        chrome.runtime.sendMessage = (async (request: {
          id?: string;
          method?: string;
          params?: { runId?: string; resourceId?: string };
        }) => {
          const method = request.method;
          let value: unknown;
          if (method === "agent.current") value = running ? seed.snapshots[0] : null;
          else if (method === "agent.list")
            value = document.querySelector("#root")?.shadowRoot?.querySelector(".wa-r11-tasks")
              ? seed.taskSnapshots
              : seed.snapshots;
          else if (method === "agent.get")
            value = [...seed.snapshots, ...seed.taskSnapshots].find(
              (s) => s.run.id === request.params?.runId,
            );
          else if (method === "run.list") value = seed.taskSnapshots.map((s) => s.run);
          else if (method === "runtime.task.list") value = seed.runtimeTasks;
          else if (method === "agent.approval.get") value = running ? seed.approval : null;
          else if (method === "agent.queue.list") value = [];
          else if (method === "agent.recovery.get") value = false;
          else if (method === "page.source.list" || method === "page.source.capture")
            value = seed.resources;
          else if (method === "page.source.overlay.list") value = [seed.overlay];
          else if (method === "page.source.read")
            value = {
              resource: seed.resources.find((r) => r.id === request.params?.resourceId),
              startLine: 118,
              endLine: 122,
              text: "export function mountHud(root) {\n  const el = root.querySelector('#hud')\n  if (!el) return null\n  return render(el, state)\n}",
              hasMore: false,
            };
          else return send(request);
          return { version: 1, id: request.id, ok: true, value };
        }) as typeof chrome.runtime.sendMessage;
      const connect = chrome.runtime.connect.bind(chrome.runtime);
      chrome.runtime.connect = ((info: { name?: string }) => {
        if (info.name !== "web-assist.conversation-editors") return connect(info);
        const listeners = new Set<(message: unknown) => void>();
        return {
          name: info.name,
          onMessage: {
            addListener: (listener: (message: unknown) => void) => listeners.add(listener),
            removeListener: (listener: (message: unknown) => void) => listeners.delete(listener),
          },
          onDisconnect: { addListener() {}, removeListener() {} },
          disconnect() {},
          postMessage(message: { type?: string; requestId?: string; windowId?: number }) {
            queueMicrotask(() => {
              for (const listener of listeners)
                listener(
                  message.type === "hello"
                    ? { type: "welcome", windowId: message.windowId ?? 1 }
                    : { type: "result", requestId: message.requestId, ok: true },
                );
            });
          },
        };
      }) as typeof chrome.runtime.connect;
    },
    { seed, running, time: visualTime },
  );
}
