import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../platform/i18n/I18nContext";
import { extractSkillDraftFromToolResult, SkillDraftCard } from "./SkillDraftCard";
import { SkillRecordingPanel } from "./SkillRecordingPanel";
import type { SkillRecordingSession } from "./types";

function makeSession(overrides: Partial<SkillRecordingSession> = {}): SkillRecordingSession {
  return {
    schemaVersion: 2,
    id: "skill_demo_ui",
    goal: "每周提报工时",
    conversationId: "conv-1",
    origin: "https://oa.example.test",
    pageUrl: "https://oa.example.test/form",
    trackedTabIds: [1],
    status: "recording",
    startedAt: 100,
    updatedAt: 200,
    incomplete: false,
    droppedSteps: 0,
    warnings: [],
    steps: [
      {
        id: "step-1",
        action: "input",
        instruction: "在“项目名称”输入内容",
        parameter: "input1",
        isParameter: true,
        sampleValue: "Web Assist",
        target: { tag: "input", region: "工时表单" },
        at: 150,
      },
      {
        id: "step-2",
        action: "click",
        instruction: "点击“提交”",
        effect: "出现提示「已提交成功」",
        at: 180,
      },
    ],
    ...overrides,
  };
}

describe("SkillRecordingPanel & SkillDraftCard", () => {
  it("renders live steps, toggles parameter mode, adds note, deletes step, and finishes", () => {
    const onPause = vi.fn();
    const onResume = vi.fn();
    const onFinish = vi.fn();
    const onCancel = vi.fn();
    const onUpdateGoal = vi.fn();
    const onUpdateStep = vi.fn();
    const onDeleteStep = vi.fn();

    render(
      <I18nProvider preference="zh-CN">
        <SkillRecordingPanel
          session={makeSession()}
          onPause={onPause}
          onResume={onResume}
          onFinish={onFinish}
          onCancel={onCancel}
          onUpdateGoal={onUpdateGoal}
          onUpdateStep={onUpdateStep}
          onDeleteStep={onDeleteStep}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("演示教学中")).toBeTruthy();
    expect(screen.getByText("2 步")).toBeTruthy();
    expect(screen.getByText("Web Assist")).toBeTruthy();
    expect(screen.getByText("→ 出现提示「已提交成功」")).toBeTruthy();

    // Toggle parameter mode on step 1
    fireEvent.click(screen.getByRole("button", { name: "变量参数" }));
    expect(onUpdateStep).toHaveBeenCalledWith("step-1", { isParameter: false });

    // Delete step 2
    const deleteBtns = screen.getAllByRole("button", { name: "删除此步骤" });
    fireEvent.click(deleteBtns[1]!);
    expect(onDeleteStep).toHaveBeenCalledWith("step-2");

    // Open Phase 3 intent refinement card and test dual exits ("continue" mode)
    fireEvent.click(screen.getByRole("button", { name: "意图微调" }));
    fireEvent.change(
      screen.getByPlaceholderText("筛选或判断标准（可选，如：只关注聚焦 AI 的原创作者）"),
      { target: { value: "只处理本周未提交项目" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "照这样接着做完" }));
    expect(onFinish).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "continue",
        refinement: expect.objectContaining({
          criteria: "只处理本周未提交项目",
        }),
      }),
    );

    // Finish (skill mode)
    fireEvent.click(screen.getByRole("button", { name: "生成 Skill" }));
    expect(onFinish).toHaveBeenCalledTimes(2);
  });

  it("extracts skill draft from manage_skills tool result and supports Test Run + Repair + Publish", async () => {
    const draft = extractSkillDraftFromToolResult(
      JSON.stringify({
        ok: true,
        skill: {
          name: "submit_weekly_timesheet",
          description: "自动填写并提交每周工时单",
          scope: "site",
          site: "oa.example.test",
          status: "draft",
          parameters: { project: { type: "string" }, hours: { type: "number" } },
          steps: [{ action: "input" }, { action: "click" }],
        },
      }),
    );
    expect(draft).not.toBeNull();
    expect(draft?.parameters).toEqual(["project", "hours"]);

    const onTestRun = vi.fn();
    const onRepair = vi.fn();
    const onPublish = vi.fn(async () => true);

    render(
      <I18nProvider preference="zh-CN">
        <SkillDraftCard
          skill={draft!}
          onTestRun={onTestRun}
          onRepair={onRepair}
          onPublish={onPublish}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "试跑验证" }));
    expect(onTestRun).toHaveBeenCalledWith(draft);

    fireEvent.click(screen.getByRole("button", { name: "修正技能" }));
    expect(onRepair).toHaveBeenCalledWith(draft);

    fireEvent.click(screen.getByRole("button", { name: "发布启用" }));
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith(draft));
    expect(screen.getAllByText("已发布").length).toBeGreaterThan(0);
  });
});
