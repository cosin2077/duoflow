import { describe, expect, it } from "vitest";

import { createSkillRecordingController, SKILL_RECORDING_STORAGE_KEY } from "./skill-recording";

function createHarness(url = "https://example.test/profile/12345678?token=private#tab") {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const document = {
    addEventListener(type: string, listener: (event: Event) => void) {
      const entries = listeners.get(type) ?? new Set();
      entries.add(listener);
      listeners.set(type, entries);
    },
    removeEventListener(type: string, listener: (event: Event) => void) {
      listeners.get(type)?.delete(listener);
    },
  };
  const location = { href: url };
  const window = { location };
  const activeConversation = { value: undefined as string | undefined };
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  const emit = (type: string, target: EventTarget, isTrusted = true) => {
    const event = { type, target, isTrusted } as unknown as Event;
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  const makeController = () =>
    createSkillRecordingController({
      document,
      window,
      storage,
      getActiveConversationId: () => activeConversation.value,
      now: () => 100,
      makeId: () => "skill_demo_test",
    });
  return {
    activeConversation,
    document,
    emit,
    location,
    makeController,
    listeners,
    storage,
    values,
  };
}

describe("skill demo recording", () => {
  it("records only trusted semantic steps and parameter placeholders", () => {
    const harness = createHarness();
    const controller = harness.makeController();
    expect(controller.start({ goal: "导出报表", conversationId: "conversation-1" }).ok).toBe(true);

    const email = document.createElement("input");
    email.type = "text";
    email.name = "recipient";
    email.placeholder = "收件邮箱";
    email.value = "private@example.com";
    document.body.append(email);
    harness.emit("input", email, false);
    harness.emit("input", email);
    harness.emit("input", email);

    const button = document.createElement("button");
    button.textContent = "导出报表";
    document.body.append(button);
    harness.emit("click", button);
    harness.emit("input", email);

    const password = document.createElement("input");
    password.type = "password";
    password.name = "password";
    document.body.append(password);
    harness.emit("input", password);

    const state = controller.state();
    expect(state?.steps.map(({ action }) => action)).toEqual(["input", "click", "input"]);
    expect(state?.steps[0]?.edits).toBe(2);
    expect(state?.steps[0]?.parameter).toBe(state?.steps[2]?.parameter);
    const serialized = JSON.stringify(state);
    expect(serialized).not.toMatch(/private@example\.com|password"/u);
    expect(serialized).not.toMatch(/token=private|12345678/u);
    expect(serialized).toContain("https://example.test/profile/:id");

    expect(controller.pause().ok).toBe(true);
    expect([...harness.listeners.values()].reduce((count, values) => count + values.size, 0)).toBe(
      0,
    );
    expect(controller.resume().ok).toBe(true);
    expect(controller.cancel().ok).toBe(true);
    expect(harness.values.size).toBe(0);
  });

  it("restores a recording after reload as paused and keeps its interruption marker", () => {
    const harness = createHarness("https://example.test/task");
    const first = harness.makeController();
    expect(first.start({ goal: "完成任务", conversationId: "conversation-2" }).ok).toBe(true);
    first.dispose();

    const second = harness.makeController();
    expect(second.state()).toMatchObject({ status: "paused", interrupted: true, incomplete: true });
    expect(second.resume().ok).toBe(true);
    expect(second.state()?.interrupted).toBe(true);
    expect(second.stop().state?.status).toBe("stopped");
    expect(harness.values.has(SKILL_RECORDING_STORAGE_KEY)).toBe(true);
  });

  it("redacts Chinese and English credentials from recorded target text", () => {
    const harness = createHarness("https://example.test/form");
    const controller = harness.makeController();
    expect(controller.start({ goal: "提交表单", conversationId: "conversation-3" }).ok).toBe(true);
    const button = document.createElement("button");
    button.textContent = "验证码 123456 · one-time code is 731942 · password is hunter2";
    document.body.append(button);
    harness.emit("click", button);

    const serialized = JSON.stringify(controller.state());
    expect(serialized).toContain("验证码 [敏感值已省略]");
    expect(serialized).not.toMatch(/123456|731942|hunter2/u);
  });

  it("records editable hosts without persisting editor contents and ignores explicit contenteditable=false", () => {
    const harness = createHarness("https://example.test/editor");
    const controller = harness.makeController();
    expect(controller.start({ goal: "编辑备注", conversationId: "conversation-editor" }).ok).toBe(
      true,
    );

    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "plaintext-only");
    editor.setAttribute("aria-label", "备注内容");
    const editorChild = document.createElement("span");
    editorChild.textContent = "Quarterly forecast for Project Apollo";
    editor.append(editorChild);
    document.body.append(editor);
    harness.emit("input", editorChild);
    harness.emit("click", editorChild);

    const notEditable = document.createElement("div");
    notEditable.setAttribute("contenteditable", "false");
    notEditable.setAttribute("aria-label", "只读说明");
    const readOnlyChild = document.createElement("span");
    readOnlyChild.textContent = "Do not record this read-only text";
    notEditable.append(readOnlyChild);
    document.body.append(notEditable);
    harness.emit("input", readOnlyChild);
    harness.emit("click", readOnlyChild);

    const serialized = JSON.stringify(controller.state());
    expect(controller.state()?.steps.map(({ action }) => action)).toEqual(["input", "click"]);
    expect(serialized).toContain("备注内容");
    expect(serialized).not.toContain("Quarterly forecast for Project Apollo");
    expect(serialized).not.toContain("Do not record this read-only text");
    expect([...harness.values.values()].join("\n")).not.toContain(
      "Quarterly forecast for Project Apollo",
    );
  });

  it("filters nested sensitive controls before resolving the editable host", () => {
    const harness = createHarness("https://example.test/editor");
    const controller = harness.makeController();
    expect(controller.start({ goal: "编辑备注", conversationId: "conversation-editor" }).ok).toBe(
      true,
    );

    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    editor.setAttribute("aria-label", "备注内容");

    const ordinaryInput = document.createElement("input");
    ordinaryInput.name = "search-note";
    editor.append(ordinaryInput);

    const password = document.createElement("input");
    password.type = "password";
    editor.append(password);

    const oneTimeCode = document.createElement("input");
    oneTimeCode.autocomplete = "one-time-code";
    editor.append(oneTimeCode);
    document.body.append(editor);

    harness.emit("input", ordinaryInput);
    harness.emit("click", ordinaryInput);
    for (const field of [password, oneTimeCode]) {
      harness.emit("input", field);
      harness.emit("change", field);
      harness.emit("click", field);
    }

    expect(controller.state()?.steps.map(({ action }) => action)).toEqual(["input", "click"]);
    expect(controller.state()?.steps.every(({ target }) => target?.tag === "input")).toBe(true);
    expect(JSON.stringify(controller.state())).not.toMatch(/password|one-time-code/u);
    expect([...harness.values.values()].join("\n")).not.toMatch(/password|one-time-code/u);
  });

  it("pauses and isolates a recording when its active conversation changes", () => {
    const harness = createHarness("https://example.test/form");
    harness.activeConversation.value = "conversation-4";
    const controller = harness.makeController();
    expect(controller.start({ goal: "更新资料", conversationId: "conversation-4" }).ok).toBe(true);

    harness.activeConversation.value = "conversation-5";
    expect(controller.conversationChanged("conversation-5")).toBe(true);
    const button = document.createElement("button");
    button.textContent = "保存";
    document.body.append(button);
    harness.emit("click", button);
    expect(controller.state()).toMatchObject({
      status: "paused",
      incomplete: true,
      steps: [],
      warnings: expect.arrayContaining([expect.stringContaining("切换会话")]),
    });
    expect(controller.resume()).toMatchObject({ ok: false, code: "recording_session_mismatch" });
    expect(
      controller.start({ goal: "开始另一项任务", conversationId: "conversation-5" }),
    ).toMatchObject({ ok: false, code: "recording_session_mismatch" });

    harness.activeConversation.value = "conversation-4";
    expect(controller.resume().ok).toBe(true);
    expect(controller.cancel().ok).toBe(true);
  });

  it("blocks a new recording until a stopped recording is saved or cancelled", () => {
    const harness = createHarness("https://example.test/recording");
    const controller = harness.makeController();
    expect(controller.start({ goal: "保存这次演示", conversationId: "conversation-1" }).ok).toBe(
      true,
    );
    expect(controller.stop().ok).toBe(true);
    expect(controller.start({ goal: "新演示", conversationId: "conversation-1" })).toMatchObject({
      ok: false,
      code: "recording_save_pending",
    });

    expect(
      controller.setArtifact({
        fileRef: "file_ref_1",
        path: "skills/recordings/skill_demo_test.json",
        revision: "rev_1",
      }).ok,
    ).toBe(true);
    expect(controller.start({ goal: "新演示", conversationId: "conversation-1" }).ok).toBe(true);
  });

  it("rolls back the artifact binding when session storage cannot persist it", () => {
    const harness = createHarness("https://example.test/recording");
    const controller = harness.makeController();
    expect(controller.start({ goal: "保存这次演示", conversationId: "conversation-1" }).ok).toBe(
      true,
    );
    expect(controller.stop().ok).toBe(true);
    const setItem = harness.storage.setItem;
    let shouldFail = true;
    harness.storage.setItem = (key, value) => {
      if (shouldFail) {
        shouldFail = false;
        throw new Error("session storage full");
      }
      return setItem(key, value);
    };

    expect(
      controller.setArtifact({
        fileRef: "file_ref_1",
        path: "skills/recordings/skill_demo_test.json",
        revision: "rev_1",
      }),
    ).toMatchObject({ ok: false });
    expect(controller.state()).toMatchObject({ status: "stopped" });
    expect(controller.state()).not.toHaveProperty("artifact");
    expect(controller.start({ goal: "新演示", conversationId: "conversation-1" })).toMatchObject({
      ok: false,
      code: "recording_save_pending",
    });
  });
});
