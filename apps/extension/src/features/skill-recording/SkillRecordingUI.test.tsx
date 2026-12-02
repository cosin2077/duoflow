import type { ToolCall } from "@duoflow/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../platform/i18n/I18nContext";
import { ApprovalPrompt } from "../chat/ApprovalPrompt";
import { extractSkillDraftFromToolResult, SkillDraftCard } from "./SkillDraftCard";
import { SkillRecordingPanel } from "./SkillRecordingPanel";
import type { SkillRecordingSession } from "./types";

afterEach(cleanup);

function makeSession(overrides: Partial<SkillRecordingSession> = {}): SkillRecordingSession {
  return {
    schemaVersion: 3,
    id: "skill_demo_ui",
    goal: "",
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
  it("renders the dual-track recording panel and isolated visual sub-agent analysis card", () => {
    const onPause = vi.fn();
    const onResume = vi.fn();
    const onFinish = vi.fn();
    const onCancel = vi.fn();
    const onCancelAnalysis = vi.fn();

    const { rerender } = render(
      <I18nProvider preference="zh-CN">
        <SkillRecordingPanel
          session={makeSession({
            schemaVersion: 4,
            videoActive: true,
            videoMode: "tab_capture",
            telemetryStats: { pointerEvents: 42, domSnapshots: 5 },
          })}
          onPause={onPause}
          onResume={onResume}
          onFinish={onFinish}
          onCancel={onCancel}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("演示教学中")).toBeTruthy();
    expect(screen.getByText("视频+DOM")).toBeTruthy();
    expect(screen.getByText("2 步")).toBeTruthy();
    expect(screen.getByText("42 轨迹 · 5 快照")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "暂停" }));
    expect(onPause).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "生成技能" }));
    expect(onFinish).toHaveBeenCalledWith({ mode: "skill" });

    fireEvent.click(screen.getByRole("button", { name: "照这样接着做完" }));
    expect(onFinish).toHaveBeenCalledWith({ mode: "continue" });

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onCancel).toHaveBeenCalledOnce();

    // Switch to isolated Visual Sub-Agent analysis progress state
    rerender(
      <I18nProvider preference="zh-CN">
        <SkillRecordingPanel
          session={null}
          analysis={{
            recordingId: "skill_demo_ui",
            conversationId: "conv-1",
            mode: "skill",
            phase: "zooming_in",
            detail: "正在按 100ms 精度放大核对 2.00s~2.60s…",
            frameCount: 14,
            zoomRounds: 1,
            hasVideo: true,
            startedAt: Date.now() - 3_000,
            updatedAt: Date.now(),
          }}
          onPause={onPause}
          onResume={onResume}
          onFinish={onFinish}
          onCancel={onCancel}
          onCancelAnalysis={onCancelAnalysis}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("视觉子代理分析中")).toBeTruthy();
    expect(screen.getByText("独立上下文 · 主对话零膨胀")).toBeTruthy();
    expect(screen.getByText("14 张 SoM 帧")).toBeTruthy();
    expect(screen.getByText("1 轮 100ms 精查")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "取消分析" }));
    expect(onCancelAnalysis).toHaveBeenCalledOnce();
  });

  it("supports one-click confirm & save on SkillDraftCard and reveals optional Try it after saving", async () => {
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
    const onPublish = vi.fn(async () => true);

    render(
      <I18nProvider preference="zh-CN">
        <SkillDraftCard skill={draft!} onTestRun={onTestRun} onPublish={onPublish} />
      </I18nProvider>,
    );

    expect(screen.getByText("待确认")).toBeTruthy();
    expect(screen.getByText("如需微调请直接在下方输入；确认无误点击保存即生效。")).toBeTruthy();
    // Draft card shows both the primary "确认保存" CTA and "试跑一下"
    expect(screen.getByRole("button", { name: "试跑一下" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "确认保存" }));
    await waitFor(() => expect(onPublish).toHaveBeenCalledWith(draft));
    expect(screen.getAllByText("已保存生效").length).toBeGreaterThan(0);

    // Optional Try it button appears only after saved
    fireEvent.click(screen.getByRole("button", { name: "试跑一下" }));
    expect(onTestRun).toHaveBeenCalledWith(draft);
  });

  it("ignores read-only manage_skills results and extracts changes fallback on update", () => {
    expect(
      extractSkillDraftFromToolResult(JSON.stringify({ ok: true, name: "demo", status: "draft" }), {
        action: "get",
        name: "demo",
      }),
    ).toBeNull();

    const updated = extractSkillDraftFromToolResult(
      JSON.stringify({
        ok: true,
        name: "amazon-search-open-product",
        scope: "site",
        site: "www.amazon.com",
        status: "draft",
        description: "搜索并打开商品",
        stepCount: 7,
        parameters: { type: "object", properties: { keyword: { type: "string" } } },
      }),
      { action: "update", name: "amazon-search-open-product" },
    );
    expect(updated).toMatchObject({
      name: "amazon-search-open-product",
      site: "www.amazon.com",
      description: "搜索并打开商品",
      stepCount: 7,
      parameters: ["keyword"],
    });
  });

  it("renders a blocking skill confirmation card in ApprovalPrompt supporting approve, feedback regeneration, and cancel", () => {
    const onResolve = vi.fn();
    const call: ToolCall = {
      id: "tool_skill_1" as ToolCall["id"],
      runId: "run_skill_1" as ToolCall["runId"],
      status: "planned",
      createdAt: 1,
      updatedAt: 1,
      name: "manage_skills",
      arguments: {
        action: "create",
        scope: "site",
        site: "www.amazon.com",
        skill: {
          name: "amazon-search-open-product",
          description: "在 Amazon 搜索关键词并打开指定商品详情页",
          parameters: { type: "object", properties: { keyword: { type: "string" } } },
          steps: [
            { action: "input", instruction: "输入关键词", parameter: "keyword" },
            { action: "click", instruction: "点击搜索按钮" },
          ],
        },
      },
      definitionDigest: "a".repeat(64),
      capability: {
        scope: "local",
        effect: "reversible-write",
        risk: "medium",
        executor: "background",
        replay: "never",
        permissions: [],
      },
      idempotencyKey: "k1",
      artifactIds: [],
    };

    render(
      <I18nProvider preference="zh-CN">
        <ApprovalPrompt call={call} onResolve={onResolve} compact />
      </I18nProvider>,
    );

    expect(screen.getByTestId("skill-approval-card")).toBeTruthy();
    expect(screen.getByText("amazon-search-open-product")).toBeTruthy();
    expect(screen.getByText("www.amazon.com · 2 个步骤")).toBeTruthy();
    expect(screen.getByText("keyword")).toBeTruthy();

    const regenBtn = screen.getByRole("button", { name: "按意见重新生成" }) as HTMLButtonElement;
    expect(regenBtn.disabled).toBe(true);

    const input = screen.getByRole("textbox", { name: "技能微调意见" });
    fireEvent.change(input, { target: { value: "增加一个商品序号参数 item_index" } });
    expect(regenBtn.disabled).toBe(false);

    fireEvent.click(regenBtn);
    expect(onResolve).toHaveBeenLastCalledWith(
      "reject",
      undefined,
      "增加一个商品序号参数 item_index",
    );

    fireEvent.click(screen.getByRole("button", { name: "确认保存" }));
    expect(onResolve).toHaveBeenLastCalledWith("approve");

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onResolve).toHaveBeenLastCalledWith("reject");
  });

  it("renders SkillDraftCard directly in published state without a second confirmation button when manage_skills returns published", () => {
    const published = extractSkillDraftFromToolResult(
      JSON.stringify({
        ok: true,
        name: "douyin-send-dm",
        scope: "site",
        site: "www.douyin.com",
        status: "published",
        description: "给抖音好友发私信",
        stepCount: 9,
        parameters: { type: "object", properties: { message: { type: "string" } } },
      }),
      { action: "create", scope: "site", site: "www.douyin.com" },
    );
    expect(published?.status).toBe("published");
    render(
      <I18nProvider preference="zh-CN">
        <SkillDraftCard
          skill={published!}
          onTestRun={vi.fn()}
          onPublish={vi.fn(async () => true)}
        />
      </I18nProvider>,
    );
    expect(screen.getAllByText("已保存生效").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "确认保存" })).toBeNull();
    expect(screen.getByRole("button", { name: "试跑一下" })).toBeTruthy();
  });
});
