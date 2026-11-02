import {
  type AgentRun,
  AgentRunSchema,
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { TabStatusController } from "./tab-status";

const controllers: TabStatusController[] = [];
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
function harness() {
  document.title = "站点 [完成] 原文";
  document.head.querySelectorAll('link[rel~="icon"]').forEach((link) => {
    link.remove();
  });
  const link = document.createElement("link");
  link.rel = "icon";
  link.setAttribute("href", "/favicon.ico");
  link.type = "image/x-icon";
  document.head.append(link);
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  const controller = new TabStatusController(document);
  controllers.push(controller);
  return { controller, link };
}
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
afterEach(() => {
  controllers.splice(0).forEach((c) => {
    c.dispose();
  });
  Reflect.deleteProperty(document, "hidden");
  document.head.querySelectorAll('link[rel~="icon"], meta[http-equiv]').forEach((link) => {
    link.remove();
  });
});
describe("title-only tab status", () => {
  it.each([false, true])("never changes a favicon, including with strict CSP (%s)", (strict) => {
    const { controller, link } = harness();
    if (strict) {
      const meta = document.createElement("meta");
      meta.httpEquiv = "Content-Security-Policy";
      meta.content = "img-src 'self'";
      document.head.append(meta);
    }
    const original = link.outerHTML;
    const current = session();
    controller.update([current]);
    controller.update([{ ...current, run: { ...current.run, status: "completed" } }]);
    expect(link.outerHTML).toBe(original);
    expect(document.title).toBe("[完成] 站点 [完成] 原文");
    controller.dispose();
    expect(link.outerHTML).toBe(original);
  });
  it("does not create fallback icons or modify foreground titles", () => {
    const { controller, link } = harness();
    link.remove();
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    const current = session();
    controller.update([current]);
    controller.update([{ ...current, run: { ...current.run, status: "completed" } }]);
    expect(document.title).toBe("站点 [完成] 原文");
    expect(document.querySelector('link[rel~="icon"]')).toBeNull();
  });
  it("keeps running titles unchanged and prioritizes approval over pending input", () => {
    const { controller } = harness();
    const current = session();
    controller.update([current]);
    expect(document.title).toBe("站点 [完成] 原文");
    controller.update([
      {
        ...current,
        run: { ...current.run, activity: { phase: "approval", detail: "确认", startedAt: 1 } },
      },
      waiting(),
    ]);
    expect(document.title).toBe("[需确认] 站点 [完成] 原文");
  });
  it.each(["focus", "pageshow", "visibilitychange"])(
    "restores the latest host title on %s",
    async (event) => {
      const { controller, link } = harness();
      const current = session();
      controller.update([current]);
      controller.update([{ ...current, run: { ...current.run, status: "completed" } }]);
      document.title = `倒计时 ${document.title}`;
      await flush();
      expect(document.title).toBe("[完成] 倒计时 站点 [完成] 原文");
      link.setAttribute("href", "/new.ico");
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      (event === "visibilitychange" ? document : window).dispatchEvent(new Event(event));
      expect(document.title).toBe("倒计时 站点 [完成] 原文");
      expect(link.getAttribute("href")).toBe("/new.ico");
    },
  );
  it("ignores mutations outside the title element", async () => {
    const { controller } = harness();
    const s = session();
    controller.update([s]);
    controller.update([{ ...s, run: { ...s.run, status: "completed" } }]);
    expect(document.title).toBe("[完成] 站点 [完成] 原文");

    // A busy host page mutates constantly; only the title can change the managed title.
    const noise = document.createElement("div");
    document.body.append(noise);
    noise.textContent = "流式内容";
    await flush();
    expect(document.title).toBe("[完成] 站点 [完成] 原文");

    // A real title change is still picked up, so the narrowing must not lose functionality.
    document.title = "倒计时更新";
    await flush();
    expect(document.title).toBe("[完成] 倒计时更新");
    noise.remove();
  });
  it("preserves a host title write just before disposal", () => {
    const { controller } = harness();
    controller.update([waiting()]);
    document.title = "主站新标题";
    controller.dispose();
    expect(document.title).toBe("主站新标题");
  });
  it("shows persisted pending input and ignores stale cycles and stopped tasks", () => {
    const { controller } = harness();
    const s = waiting();
    controller.update([s]);
    expect(document.title).toBe("[需回复] 站点 [完成] 原文");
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
    const { controller } = harness();
    const a = session();
    const b = session();
    controller.update([a, b]);
    controller.update([{ ...a, run: { ...a.run, status: "failed" } }, b]);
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
});
