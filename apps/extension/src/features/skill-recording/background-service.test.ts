import { describe, expect, it, vi } from "vitest";
import {
  buildSkillSynthesisPrompt,
  SkillRecordingBackgroundService,
  type SkillRecordingSessionStorage,
} from "./background-service";
import type { SkillRecordingSession } from "./types";

function createMemoryStorage(): SkillRecordingSessionStorage {
  const map = new Map<string, unknown>();
  return {
    async get(key) {
      return map.get(key);
    },
    async set(key, value) {
      map.set(key, structuredClone(value));
    },
    async remove(key) {
      map.delete(key);
    },
  };
}

describe("SkillRecordingBackgroundService", () => {
  it("supports cross-page & opener-tab recording, step coalescing, redundant click pruning, live edits, and stop with artifact", async () => {
    const storage = createMemoryStorage();
    const broadcasts: Array<SkillRecordingSession | null> = [];
    const finishedCalls: Array<{ session: SkillRecordingSession; prompt: string }> = [];
    let tick = 1000;
    let seq = 0;

    const service = new SkillRecordingBackgroundService({
      storage,
      now: () => (tick += 100),
      makeId: (prefix) => `${prefix}_${++seq}`,
      onBroadcast: (state) => broadcasts.push(state),
      onFinished: (session, prompt) => finishedCalls.push({ session, prompt }),
      artifactWriter: {
        async saveRecording(session) {
          return {
            fileRef: `file_${session.id}`,
            path: `recordings/${session.id}.json`,
            revision: "rev_1",
          };
        },
      },
    });

    const started = await service.start({
      conversationId: "conv-1",
      goal: "每周提报工时",
      tabId: 10,
      pageUrl: "https://oa.example.test/timesheet?token=secret",
    });
    expect(started.ok).toBe(true);
    expect(started.state?.pageUrl).toBe("https://oa.example.test/timesheet");
    expect(started.state?.trackedTabIds).toEqual([10]);

    // Consecutive inputs on the same control coalesce into 1 step.
    await service.appendStep({
      tabId: 10,
      coalesceKey: "input:project",
      step: {
        action: "input",
        target: { tag: "input", name: "项目名称", selector: "#project" },
        instruction: "在“项目名称”输入",
        parameter: "input1",
        isParameter: true,
        sampleValue: "Web",
      },
    });
    await service.appendStep({
      tabId: 10,
      coalesceKey: "input:project",
      step: {
        action: "input",
        target: { tag: "input", name: "项目名称", selector: "#project" },
        instruction: "在“项目名称”输入",
        parameter: "input1",
        isParameter: true,
        sampleValue: "Web Assist",
      },
    });

    // Clicking a select then changing it prunes the redundant click.
    await service.appendStep({
      tabId: 10,
      step: {
        action: "click",
        target: { tag: "select", name: "状态", selector: "#status" },
        instruction: "点击“状态”",
      },
    });
    await service.appendStep({
      tabId: 10,
      coalesceKey: "select:status",
      step: {
        action: "select",
        target: { tag: "select", name: "状态", selector: "#status" },
        instruction: "在“状态”选择“已审核”",
        isParameter: false,
        sampleValue: "已审核",
      },
    });

    // Cross-page navigation in tracked tab records navigate automatically.
    const navRecorded = await service.recordNavigation({
      tabId: 10,
      url: "https://oa.example.test/timesheet/confirm/999999?key=abc",
    });
    expect(navRecorded).toBe(true);

    // New tab opened from tracked tab joins trackedTabIds automatically.
    const trackedNew = await service.trackOpenerTab({ tabId: 11, openerTabId: 10 });
    expect(trackedNew).toBe(true);

    // Step in the new tab is accepted!
    const newTabStep = await service.appendStep({
      tabId: 11,
      step: {
        action: "click",
        target: { tag: "button", name: "确认提交" },
        instruction: "点击“确认提交”",
      },
    });
    expect(newTabStep.ok).toBe(true);

    const active = await service.getState({ conversationId: "conv-1" });
    expect(active?.steps.map((s) => s.action)).toEqual(["input", "select", "navigate", "click"]);
    expect(active?.steps[0]?.edits).toBe(2);
    expect(active?.steps[0]?.sampleValue).toBe("Web Assist");

    // Live edit: add note and toggle parameter on step 2 (select), delete navigate step.
    const selectStepId = active!.steps[1]!.id;
    const navStepId = active!.steps[2]!.id;
    await service.updateStep({
      conversationId: "conv-1",
      stepId: selectStepId,
      note: "这里固定选已审核",
      isParameter: false,
    });
    await service.deleteStep({ conversationId: "conv-1", stepId: navStepId });

    // Simulate SW restart: new instance hydrates cleanly from storage!
    const rehydrated = new SkillRecordingBackgroundService({
      storage,
      now: () => (tick += 100),
      makeId: (prefix) => `${prefix}_${++seq}`,
      onFinished: (session, prompt) => finishedCalls.push({ session, prompt }),
      artifactWriter: {
        async saveRecording(session) {
          return {
            fileRef: `file_${session.id}`,
            path: `recordings/${session.id}.json`,
            revision: "rev_1",
          };
        },
      },
    });
    const hydratedState = await rehydrated.getState({ tabId: 11 });
    expect(hydratedState?.status).toBe("recording");
    expect(hydratedState?.steps.length).toBe(3);
    expect(hydratedState?.steps[1]?.note).toBe("这里固定选已审核");

    // Stop saves artifact, clears active session, and emits synthesis prompt.
    const stopped = await rehydrated.stop({ conversationId: "conv-1", triggerSynthesis: true });
    expect(stopped.ok).toBe(true);
    expect(stopped.artifact?.path).toBe("recordings/skill_demo_1.json");
    expect(stopped.synthesisPrompt).toContain("这里固定选已审核");
    expect(stopped.synthesisPrompt).toContain("recordings/skill_demo_1.json");
    expect(finishedCalls).toHaveLength(1);
    expect(await rehydrated.getActiveSession()).toBeNull();
    expect(broadcasts.length).toBeGreaterThan(0);
  });

  it("builds a clean synthesis prompt without leaking sensitive sample values", () => {
    const prompt = buildSkillSynthesisPrompt({
      schemaVersion: 4,
      id: "demo_1",
      goal: "登录并导出",
      conversationId: "c1",
      origin: "https://example.test",
      pageUrl: "https://example.test/app",
      trackedTabIds: [1],
      status: "stopped",
      startedAt: 1,
      updatedAt: 2,
      stoppedAt: 2,
      incomplete: false,
      droppedSteps: 0,
      warnings: [],
      steps: [
        {
          id: "s1",
          action: "input",
          instruction: "在“密码”输入运行时参数",
          parameter: "input1",
          isParameter: true,
          sensitive: true,
          sampleValue: "should-never-appear",
          at: 2,
        },
      ],
    });
    expect(prompt).not.toContain("should-never-appear");
    expect(prompt).toContain("运行时参数: input1");
  });
});
