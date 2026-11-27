import type { DemonstrationEpisode } from "./compactor";
import { compactRecordingEpisode, formatEpisodeForPrompt } from "./compactor";
import type {
  SkillRecordingFinishMode,
  SkillRecordingIntentRefinement,
  SkillRecordingSession,
} from "./types";

function resolveGoalLabel(
  session: SkillRecordingSession,
  refinement?: SkillRecordingIntentRefinement,
): string {
  const custom = refinement?.goal?.trim();
  if (custom) return custom;
  const trimmed = session.goal.trim();
  if (trimmed) return trimmed;
  if (session.origin) {
    try {
      const host = new URL(session.origin).hostname;
      if (host) return `${host} 页面操作流程`;
    } catch {
      // Fall back below.
    }
  }
  return "网页操作流程";
}

export function buildSkillSynthesisPromptV2(
  session: SkillRecordingSession,
  options?: {
    mode?: SkillRecordingFinishMode | undefined;
    refinement?: SkillRecordingIntentRefinement | undefined;
    episode?: DemonstrationEpisode | undefined;
  },
): string {
  const mode: SkillRecordingFinishMode = options?.mode ?? "skill";
  const refinement = options?.refinement;
  const episode = options?.episode ?? compactRecordingEpisode(session);
  const goalText = resolveGoalLabel(session, refinement);
  const stepCount = episode.compactedStepCount;

  const header =
    mode === "continue"
      ? `我已完成网页演示教学并希望你照此继续完成剩余项（目标：${goalText}，共 ${stepCount} 步）。`
      : `我已完成网页演示教学（目标：${goalText}，共 ${stepCount} 步）。`;

  const lines: string[] = [header];

  if (session.episodeArtifact?.path) {
    lines.push(
      `演示上下文已保存到工作区文件：\`${session.episodeArtifact.path}\`（fileRef: \`${session.episodeArtifact.fileRef}\`）。`,
    );
  } else if (session.artifact?.path) {
    lines.push(
      `演示记录已保存到工作区文件：\`${session.artifact.path}\`（fileRef: \`${session.artifact.fileRef}\`）。`,
    );
  }

  if (refinement?.criteria?.trim() || refinement?.loopLimit || refinement?.extraGuidance?.trim()) {
    lines.push("", "### 用户补充的意图约束（高优先级）");
    if (refinement.criteria?.trim()) lines.push(`- 筛选/判断标准：${refinement.criteria.trim()}`);
    if (refinement.loopLimit) lines.push(`- 目标处理数量上限：${refinement.loopLimit}`);
    if (refinement.extraGuidance?.trim())
      lines.push(`- 额外要求：${refinement.extraGuidance.trim()}`);
  }

  lines.push("", formatEpisodeForPrompt(episode));

  const scopeInstruction = episode.recordedHost
    ? `\`scope: "site", site: "${episode.recordedHost}"\``
    : '`scope: "global"`';

  if (mode === "continue") {
    lines.push(
      "",
      "### 执行指令（AI 学徒接管模式）",
      "请不要把上述演示当成僵硬的逐条回放，而是按以下协议立即接管当前网页继续把剩下的做完：",
      "1. **意图推断与去噪**：先用 2~3 句话简明说明你从演示中归纳出的真实目标、循环体与筛选标准（若有候选对比，说明为什么选中/跳过；自动忽略误点击或无效回退）。",
      "2. **混合执行**：结合当前页面实时状态（必要时调用 `page_snapshot`），对剩余未处理项继续执行相同流程：",
      "   - 确定性控件操作用 DOM 语义或 `click_element` / `drag_element` / `drag_path` / `click_at`；",
      "   - 需要阅读判断的环节（如点进详情页浏览内容后决定是否订阅/收藏）由你边看页面边判断；",
      `   - 若检测到循环，默认先处理 ${refinement?.loopLimit ? `最多 ${refinement.loopLimit} 项` : "剩余前 5 项（或用户指定数量）"}，避免无限循环；`,
      "   - 遵循当前会话权限模式，涉及提交/关注/发送/写入等高风险动作时按权限确认。",
      "3. **汇报结果**：完成后汇总本轮实际处理了哪些项、跳过了哪些项及原因。",
    );
  } else {
    lines.push(
      "",
      "### 合成指令（AI 学徒技能抽象模式）",
      "以上上下文已包含完整演示信息，无需再去 `file_system` 重复读取。请像一位理解用户意图的学徒一样完成以下 4 步，而不是机械抄写步骤流水账：",
      "1. **意图推断与去噪**：推断用户的高层目标，自动剔除明显的误操作、无效回退或冗余微调。",
      "2. **抽象循环、筛选标准与变量**：",
      "   - 若演示中出现多轮重复模式（如列表逐项点开 → 浏览判断 → 执行动作 → 返回），必须抽象为**带停止上限的循环流程**；",
      "   - 若存在「列表候选对比」，请结合选中项与跳过项归纳出清晰可执行的**筛选判断标准**（并做成可覆写参数 `criteria`）；",
      "   - 若包含画布/拖拽操作，请结合相对坐标/拐点与视觉关键帧说明目标区域，映射到 `drag_element` / `drag_path` / `click_at`。",
      `3. **保存混合型技能草稿**：调用 \`manage_skills\`（若未直接暴露，先用 \`search_tools\` 发现再用 \`call_tool\` 调用；\`action: "create"\`，顶层传入 ${scopeInstruction}），在 \`skill.content\` 中编写结构清晰的 Markdown Playbook（明确区分【确定性操作】与【Agent 语义判断】步骤、循环条件、异常处理与确认红线），同时填好 \`name, description, steps, preconditions, successCriteria, parameters\`。`,
      "4. **人类可读对齐回复**：保存后用简洁中文总结：① 你理解的目标；② 抽象出的核心流程/循环与筛选规则；③ 可变参数；若存在 1 个关键歧义（如批量上限或筛选阈值），用 1 句话友好询问用户确认，方便直接试跑或发布。",
    );
  }

  return lines.join("\n");
}

export function buildSkillRepairPrompt(input: {
  skillName: string;
  scope: "global" | "site";
  site?: string | undefined;
  failureSummary: string;
  episodeArtifactPath?: string | undefined;
}): string {
  const lines = [
    `试跑技能「${input.skillName}」（scope: ${input.scope}${input.site ? `, site: ${input.site}` : ""}）时遇到问题：${input.failureSummary}`,
  ];
  if (input.episodeArtifactPath) {
    lines.push(
      `请先用 \`file_system\` 读取原始演示上下文 \`${input.episodeArtifactPath}\`，对照当前页面状态（\`page_snapshot\`）定位失效原因（如 DOM 选择器变化、筛选标准过严或缺少等待/滚屏步骤），再用 \`manage_skills\`（\`action: "update"\`）修正该技能后重新验证。`,
    );
  } else {
    lines.push(
      '请结合当前页面状态（`page_snapshot`）定位失效原因，用 `manage_skills`（`action: "update"`）修正定位线索或判断步骤后重新验证。',
    );
  }
  return lines.join("\n");
}
