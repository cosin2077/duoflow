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
      "### 合成指令（固定流程沉淀模式）",
      "以上上下文已包含完整演示信息，无需再去 `file_system` 重复读取。请按以下 3 步把演示提炼成可复用技能并给用户清晰确认：",
      "1. **自动去噪与抽象**：剔除明显误点击、无效回退或冗余微调，提炼出干净的固定操作步骤与可变参数（敏感输入标注为运行时询问）；若出现重复操作模式，抽象为带上限的循环步骤。",
      `2. **保存待确认技能方案**：直接调用 \`manage_skills\`（\`action: "create"\`，顶层传入 ${scopeInstruction}），在 \`skill.content\` 中编写简洁、可稳定复用的 Markdown Playbook，并填好 \`name, description, steps, preconditions, successCriteria, parameters\`。`,
      "3. **向用户汇报录制大意**：用简洁人话直接讲清楚：① 录到了哪些核心动作（按顺序列出要点）；② 哪些内容会作为每次运行的可变参数；③ 提示用户：若需要微调（修改步骤、固定某个值或补充确认规则），直接回复即可调整；确认无误后点击下方「确认保存」即可直接生效。",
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
