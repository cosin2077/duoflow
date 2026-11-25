import { describe, expect, it } from "vitest";
import {
  compactRecordingEpisode,
  detectLoopPatterns,
  formatEpisodeForPrompt,
  normalizeUrlPattern,
} from "./compactor";
import { buildSkillRepairPrompt, buildSkillSynthesisPromptV2 } from "./synthesis-prompt";
import type { SkillRecordingSession } from "./types";

function makeTwitterLoopSession(): SkillRecordingSession {
  return {
    schemaVersion: 3,
    id: "skill_demo_x_loop",
    goal: "",
    conversationId: "conv-x",
    origin: "https://x.com",
    pageUrl: "https://x.com/search?q=AI",
    tabId: 1,
    trackedTabIds: [1],
    status: "stopped",
    startedAt: 1_000,
    updatedAt: 25_000,
    stoppedAt: 25_000,
    incomplete: false,
    droppedSteps: 0,
    warnings: [],
    contextSnapshots: [
      {
        id: "ctx_1",
        url: "https://x.com/search?q=AI",
        urlPattern: "x.com/search?q",
        title: "AI - Search / X",
        headings: ["People", "Top"],
        pageKind: "list",
        at: 1_100,
      },
      {
        id: "ctx_2",
        url: "https://x.com/karpathy",
        urlPattern: "x.com/:slug",
        title: "Andrej Karpathy (@karpathy) / X",
        headings: ["Andrej Karpathy", "Posts"],
        pageKind: "detail",
        at: 5_000,
      },
    ],
    steps: [
      {
        id: "s1",
        action: "input",
        instruction: "在“搜索”输入内容",
        parameter: "input1",
        isParameter: true,
        sampleValue: "AI",
        url: "https://x.com/home",
        target: { tag: "input", placeholder: "搜索", selector: 'input[aria-label="Search"]' },
        at: 1_500,
      },
      {
        id: "s2",
        action: "keypress",
        key: "Enter",
        instruction: "在“搜索”按回车确认",
        url: "https://x.com/home",
        at: 2_000,
      },
      // Iteration 1
      {
        id: "s3",
        action: "click",
        instruction: "点击“Andrej Karpathy”",
        url: "https://x.com/search?q=AI",
        target: { tag: "a", role: "link", name: "Andrej Karpathy" },
        candidates: [
          { text: "AI Crypto Promo Bot · Daily airdrop giveaways", selected: false },
          { text: "Andrej Karpathy · LLM researcher & educator", selected: true },
          { text: "Random News Aggregator · Retweets everything", selected: false },
        ],
        at: 4_000,
      },
      {
        id: "s4",
        action: "scroll",
        instruction: "向下浏览约 1.5 屏（停留 3.2s）",
        url: "https://x.com/karpathy",
        scroll: {
          direction: "down",
          deltaPx: 1100,
          screens: 1.5,
          dwellMs: 3200,
          visibleHeadings: ["Browser-native agents", "LLM deep dive"],
        },
        at: 7_200,
      },
      {
        id: "s5",
        action: "click",
        instruction: "点击“关注”",
        url: "https://x.com/karpathy",
        target: { tag: "button", role: "button", name: "关注", selector: '[data-testid="follow"]' },
        effect: "出现提示「已关注 @karpathy」",
        at: 9_000,
      },
      {
        id: "s6",
        action: "history_nav",
        historyDirection: "back",
        instruction: "返回上一页 https://x.com/search?q=AI",
        url: "https://x.com/search?q=AI",
        at: 10_500,
      },
      // Iteration 2
      {
        id: "s7",
        action: "click",
        instruction: "点击“Simon Willison”",
        url: "https://x.com/search?q=AI",
        target: { tag: "a", role: "link", name: "Simon Willison" },
        candidates: [
          { text: "Random News Aggregator · Retweets everything", selected: false },
          { text: "Simon Willison · Datasette & practical LLM tooling", selected: true },
        ],
        at: 13_000,
      },
      {
        id: "s8",
        action: "scroll",
        instruction: "向下浏览约 1.2 屏（停留 2.5s）",
        url: "https://x.com/simonw",
        scroll: {
          direction: "down",
          deltaPx: 900,
          screens: 1.2,
          dwellMs: 2500,
          visibleHeadings: ["Datasette", "Prompt engineering notes"],
        },
        at: 16_000,
      },
      {
        id: "s9",
        action: "click",
        instruction: "点击“关注”",
        url: "https://x.com/simonw",
        target: { tag: "button", role: "button", name: "关注", selector: '[data-testid="follow"]' },
        effect: "出现提示「已关注 @simonw」",
        at: 18_500,
      },
      {
        id: "s10",
        action: "history_nav",
        historyDirection: "back",
        instruction: "返回上一页 https://x.com/search?q=AI",
        url: "https://x.com/search?q=AI",
        at: 20_000,
      },
    ],
    episodeArtifact: {
      path: "recordings/skill_demo_x_loop.episode.json",
      fileRef: "file_ep_1",
      revision: "rev_1",
    },
  };
}

function makeCanvasSession(): SkillRecordingSession {
  return {
    schemaVersion: 3,
    id: "skill_demo_canvas",
    goal: "在白板上画流程图矩形并右键复制",
    conversationId: "conv-canvas",
    origin: "https://board.example.test",
    pageUrl: "https://board.example.test/doc/42",
    tabId: 2,
    trackedTabIds: [2],
    status: "stopped",
    startedAt: 1_000,
    updatedAt: 9_000,
    stoppedAt: 9_000,
    incomplete: false,
    droppedSteps: 0,
    warnings: [],
    keyframes: [
      {
        id: "kf_1",
        stepId: "c2",
        url: "https://board.example.test/doc/42",
        reason: "canvas",
        artifactPath: "recordings/skill_demo_canvas-kf_1.jpg",
        artifactFileRef: "file_kf_1",
        at: 4_500,
      },
    ],
    steps: [
      {
        id: "c1",
        action: "click",
        instruction: "点击“矩形工具”",
        url: "https://board.example.test/doc/42",
        target: { tag: "button", name: "矩形工具", selector: '[data-tool="rect"]' },
        at: 2_000,
      },
      {
        id: "c2",
        action: "drag",
        instruction: "在画布上拖拽绘制（约 240px）",
        url: "https://board.example.test/doc/42",
        target: { tag: "canvas", isCanvas: true, selector: "#board-canvas" },
        drag: {
          from: { x: 0.25, y: 0.3, relX: 0.2, relY: 0.25 },
          to: { x: 0.55, y: 0.55, relX: 0.6, relY: 0.65 },
          waypoints: [
            { x: 0.25, y: 0.3, relX: 0.2, relY: 0.25 },
            { x: 0.4, y: 0.42, relX: 0.4, relY: 0.45 },
            { x: 0.55, y: 0.55, relX: 0.6, relY: 0.65 },
          ],
          distancePx: 240,
          isCanvas: true,
        },
        keyframeId: "kf_1",
        at: 4_400,
      },
      {
        id: "c3",
        action: "right_click",
        instruction: "右键点击“画布区域”",
        url: "https://board.example.test/doc/42",
        target: { tag: "canvas", isCanvas: true, selector: "#board-canvas" },
        point: { x: 0.4, y: 0.42, relX: 0.4, relY: 0.45 },
        at: 6_000,
      },
      {
        id: "c4",
        action: "click",
        instruction: "点击“复制节点”",
        url: "https://board.example.test/doc/42",
        target: { tag: "button", role: "menuitem", name: "复制节点" },
        at: 7_500,
      },
    ],
  };
}

describe("Skill Recording V2 compactor & intent synthesis", () => {
  it("normalizes dynamic profile/detail URLs into reusable patterns", () => {
    expect(normalizeUrlPattern("https://x.com/karpathy")).toBe("x.com/:slug");
    expect(normalizeUrlPattern("https://x.com/simonw")).toBe("x.com/:slug");
    expect(normalizeUrlPattern("https://x.com/search?q=AI&f=user")).toBe("x.com/search?f&q");
    expect(normalizeUrlPattern("https://shop.test/items/12345")).toBe("shop.test/items/:id");
  });

  it("detects iterative search-browse-subscribe-back loops and candidate contrasts on X-like workflow", () => {
    const session = makeTwitterLoopSession();
    const episode = compactRecordingEpisode(session);

    expect(episode.detectedLoops.length).toBeGreaterThanOrEqual(1);
    expect(episode.detectedLoops[0]?.iterations).toBe(2);
    expect(episode.detectedLoops[0]?.stepLength).toBe(4);
    expect(episode.candidateContrasts).toHaveLength(2);
    expect(episode.candidateContrasts[0]?.selected[0]).toContain("Andrej Karpathy");
    expect(episode.candidateContrasts[0]?.skipped[0]).toContain("Crypto Promo Bot");

    const skillPrompt = buildSkillSynthesisPromptV2(session, {
      mode: "skill",
      refinement: { criteria: "只关注一手 AI 研究者与工具作者", loopLimit: 8 },
      episode,
    });
    expect(skillPrompt).toContain("检测到 2 轮循环");
    expect(skillPrompt).toContain("列表候选对比");
    expect(skillPrompt).toContain("只关注一手 AI 研究者与工具作者");
    expect(skillPrompt).toContain("目标处理数量上限：8");
    expect(skillPrompt).toContain("manage_skills");

    const continuePrompt = buildSkillSynthesisPromptV2(session, {
      mode: "continue",
      refinement: { loopLimit: 6 },
      episode,
    });
    expect(continuePrompt).toContain("我已完成网页演示教学并希望你照此继续完成剩余项");
    expect(continuePrompt).toContain("最多 6 项");
    expect(continuePrompt).toContain("AI 学徒接管模式");
  });

  it("captures canvas drag waypoints, right_click, and visual keyframes in formatted episode", () => {
    const session = makeCanvasSession();
    const episode = compactRecordingEpisode(session);

    expect(episode.hasCanvasInteraction).toBe(true);
    expect(episode.hasDragInteraction).toBe(true);
    expect(episode.keyframes).toHaveLength(1);
    expect(episode.keyframes[0]?.hasImage).toBe(true);

    const formatted = formatEpisodeForPrompt(episode);
    expect(formatted).toContain("[drag]");
    expect(formatted).toContain("3 拐点");
    expect(formatted).toContain("[right_click]");
    expect(formatted).toContain("视觉关键帧");
    expect(formatted).toContain("recordings/skill_demo_canvas-kf_1.jpg");
  });

  it("builds a targeted repair prompt referencing the saved episode artifact", () => {
    const prompt = buildSkillRepairPrompt({
      skillName: "follow_ai_creators",
      scope: "site",
      site: "x.com",
      failureSummary: "关注按钮选择器未命中",
      episodeArtifactPath: "recordings/skill_demo_x_loop.episode.json",
    });
    expect(prompt).toContain("follow_ai_creators");
    expect(prompt).toContain("recordings/skill_demo_x_loop.episode.json");
    expect(prompt).toContain('action: "update"');
  });

  it("does not report spurious loops for short linear recordings", () => {
    const loops = detectLoopPatterns([
      { stepNumber: 1, id: "a", action: "input", instruction: "输入名称" },
      { stepNumber: 2, id: "b", action: "click", instruction: "点击提交" },
    ]);
    expect(loops).toEqual([]);
  });
});
