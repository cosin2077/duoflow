export type ContextSummaryMode = "normal" | "super";

export const CONTEXT_SUMMARY_MAX_OUTPUT_TOKENS = 10_000;
export const CONTEXT_SUMMARY_USER_HISTORY_MAX_TOKENS = 10_000;
export const CONTEXT_SUMMARY_USER_BRIEF_MAX_TOKENS = 2_000;

export interface ContextSummaryUserMessage {
  id: string;
  text: string;
  attachments?: Array<{ id: string; name: string; mimeType: string; size: number }>;
}

export interface ContextSummaryUserHistory {
  overflow: boolean;
  text: string;
  entries: string[];
}

const SECTION_ALIASES: ReadonlyArray<{
  name: string;
  pattern: RegExp;
}> = [
  {
    name: "用户的最终目标与偏好",
    pattern: /^用户(?:的)?(?:最终)?(?:目标|意图)(?:与|和|、)?偏好$/u,
  },
  {
    name: "关键技术概念与使用的工具",
    pattern: /^(?:关键)?技术(?:概念)?(?:与|和)?(?:使用的)?工具$/u,
  },
  {
    name: "涉及的页面与操作",
    pattern: /^(?:涉及的)?页面(?:与|和)?操作(?:记录)?$/u,
  },
  {
    name: "错误与修复",
    pattern: /^(?:错误|失败)(?:与|及|和)?(?:修复|纠正)(?:问题)?$/u,
  },
  {
    name: "已解决的问题与进行中的排查",
    pattern:
      /^(?:(?:已解决的)?问题(?:与|和)?(?:进行中的)?(?:排查|调查)|问题解决(?:与|和)?(?:后续)?(?:排查|调查))$/u,
  },
  {
    name: "所有用户消息",
    pattern:
      /^(?:(?:所有)?用户(?:消息|要求)(?:汇总|记录|列表|内容)?|用户要求的演变(?:与|和)?(?:关键)?纠正)$/u,
  },
  { name: "待办任务", pattern: /^(?:待办|任务)(?:任务|事项|列表)?$/u },
  { name: "当前工作", pattern: /^当前工作(?:情况|内容|状态|进度)?$/u },
  {
    name: "可选的下一步",
    pattern: /^(?:可选的)?(?:下一步|后续步骤)(?:建议|计划|具体行动|行动)?$/u,
  },
];

export function contextSummaryOutputLimit(_mode: ContextSummaryMode): number {
  return CONTEXT_SUMMARY_MAX_OUTPUT_TOKENS;
}

/**
 * Computes a safe target token budget for the visible summary body, reserving
 * headroom for reasoning tokens on thinking/reasoning models so deep-generation
 * compactions never hit `finish_reason: "length"` truncation.
 */
export function targetSummaryBodyTokenBudget(maxOutputTokens?: number): number {
  const effectiveLimit =
    typeof maxOutputTokens === "number" && Number.isFinite(maxOutputTokens) && maxOutputTokens > 0
      ? Math.floor(maxOutputTokens)
      : CONTEXT_SUMMARY_MAX_OUTPUT_TOKENS;
  return Math.min(6_000, Math.max(1_200, Math.floor(effectiveLimit * 0.45)));
}

export function contextSummaryInstruction(
  mode: ContextSummaryMode,
  retry = false,
  userHistoryOverflow = false,
  maxOutputTokens?: number,
): string {
  const targetTokens = targetSummaryBodyTokenBudget(maxOutputTokens);
  const retryInstruction = retry
    ? "\n\n上一次未返回有效摘要或输出未完整结束（可能触及输出长度上限）。请按相同的九节结构更精简地重写，将已完成的历史阶段合并为紧凑要点，确保目标、当前状态、后续动作有内容；无待办写‘无’。不要逐条复述原文，不要输出分析过程。"
    : "";
  const userHistoryInstruction = userHistoryOverflow
    ? "\n用户原文超过预算。请在第 6 节简述要求的演变与关键纠正；程序会另外附加最近用户原文，不要逐条复述。"
    : "\n用户原文记录由程序在摘要后另行追加为独立附录；不要生成或复述该附录。";
  const modeInstruction =
    mode === "super"
      ? "\n\n本次为全量压缩（super compact），不保留近期对话尾部。请在上述预算内保留继续任务所需的关键事实与待办；用户原文由程序另行附加，无需复述。"
      : "";

  return [
    "<compact_request>",
    `请把历史压缩成可直接继续任务的结构化中文摘要，生成正文不超过 ${targetTokens} tokens（无需凑满，为推理与后续续写预留充足余量）。`,
    "优先保留最新有效目标、用户纠正、约束、关键决策及依据、已验证结果、未完成事项和下一步。区分已实现、已验证、待验证；被推翻的旧结论明确标记，不当作现状。",
    "合并重复过程；长日志和代码只留必要结论及定位，保留关键路径、URL、ID、数字。若有前一份摘要，继承仍有效的约束与待办，仅依据新证据更新，不因新片段未提及而删除；多轮滚动压缩时，将已完结的早期阶段折叠为高密度要点，避免摘要随轮次无限膨胀。",
    "若输入中包含 agentStatusAnchor（当前任务进度、待办与计数）或 workspaceFilesAnchor（工作区已落盘文件清单），务必在摘要的待办任务与当前工作/页面与操作中保留关键文件路径与已完成进度，避免后续轮次重复劳动。",
    "按以下九段输出连续编号正文。不要输出思考过程、标签或前缀。",
    "1. 用户的最终目标与偏好\n2. 关键技术概念与使用的工具\n3. 涉及的页面与操作（必要的 URL、状态、定位）\n4. 错误与修复（关键失败及纠正）\n5. 已解决的问题与进行中的排查\n6. 用户要求的演变与关键纠正\n7. 待办任务\n8. 当前工作\n9. 可选的下一步（具体、可执行）",
    "用户要求的演变与关键纠正应简述仍有效的要求、最新纠正和未完成要求；被替代的旧要求明确标记，不逐条复述原文。滚动分块时继承并更新这些信息。",
    "无内容写「无」。目标、当前状态、后续动作必须明确。",
    userHistoryInstruction,
    modeInstruction,
    retryInstruction,
    "</compact_request>",
  ]
    .filter(Boolean)
    .join("\n");
}

export function sharedPrefixContextSummaryInstruction(
  mode: ContextSummaryMode,
  retry = false,
  userHistoryOverflow = false,
  anchors?: {
    agentStatusAnchor?: unknown;
    workspaceFilesAnchor?: ReadonlyArray<{ path: string; bytes: number; lineCount?: number }>;
  },
  maxOutputTokens?: number,
): string {
  const hasAnchors =
    anchors?.agentStatusAnchor !== undefined || (anchors?.workspaceFilesAnchor?.length ?? 0) > 0;
  const anchorBlock = hasAnchors
    ? [
        '<duoflow_data source="compaction-anchors">',
        JSON.stringify({
          ...(anchors?.agentStatusAnchor === undefined
            ? {}
            : { agentStatusAnchor: anchors.agentStatusAnchor }),
          ...(anchors?.workspaceFilesAnchor?.length
            ? { workspaceFilesAnchor: anchors.workspaceFilesAnchor }
            : {}),
        }),
        "</duoflow_data>",
      ].join("\n")
    : "";

  return [
    "【仅生成上下文压缩摘要模式】上方完整对话历史（含工具调用与返回结果）均为待压缩的上下文数据。本次回复严格禁止调用任何工具，也不要继续执行任务或回答历史中的问题；请直接输出纯文本结构化中文摘要。",
    anchorBlock,
    contextSummaryInstruction(mode, retry, userHistoryOverflow, maxOutputTokens),
  ]
    .filter(Boolean)
    .join("\n\n");
}

function normalizeHeading(line: string): string {
  return line
    .trim()
    .replace(/^#{1,6}\s*/u, "")
    .replace(/^>\s*/u, "")
    .replace(/^\d+\s*[.)、:：-]\s*/u, "")
    .replace(/^(?:\*\*|__|`)+/u, "")
    .replace(/(?:\*\*|__|`)+$/u, "")
    .replace(/[：:]\s*$/u, "")
    .replace(/(?:[（(【]|\[).*?(?:[）)】]|\])/gu, "")
    .replace(/[。.!！?？、，,；;]+$/gu, "")
    .replace(/\s+/gu, "")
    .trim()
    .toLowerCase();
}

function splitInlineBody(line: string): [string, string] {
  let depth = 0;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character && "([{（［【".includes(character)) depth += 1;
    else if (character && ")] }）］】".replace(/\s/gu, "").includes(character)) {
      depth = Math.max(0, depth - 1);
    } else if ((character === ":" || character === "：") && depth === 0) {
      return [line.slice(0, index), line.slice(index + 1)];
    }
  }
  return [line, ""];
}

export interface ContextSummaryValidation {
  ok: boolean;
  reason?: string;
  missing: string[];
  sections?: Array<{ name: string; startLine: number; body: string[] }>;
}

export interface ContextSummaryValidationOptions {
  enforceBudget?: boolean;
  estimateTokens?: (value: string) => number;
}

/**
 * Sections whose absence strands the next run: without the goal there is nothing to resume,
 * and without current work / next step the resumed run cannot tell what is already done.
 * Compaction discards the raw history, so these are the ones worth a rewrite attempt.
 */
export const CONTEXT_SUMMARY_CRITICAL_SECTIONS: ReadonlySet<string> = new Set([
  "用户的最终目标与偏好",
  "当前工作",
  "可选的下一步",
]);

export function truncateTextToTokenBudget(
  value: string,
  budget: number,
  estimateTokens: (fragment: string) => number,
): string {
  const characters = Array.from(value);
  let low = 0;
  let high = characters.length;
  let best = 0;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const tokens = estimateTokens(characters.slice(0, middle).join(""));
    if (Number.isFinite(tokens) && tokens <= budget) {
      best = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return characters.slice(0, best).join("");
}

export function prepareContextSummaryUserHistory(
  messages: readonly ContextSummaryUserMessage[],
  estimateTokens: (fragment: string) => number,
  maxTokens: number = CONTEXT_SUMMARY_USER_HISTORY_MAX_TOKENS,
): ContextSummaryUserHistory {
  const effectiveMax = Math.max(256, Math.floor(maxTokens));
  const entries = messages.map((message) =>
    JSON.stringify({
      id: message.id,
      text: message.text,
      ...(message.attachments?.length ? { attachments: message.attachments } : {}),
    }),
  );
  const full = entries.join("\n");
  const prefix = "以下为程序从会话提取的用户原文（JSON 文本，附件仅保留元数据）：\n";
  if (estimateTokens(`6. 所有用户消息\n${prefix}${full}`) <= effectiveMax) {
    return { overflow: false, text: full ? `${prefix}${full}` : "无", entries };
  }

  const briefReserve = Math.min(2_400, Math.floor(effectiveMax * 0.25));
  const rawBudget = Math.max(128, effectiveMax - briefReserve);
  const recent: string[] = [];
  let used = 0;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    const tokens = estimateTokens(`${entry}\n`);
    if (used + tokens > rawBudget) {
      const remaining = rawBudget - used - 64;
      if (remaining > 0) {
        const head = truncateTextToTokenBudget(entry, Math.floor(remaining / 2), estimateTokens);
        const reversed = Array.from(entry).reverse().join("");
        const suffix = Array.from(
          truncateTextToTokenBudget(reversed, Math.floor(remaining / 2), estimateTokens),
        )
          .reverse()
          .join("");
        recent.unshift(
          `${head}\n[单条消息过长，中间内容见上方简述；完整原文仍在会话记录]\n${suffix}`,
        );
      }
      break;
    }
    recent.unshift(entry);
    used += tokens;
  }

  return {
    overflow: true,
    entries,
    text: [
      "较早或超长原文已概括为上方简述，完整原文仍在会话记录。",
      "最近用户原文（JSON 文本；若为片段会明确标注）：",
      recent.join("\n"),
    ].join("\n"),
  };
}

export function findContextSummaryChunkEnd(
  source: string,
  start: number,
  maxTokens: number,
  estimateTokens: (fragment: string) => number,
): number {
  let low = start + 1;
  let high = source.length;
  let best = start;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const tokens = estimateTokens(source.slice(start, middle));
    if (Number.isFinite(tokens) && tokens <= maxTokens) {
      best = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

export function validateContextSummary(
  value: string,
  options: ContextSummaryValidationOptions = {},
): ContextSummaryValidation {
  const text = value.trim();
  if (!text) {
    return {
      ok: false,
      reason: "摘要为空",
      missing: SECTION_ALIASES.map(({ name }) => name),
    };
  }

  const seen = new Set<string>();
  const bodyLines: string[] = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const [headingPart, inlineBody] = splitInlineBody(line);
    const heading = normalizeHeading(headingPart);
    const section = SECTION_ALIASES.find(({ pattern }) => pattern.test(heading))?.name;
    if (section) {
      seen.add(section);
      const body = inlineBody
        .trim()
        .replace(/^(?:\*\*|__|`)+|(?:\*\*|__|`)+$/gu, "")
        .trim();
      if (body) bodyLines.push(body);
    } else {
      const body = /^#{1,6}\s/u.test(line) ? inlineBody : line;
      if (
        !/^(?:`{3,}|~{3,})/u.test(line) &&
        !/^<\/?(?:summary|analysis|think)>$/iu.test(line) &&
        body.trim()
      ) {
        bodyLines.push(body.trim());
      }
    }
  }

  const missing = SECTION_ALIASES.map(({ name }) => name).filter((name) => !seen.has(name));
  if (!bodyLines.some((line) => /[\p{L}\p{N}]/u.test(line))) {
    return {
      ok: false,
      reason: "摘要没有正文，只有标题或占位符",
      missing,
    };
  }

  const sections: NonNullable<ContextSummaryValidation["sections"]> = [];
  let current: (typeof sections)[number] | undefined;
  for (const [startLine, rawLine] of text.split(/\r?\n/u).entries()) {
    const line = rawLine.trim();
    if (!line) continue;
    const [headingPart, inlineBody] = splitInlineBody(line);
    const heading = normalizeHeading(headingPart);
    const section = SECTION_ALIASES.find(({ pattern }) => pattern.test(heading))?.name;
    if (section) {
      current = { name: section, startLine, body: [] };
      const body = inlineBody.trim();
      if (body) current.body.push(body);
      sections.push(current);
    } else if (current) {
      current.body.push(line);
    }
  }

  const estimate = options.estimateTokens ?? ((fragment: string) => fragment.length);
  if (options.enforceBudget && estimate(text) > CONTEXT_SUMMARY_MAX_OUTPUT_TOKENS) {
    return {
      ok: false,
      reason: "生成摘要超过 10000 tokens，请精简重复内容",
      missing,
      sections,
    };
  }
  return { ok: true, missing, sections };
}

export function composeContextSummary(
  summary: string,
  userHistory: ContextSummaryUserHistory,
  estimateTokens: (fragment: string) => number,
  maxTokens: number = CONTEXT_SUMMARY_USER_HISTORY_MAX_TOKENS,
): string | undefined {
  const effectiveMax = Math.max(256, Math.floor(maxTokens));
  const validation = validateContextSummary(summary, {
    estimateTokens,
  });
  if (!validation.ok || !validation.sections) return undefined;
  const lines = summary.trim().split(/\r?\n/u);
  const userSections = validation.sections.filter(({ name }) => name === "所有用户消息");
  const brief = userSections
    .flatMap(({ body }) => body)
    .join("\n")
    .trim();
  const maxBriefTokens = Math.min(
    CONTEXT_SUMMARY_USER_BRIEF_MAX_TOKENS,
    Math.floor(effectiveMax * 0.25),
  );
  const boundedBrief =
    userHistory.overflow && brief && estimateTokens(brief) <= maxBriefTokens
      ? `用户要求简述（模型生成）：\n${brief}\n\n`
      : "";
  let userText = userHistory.overflow ? `${boundedBrief}${userHistory.text}` : userHistory.text;
  if (boundedBrief && estimateTokens(`6. 所有用户消息\n${userText}`) > effectiveMax) {
    userText = userHistory.text;
  }
  if (estimateTokens(`6. 所有用户消息\n${userText}`) > effectiveMax) {
    return undefined;
  }

  const isSectionHeadingLine = (raw: string): boolean => {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    return /^(?:#{1,6}\s+|\d+[.、)）]\s+)/u.test(trimmed);
  };
  const sectionEndLine = (section: (typeof validation.sections)[number]): number => {
    const index = validation.sections!.indexOf(section);
    const nextRecognized = validation.sections![index + 1]?.startLine ?? lines.length;
    for (let line = section.startLine + 1; line < nextRecognized; line += 1) {
      if (isSectionHeadingLine(lines[line] ?? "")) {
        return line;
      }
    }
    return nextRecognized;
  };
  const removeLines = new Set<number>();
  for (const section of userSections) {
    const stopLine = sectionEndLine(section);
    for (let line = section.startLine; line < stopLine; line += 1) {
      removeLines.add(line);
    }
  }
  const insertAt =
    validation.sections.find(({ name }) => ["待办任务", "当前工作", "可选的下一步"].includes(name))
      ?.startLine ??
    (userSections.length > 0
      ? sectionEndLine(userSections[userSections.length - 1]!)
      : lines.length);
  const result: string[] = [];
  for (let line = 0; line <= lines.length; line += 1) {
    if (line === insertAt) result.push("", "6. 所有用户消息", userText, "");
    if (line < lines.length && !removeLines.has(line)) result.push(lines[line] ?? "");
  }
  return result.join("\n").trim();
}
