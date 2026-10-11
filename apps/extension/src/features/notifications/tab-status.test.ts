import {
  type AgentRun,
  AgentRunSchema,
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabStatusController } from "./tab-status";

const controllers: TabStatusController[] = [];
const originalIcon = "data:image/png;base64,AQID";
function session(status: AgentRun["status"] = "running") {
  const conversationId = createId("conversation");
  const run = AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId,
    mode: "guarded",
    status,
    revision: 1,
    eventSequence: 1,
    createdAt: 1,
    updatedAt: 1,
    target: { tabId: 7, frameId: 0, documentId: "document-1", url: "https://example.test/" },
  });
  const messages: CanonicalMessage[] = [
    CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "任务",
      createdAt: 1,
      updatedAt: 1,
    }),
  ];
  return { run, messages };
}
function waiting(s = session("completed")) {
  s.messages.push(
    CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: s.run.conversationId,
      role: "system",
      kind: "notice",
      noticeLevel: "info",
      content: "请选择",
      createdAt: 2,
      updatedAt: 2,
      userInput: {
        id: createId("tool"),
        kind: "form",
        conversationId: s.run.conversationId,
        runId: s.run.id,
        taskCycleId: s.messages[0]?.id,
        target: s.run.target,
        spec: { title: "选择", fields: [{ id: "name", type: "text", label: "姓名" }] },
        status: "pending",
        revision: 1,
      },
    }),
  );
  return s;
}
function harness(load = vi.fn(async () => originalIcon)) {
  document.title = "站点 [完成] 原文";
  document.head.querySelectorAll('link[rel~="icon"]').forEach((link) => {
    link.remove();
  });
  const link = document.createElement("link");
  link.rel = "icon";
  link.href = "/favicon.ico";
  link.type = "image/x-icon";
  document.head.append(link);
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  const controller = new TabStatusController(document, load);
  controllers.push(controller);
  return { controller, link, load };
}
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
function svg(link: HTMLLinkElement) {
  return decodeURIComponent(link.href.split(",").slice(1).join(","));
}
afterEach(() => {
  controllers.splice(0).forEach((c) => {
    c.dispose();
  });
  Reflect.deleteProperty(document, "hidden");
  document.head.querySelectorAll('link[rel~="icon"]').forEach((link) => {
    link.remove();
  });
});
describe("0.79.8 tab status", () => {
  it("keeps the site icon and title while running, prioritizes approval, and restores on focus", async () => {
    const { controller, link, load } = harness();
    const s = session();
    controller.update([s]);
    await flush();
    expect(document.title).toBe("站点 [完成] 原文");
    expect(svg(link)).toContain(originalIcon);
    expect(svg(link)).toContain('cx="27" cy="27" r="4"');
    expect(svg(link)).toContain("#3b6de3");
    controller.update([
      { ...s, run: { ...s.run, activity: { phase: "approval", detail: "确认", startedAt: 1 } } },
      waiting(),
    ]);
    await flush();
    expect(document.title).toBe("[需确认] 站点 [完成] 原文");
    expect(link.dataset.webAssistStatus).toBe("approval");
    expect(load).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(document.title).toBe("站点 [完成] 原文");
    expect(link.getAttribute("href")).toBe("/favicon.ico");
    expect(link.type).toBe("image/x-icon");
  });
  it("shows persisted pending input and ignores stale cycles and stopped tasks", () => {
    const { controller, link } = harness();
    const s = waiting();
    controller.update([s]);
    expect(document.title).toBe("[需回复] 站点 [完成] 原文");
    expect(link.dataset.webAssistStatus).toBe("input");
    controller.update([{ ...s, run: { ...s.run, status: "aborted" } }]);
    expect(document.title).toBe("站点 [完成] 原文");
    s.messages.push(
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: s.run.conversationId,
        role: "user",
        content: "新任务",
        createdAt: 3,
        updatedAt: 3,
      }),
    );
    controller.update([s]);
    expect(document.title).toBe("站点 [完成] 原文");
  });
  it("retains an earlier parallel failure until all active tasks finish and resets the next batch", () => {
    const { controller, link } = harness();
    const a = session();
    const b = session();
    controller.update([a, b]);
    controller.update([{ ...a, run: { ...a.run, status: "failed" } }, b]);
    expect(link.dataset.webAssistStatus).toBe("running");
    controller.update([
      { ...a, run: { ...a.run, status: "failed" } },
      { ...b, run: { ...b.run, status: "completed" } },
    ]);
    expect(document.title).toBe("[失败] 站点 [完成] 原文");
    const c = session();
    controller.update([c]);
    controller.update([{ ...c, run: { ...c.run, status: "completed" } }]);
    expect(document.title).toBe("[完成] 站点 [完成] 原文");
  });
  it("does not treat asking for input or a user stop as a successful task", () => {
    const { controller } = harness();
    const s = session();
    controller.update([s]);
    const pending = waiting({
      ...s,
      run: { ...s.run, status: "completed" },
      messages: [...s.messages],
    });
    controller.update([pending]);
    expect(document.title).toContain("[需回复]");
    controller.update([
      {
        ...pending,
        messages: pending.messages.map((m) =>
          m.userInput ? { ...m, userInput: { ...m.userInput, status: "cancelled" } } : m,
        ),
      },
    ]);
    expect(document.title).toBe("站点 [完成] 原文");
  });
  it("tracks host title, icon updates and replacement heads without stacking prefixes", async () => {
    const { controller, link } = harness();
    const s = session();
    controller.update([s]);
    controller.update([{ ...s, run: { ...s.run, status: "completed" } }]);
    await flush();
    document.title = `⏳[3秒后刷新] ${document.title}`;
    link.setAttribute("href", "/new.ico");
    await flush();
    expect(document.title).toBe("[完成] ⏳[3秒后刷新] 站点 [完成] 原文");
    const replacement = document.createElement("link");
    replacement.rel = "icon";
    replacement.href = "/replacement.ico";
    link.replaceWith(replacement);
    await flush();
    expect(replacement.dataset.webAssistStatus).toBe("success");
    controller.dispose();
    expect(document.title).toBe("⏳[3秒后刷新] 站点 [完成] 原文");
    expect(replacement.getAttribute("href")).toBe("/replacement.ico");
  });
  it("never applies a stale icon load after a state change or focus", async () => {
    let resolve!: (value: string) => void;
    const { controller, link } = harness(
      vi.fn(
        () =>
          new Promise<string>((r) => {
            resolve = r;
          }),
      ),
    );
    const s = session();
    controller.update([s]);
    await flush();
    controller.update([{ ...s, run: { ...s.run, status: "failed" } }]);
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
    resolve(originalIcon);
    await flush();
    expect(link.getAttribute("href")).toBe("/favicon.ico");
    expect(link.dataset.webAssistStatus).toBeUndefined();
  });
  it("preserves host writes that arrive just before disposal and removes only owned fallback icons", async () => {
    const { controller, link } = harness();
    controller.update([session()]);
    await flush();
    link.setAttribute("href", "/last.ico");
    document.title = "最后标题";
    controller.dispose();
    expect(link.getAttribute("href")).toBe("/last.ico");
    expect(document.title).toBe("最后标题");
    link.remove();
    const c = new TabStatusController(document, async () => originalIcon);
    controllers.push(c);
    c.update([session()]);
    expect(document.querySelector('link[rel="icon"]')).not.toBeNull();
    c.dispose();
    expect(document.querySelector('link[rel="icon"]')).toBeNull();
  });
});
