import type {
  SkillGuideStep,
  SkillStepLocatorCandidate,
  SkillStepPostCondition,
  SkillStepRiskHint,
} from "../agent/skill-guides";
import type {
  SkillRecordingCandidate,
  SkillRecordingKeyframe,
  SkillRecordingPageContext,
  SkillRecordingSession,
  SkillRecordingStep,
} from "./types";

export interface DetectedLoopPattern {
  signature: string;
  iterations: number;
  stepLength: number;
  startStepIndex: number;
  endStepIndex: number;
  actions: string[];
  urlPatterns: string[];
  summary: string;
}

export interface CandidateContrast {
  stepNumber: number;
  urlPattern: string;
  selected: string[];
  skipped: string[];
}

export interface CompactedEpisodeStep {
  stepNumber: number;
  id: string;
  action: SkillRecordingStep["action"];
  instruction: string;
  urlPattern?: string;
  targetSummary?: string;
  selector?: string;
  parameter?: string;
  isParameter?: boolean;
  sampleValue?: string;
  sensitive?: boolean;
  pointSummary?: string;
  dragSummary?: string;
  scrollSummary?: string;
  selectionText?: string;
  historyDirection?: "back" | "forward" | "reload";
  tabTitle?: string;
  effect?: string;
  note?: string;
  candidates?: SkillRecordingCandidate[];
  keyframeId?: string;
  locatorCandidates?: SkillStepLocatorCandidate[];
  postCondition?: SkillStepPostCondition;
  riskHint?: SkillStepRiskHint;
}

export interface DemonstrationEpisode {
  schemaVersion: 3;
  recordingId: string;
  goal: string;
  origin: string;
  recordedHost: string;
  rawStepCount: number;
  compactedStepCount: number;
  durationMs: number;
  hasCanvasInteraction: boolean;
  hasDragInteraction: boolean;
  hasSelectionCopy: boolean;
  pageContexts: SkillRecordingPageContext[];
  steps: CompactedEpisodeStep[];
  detectedLoops: DetectedLoopPattern[];
  candidateContrasts: CandidateContrast[];
  inferredParameters: Array<{ name: string; label: string; sampleValue?: string }>;
  keyframes: Array<Omit<SkillRecordingKeyframe, "dataUrl"> & { hasImage: boolean }>;
  warnings: string[];
}

const GENERIC_REGION_TAGS = new Set(["section", "article", "div", "main"]);
const ROOT_HANDLE_HOSTS = new Set([
  "x.com",
  "twitter.com",
  "instagram.com",
  "github.com",
  "tiktok.com",
  "threads.net",
  "weibo.com",
  "xiaohongshu.com",
]);

/**
 * Normalize concrete URLs into stable structural patterns so loop detection can recognize
 * visits to different profiles/items (e.g. `x.com/karpathy` and `x.com/simonw` → `x.com/:handle`).
 */
export function normalizeUrlPattern(rawUrl: string | undefined): string {
  if (!rawUrl) return "";
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname
      .split("/")
      .filter(Boolean)
      .map((seg, idx, all) => {
        if (/^\d+$/u.test(seg)) return ":id";
        if (/^[0-9a-f]{8,}$/iu.test(seg)) return ":hash";
        if (/^[A-Za-z0-9_-]{24,}$/u.test(seg)) return ":token";
        // Single-segment user handles or dynamic detail slugs after common list segments
        const prev = idx > 0 ? (all[idx - 1] ?? "").toLowerCase() : "";
        if (
          [
            "status",
            "post",
            "posts",
            "item",
            "items",
            "user",
            "users",
            "u",
            "p",
            "profile",
            "repo",
            "issues",
            "pull",
          ].includes(prev)
        ) {
          return ":slug";
        }
        // On known social/profile hosts (e.g. x.com/karpathy), treat non-reserved root segment as :slug
        const normalizedHost = parsed.hostname.toLowerCase().replace(/^www\./u, "");
        if (
          idx === 0 &&
          all.length === 1 &&
          ROOT_HANDLE_HOSTS.has(normalizedHost) &&
          ![
            "home",
            "search",
            "explore",
            "notifications",
            "messages",
            "settings",
            "login",
            "signup",
            "dashboard",
          ].includes(seg.toLowerCase()) &&
          /^[A-Za-z0-9_.-]{2,32}$/u.test(seg)
        ) {
          return ":slug";
        }
        return seg;
      });
    const path = segments.length > 0 ? `/${segments.join("/")}` : "/";
    const queryKeys = [...new Set([...parsed.searchParams.keys()])].sort();
    const qs = queryKeys.length > 0 ? `?${queryKeys.join("&")}` : "";
    return `${parsed.host}${path}${qs}`;
  } catch {
    return rawUrl.slice(0, 120);
  }
}

function summarizeTarget(step: SkillRecordingStep): string | undefined {
  const t = step.target;
  if (!t) return undefined;
  const parts: string[] = [];
  if (t.isCanvas) {
    parts.push("canvas");
  } else if (t.role) {
    parts.push(t.role);
  } else if (t.tag) {
    parts.push(t.tag);
  }
  if (t.name) parts.push(`"${t.name.slice(0, 48)}"`);
  else if (t.placeholder) parts.push(`placeholder="${t.placeholder.slice(0, 40)}"`);
  else if (t.label) parts.push(`label="${t.label.slice(0, 40)}"`);
  if (t.anchor) parts.push(`in:${t.anchor.slice(0, 40)}`);
  if (t.region && !GENERIC_REGION_TAGS.has(t.region.toLowerCase())) {
    parts.push(`region:${t.region.slice(0, 40)}`);
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function formatPoint(pt: {
  x: number;
  y: number;
  relX?: number | undefined;
  relY?: number | undefined;
}): string {
  const vp = `(${(pt.x * 100).toFixed(0)}%,${(pt.y * 100).toFixed(0)}%)`;
  if (pt.relX !== undefined && pt.relY !== undefined) {
    return `${vp} [elem ${(pt.relX * 100).toFixed(0)}%,${(pt.relY * 100).toFixed(0)}%]`;
  }
  return vp;
}

function stepSignature(step: CompactedEpisodeStep): string {
  const urlKey = step.urlPattern ? step.urlPattern.split("?")[0] : "";
  if (step.action === "click" || step.action === "right_click" || step.action === "dblclick") {
    const label = step.targetSummary?.match(/"([^"]+)"/)?.[1] ?? "";
    // Genericize item clicks inside a list (they have candidates) so different items match one loop
    if (step.candidates && step.candidates.length > 0) {
      return `${step.action}:list_item@${urlKey}`;
    }
    return `${step.action}:${label.slice(0, 24)}@${urlKey}`;
  }
  if (step.action === "history_nav") {
    return `history_nav:${step.historyDirection ?? "back"}`;
  }
  if (step.action === "scroll") {
    return `scroll@${urlKey}`;
  }
  if (step.action === "navigate") {
    return `navigate:${urlKey}`;
  }
  return `${step.action}@${urlKey}`;
}

/**
 * Detect repeated action subsequences (length 2..8) representing iterative workflows
 * like: click search result -> browse profile -> click follow -> go back -> repeat.
 */
export function detectLoopPatterns(steps: readonly CompactedEpisodeStep[]): DetectedLoopPattern[] {
  if (steps.length < 4) return [];
  const sigs = steps.map(stepSignature);
  const loops: DetectedLoopPattern[] = [];
  const covered = new Set<number>();

  for (let start = 0; start < sigs.length; start += 1) {
    if (covered.has(start)) continue;
    let best: DetectedLoopPattern | null = null;
    const maxLen = Math.min(8, Math.floor((sigs.length - start) / 2));
    for (let len = maxLen; len >= 2; len -= 1) {
      let iterations = 1;
      while (start + (iterations + 1) * len <= sigs.length) {
        let matches = 0;
        for (let offset = 0; offset < len; offset += 1) {
          if (sigs[start + offset] === sigs[start + iterations * len + offset]) {
            matches += 1;
          }
        }
        // Allow fuzzy match (>=75% identical signatures) to handle optional extra scroll/hover in one iteration
        if (matches / len >= 0.75) {
          iterations += 1;
        } else {
          break;
        }
      }
      if (iterations >= 2) {
        const slice = steps.slice(start, start + len);
        const actions = slice.map((s) => s.action);
        const urlPatterns = [
          ...new Set(slice.map((s) => s.urlPattern).filter(Boolean) as string[]),
        ];
        const humanChain = slice
          .map((s) => {
            if (s.action === "scroll") return "浏览滚动";
            if (s.action === "history_nav")
              return s.historyDirection === "forward" ? "前进" : "返回上一页";
            if (s.action === "navigate") {
              const pathPart = s.urlPattern?.replace(/^[^/]+/u, "") || "/";
              return `进入 ${pathPart}`;
            }
            if (s.candidates?.length) return "点开候选项";
            return s.instruction.slice(0, 22);
          })
          .join(" → ");
        const candidate: DetectedLoopPattern = {
          signature: sigs.slice(start, start + len).join(" | "),
          iterations,
          stepLength: len,
          startStepIndex: start + 1,
          endStepIndex: start + iterations * len,
          actions,
          urlPatterns,
          summary: `第 ${start + 1}~${start + iterations * len} 步检测到 ${iterations} 轮循环（每轮 ${len} 步）：${humanChain}`,
        };
        if (
          !best ||
          candidate.iterations * candidate.stepLength > best.iterations * best.stepLength
        ) {
          best = candidate;
        }
      }
    }
    if (best) {
      loops.push(best);
      for (let i = best.startStepIndex - 1; i < best.endStepIndex; i += 1) {
        covered.add(i);
      }
    }
  }
  return loops;
}

export function compactRecordingEpisode(session: SkillRecordingSession): DemonstrationEpisode {
  const compactedSteps: CompactedEpisodeStep[] = [];
  const candidateContrasts: CandidateContrast[] = [];
  const paramMap = new Map<string, { name: string; label: string; sampleValue?: string }>();

  let hasCanvasInteraction = false;
  let hasDragInteraction = false;
  let hasSelectionCopy = false;

  // Step-level compaction: merge consecutive same-direction scroll bursts on the same page
  const mergedRaw: SkillRecordingStep[] = [];
  for (const step of session.steps) {
    const prev = mergedRaw.at(-1);
    if (
      prev &&
      prev.action === "scroll" &&
      step.action === "scroll" &&
      prev.scroll &&
      step.scroll &&
      prev.scroll.direction === step.scroll.direction &&
      normalizeUrlPattern(prev.url) === normalizeUrlPattern(step.url)
    ) {
      const mergedHeadings = [
        ...new Set([
          ...(prev.scroll.visibleHeadings ?? []),
          ...(step.scroll.visibleHeadings ?? []),
        ]),
      ].slice(0, 6);
      const totalDelta = prev.scroll.deltaPx + step.scroll.deltaPx;
      const totalScreens = Number((prev.scroll.screens + step.scroll.screens).toFixed(1));
      const totalDwell = prev.scroll.dwellMs + step.scroll.dwellMs;
      prev.scroll = {
        direction: prev.scroll.direction,
        deltaPx: totalDelta,
        screens: totalScreens,
        dwellMs: totalDwell,
        ...(mergedHeadings.length > 0 ? { visibleHeadings: mergedHeadings } : {}),
      };
      prev.instruction = `在当前页向${prev.scroll.direction === "down" ? "下" : prev.scroll.direction === "up" ? "上" : prev.scroll.direction === "right" ? "右" : "左"}滚动约 ${totalScreens} 屏（停留 ${(totalDwell / 1000).toFixed(1)}s）`;
      continue;
    }
    mergedRaw.push(structuredClone(step));
  }

  mergedRaw.forEach((step, idx) => {
    const stepNumber = idx + 1;
    const urlPattern = normalizeUrlPattern(step.url);
    if (step.target?.isCanvas || step.drag?.isCanvas) hasCanvasInteraction = true;
    if (step.action === "drag") hasDragInteraction = true;
    if (step.action === "copy_selection") hasSelectionCopy = true;

    const item: CompactedEpisodeStep = {
      stepNumber,
      id: step.id,
      action: step.action,
      instruction: step.instruction,
      ...(urlPattern ? { urlPattern } : {}),
    };

    const targetSummary = summarizeTarget(step);
    if (targetSummary) item.targetSummary = targetSummary;
    if (step.target?.selector) item.selector = step.target.selector;
    if (step.parameter) item.parameter = step.parameter;
    if (step.isParameter !== undefined) item.isParameter = step.isParameter;
    if (step.sampleValue && !step.sensitive) item.sampleValue = step.sampleValue;
    if (step.sensitive) item.sensitive = true;
    if (step.point) item.pointSummary = formatPoint(step.point);
    if (step.drag) {
      const wpCount = step.drag.waypoints?.length ?? 0;
      const dist = step.drag.distancePx ? `, ${Math.round(step.drag.distancePx)}px` : "";
      const toLabel = step.drag.toTarget?.name
        ? ` → "${step.drag.toTarget.name.slice(0, 40)}"`
        : "";
      item.dragSummary = `${formatPoint(step.drag.from)} → ${formatPoint(step.drag.to)}${toLabel}${wpCount > 0 ? ` (${wpCount} 拐点${dist})` : dist ? ` (${dist.slice(2)})` : ""}`;
    }
    if (step.scroll) {
      const headings = step.scroll.visibleHeadings?.length
        ? `；可见：${step.scroll.visibleHeadings.slice(0, 3).join(" / ")}`
        : "";
      item.scrollSummary = `方向=${step.scroll.direction}，约 ${step.scroll.screens} 屏，停留 ${(step.scroll.dwellMs / 1000).toFixed(1)}s${headings}`;
    }
    if (step.selectionText) item.selectionText = step.selectionText;
    if (step.historyDirection) item.historyDirection = step.historyDirection;
    if (step.tabTitle) item.tabTitle = step.tabTitle;
    if (step.effect) item.effect = step.effect;
    if (step.note) item.note = step.note;
    if (step.keyframeId) item.keyframeId = step.keyframeId;

    const locatorCandidates = buildLocatorCandidates(step);
    if (locatorCandidates.length > 0) item.locatorCandidates = locatorCandidates;
    const postCondition = inferPostCondition(step, urlPattern);
    if (postCondition) item.postCondition = postCondition;
    item.riskHint = inferStepRiskHint(step);

    if (step.candidates && step.candidates.length > 0) {
      item.candidates = step.candidates;
      const selected = step.candidates.filter((c) => c.selected).map((c) => c.text);
      const skipped = step.candidates.filter((c) => !c.selected).map((c) => c.text);
      if (selected.length > 0 && skipped.length > 0) {
        candidateContrasts.push({
          stepNumber,
          urlPattern,
          selected,
          skipped: skipped.slice(0, 4),
        });
      }
    }

    if (step.isParameter && step.parameter && !step.sensitive && !paramMap.has(step.parameter)) {
      paramMap.set(step.parameter, {
        name: step.parameter,
        label:
          step.target?.name || step.target?.placeholder || step.target?.label || step.parameter,
        ...(step.sampleValue ? { sampleValue: step.sampleValue } : {}),
      });
    }

    compactedSteps.push(item);
  });

  const detectedLoops = detectLoopPatterns(compactedSteps);
  const recordedHost = (() => {
    if (!session.origin) return "";
    try {
      return new URL(session.origin).hostname;
    } catch {
      return "";
    }
  })();

  const endedAt = session.stoppedAt ?? session.updatedAt ?? session.startedAt;
  const durationMs = Math.max(0, endedAt - session.startedAt);

  // Deduplicate repeated page context snapshots by (urlPattern, title), keeping latest headings.
  const dedupedContexts: SkillRecordingPageContext[] = [];
  const contextIndex = new Map<string, number>();
  for (const snapshot of session.contextSnapshots ?? []) {
    const normalizedPattern = normalizeUrlPattern(snapshot.url) || snapshot.urlPattern;
    const normalizedSnapshot: SkillRecordingPageContext = {
      ...snapshot,
      urlPattern: normalizedPattern,
    };
    const key = `${normalizedPattern}::${snapshot.title ?? ""}`;
    const existingIdx = contextIndex.get(key);
    if (existingIdx !== undefined) {
      dedupedContexts[existingIdx] = normalizedSnapshot;
    } else {
      contextIndex.set(key, dedupedContexts.length);
      dedupedContexts.push(normalizedSnapshot);
    }
  }

  return {
    schemaVersion: 3,
    recordingId: session.id,
    goal: session.goal.trim(),
    origin: session.origin,
    recordedHost,
    rawStepCount: session.steps.length,
    compactedStepCount: compactedSteps.length,
    durationMs,
    hasCanvasInteraction,
    hasDragInteraction,
    hasSelectionCopy,
    pageContexts: dedupedContexts.slice(-12),
    steps: compactedSteps,
    detectedLoops,
    candidateContrasts: candidateContrasts.slice(0, 8),
    inferredParameters: [...paramMap.values()],
    keyframes: (session.keyframes ?? []).map(({ dataUrl, ...rest }) => ({
      ...rest,
      hasImage: Boolean(dataUrl || rest.artifactFileRef),
    })),
    warnings: [...session.warnings],
  };
}

/**
 * Format a DemonstrationEpisode into a token-budgeted narrative block for the LLM.
 */
export function formatEpisodeForPrompt(episode: DemonstrationEpisode, maxChars = 9_000): string {
  const lines: string[] = [];

  if (episode.pageContexts.length > 0) {
    lines.push("### 访问过的页面上下文");
    for (const ctx of episode.pageContexts.slice(0, 8)) {
      const titlePart = ctx.title ? `「${ctx.title.slice(0, 60)}」` : "";
      const kindPart = ctx.pageKind ? ` [${ctx.pageKind}]` : "";
      const headPart = ctx.headings?.length
        ? ` · 标题: ${ctx.headings.slice(0, 3).join(" / ")}`
        : "";
      lines.push(`- \`${ctx.urlPattern}\`${kindPart} ${titlePart}${headPart}`.trim());
    }
    lines.push("");
  }

  lines.push("### 演示动作时间线（含因果与上下文）");
  for (const step of episode.steps) {
    const parts: string[] = [`${step.stepNumber}. [${step.action}] ${step.instruction}`];
    if (step.isParameter && step.parameter) {
      parts.push(
        `(运行时参数: ${step.parameter}${step.sampleValue ? `, 示例=${JSON.stringify(step.sampleValue)}` : ""})`,
      );
    } else if (step.sampleValue && !step.sensitive) {
      parts.push(`(固定值=${JSON.stringify(step.sampleValue)})`);
    } else if (step.sensitive) {
      parts.push("(敏感输入已脱敏)");
    }
    if (step.targetSummary) parts.push(`目标=${step.targetSummary}`);
    if (step.selector) parts.push(`selector=\`${step.selector}\``);
    if (step.pointSummary && !step.dragSummary) parts.push(`坐标=${step.pointSummary}`);
    if (step.dragSummary) parts.push(`拖拽=${step.dragSummary}`);
    if (step.scrollSummary) parts.push(`浏览(${step.scrollSummary})`);
    if (step.selectionText) parts.push(`复制内容=${JSON.stringify(step.selectionText)}`);
    if (step.urlPattern && (step.action === "navigate" || step.action === "tab_switch")) {
      parts.push(`→ \`${step.urlPattern}\``);
    }
    if (step.effect) parts.push(`结果=${step.effect}`);
    if (step.keyframeId) parts.push(`[含视觉关键帧:${step.keyframeId}]`);
    if (step.note) parts.push(`【用户备注: ${step.note}】`);
    lines.push(parts.join(" "));
  }

  if (episode.candidateContrasts.length > 0) {
    lines.push("", "### 列表候选对比（用于推断用户的筛选偏好）");
    for (const c of episode.candidateContrasts) {
      lines.push(
        `- 第 ${c.stepNumber} 步（\`${c.urlPattern}\`）：选中了 ${c.selected.map((s) => `「${s}」`).join("、")}；同屏跳过了 ${c.skipped.map((s) => `「${s}」`).join("、")}`,
      );
    }
  }

  if (episode.detectedLoops.length > 0) {
    lines.push("", "### 检测到的重复循环模式（请重点抽象为循环结构）");
    for (const loop of episode.detectedLoops) {
      lines.push(`- ${loop.summary}`);
    }
  }

  if (episode.keyframes.length > 0) {
    lines.push(
      "",
      `### 视觉关键帧（共 ${episode.keyframes.length} 张，用于画布/视觉元素定位参考）`,
    );
    for (const kf of episode.keyframes) {
      lines.push(
        `- ${kf.id}（原因: ${kf.reason}${kf.artifactPath ? `, 文件: \`${kf.artifactPath}\`` : ""}）`,
      );
    }
  }

  const joined = lines.join("\n");
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars - 40)}\n…（后续上下文已按预算截断）`;
}

const COMMIT_VERB_PATTERN =
  /(?:submit|send|pay|checkout|purchase|order|delete|remove|publish|confirm|post|save\s+and\s+publish|提交|发送|支付|结算|下单|删除|移除|发布|确认提交|确认购买)/iu;

function buildLocatorCandidates(step: SkillRecordingStep): SkillStepLocatorCandidate[] {
  const t = step.target;
  if (!t) return [];
  const candidate: SkillStepLocatorCandidate = {};
  if (t.role) candidate.role = t.role.slice(0, 80);
  if (t.name) candidate.name = t.name.slice(0, 160);
  if (t.label) candidate.label = t.label.slice(0, 160);
  if (t.placeholder) candidate.placeholder = t.placeholder.slice(0, 100);
  if (t.anchor) candidate.textAnchor = t.anchor.slice(0, 160);
  if (t.selector && !/:nth-(?:child|of-type)|:eq\(|#webassist/iu.test(t.selector)) {
    candidate.css = t.selector.slice(0, 240);
  }
  return Object.keys(candidate).length > 0 ? [candidate] : [];
}

function inferPostCondition(
  step: SkillRecordingStep,
  urlPattern: string,
): SkillStepPostCondition | undefined {
  const post: SkillStepPostCondition = {};
  if (step.action === "navigate" && urlPattern) {
    const pathPart = urlPattern.includes("/") ? urlPattern.slice(urlPattern.indexOf("/")) : "";
    if (pathPart && !pathPart.includes(":")) {
      post.urlIncludes = pathPart.slice(0, 240);
    }
  }
  if (step.effect && /url|跳转|导航/iu.test(step.effect) && urlPattern) {
    const pathPart = urlPattern.includes("/") ? urlPattern.slice(urlPattern.indexOf("/")) : "";
    if (pathPart && !pathPart.includes(":")) {
      post.urlIncludes = pathPart.slice(0, 240);
    }
  }
  return Object.keys(post).length > 0 ? post : undefined;
}

function inferStepRiskHint(step: SkillRecordingStep): SkillStepRiskHint {
  if (
    step.action === "scroll" ||
    step.action === "hover" ||
    step.action === "copy_selection" ||
    step.action === "navigate" ||
    step.action === "tab_switch" ||
    step.action === "history_nav"
  ) {
    return "read";
  }
  const probeText = [step.instruction, step.target?.name, step.target?.label, step.target?.anchor]
    .filter(Boolean)
    .join(" ");
  if (
    (step.action === "click" || step.action === "dblclick" || step.action === "keypress") &&
    COMMIT_VERB_PATTERN.test(probeText)
  ) {
    return "commit";
  }
  return "reversible-write";
}

export function compileEpisodeToSkillSteps(episode: DemonstrationEpisode): SkillGuideStep[] {
  const mapped: SkillGuideStep[] = [];
  for (const step of episode.steps) {
    const actionMap: Partial<Record<CompactedEpisodeStep["action"], SkillGuideStep["action"]>> = {
      click: "click",
      dblclick: "dblclick",
      right_click: "right_click",
      hover: "hover",
      drag: "drag",
      scroll: "scroll",
      input: "input",
      select: "select",
      check: "check",
      upload: "upload",
      navigate: "navigate",
      keypress: "keypress",
    };
    const skillAction = actionMap[step.action];
    if (!skillAction) continue;
    const primaryLocator = step.locatorCandidates?.[0];
    const target = primaryLocator
      ? {
          ...(primaryLocator.role ? { role: primaryLocator.role } : {}),
          ...(primaryLocator.name ? { name: primaryLocator.name } : {}),
          ...(primaryLocator.label ? { label: primaryLocator.label } : {}),
          ...(primaryLocator.placeholder ? { placeholder: primaryLocator.placeholder } : {}),
          ...(primaryLocator.css ? { selector: primaryLocator.css } : {}),
          ...(primaryLocator.textAnchor ? { anchor: primaryLocator.textAnchor } : {}),
        }
      : undefined;
    mapped.push({
      action: skillAction,
      instruction: step.instruction,
      ...(target && Object.keys(target).length > 0 ? { target } : {}),
      ...(step.locatorCandidates && step.locatorCandidates.length > 0
        ? { locatorCandidates: step.locatorCandidates }
        : {}),
      ...(step.postCondition ? { postCondition: step.postCondition } : {}),
      ...(step.riskHint ? { riskHint: step.riskHint } : {}),
      ...(step.parameter ? { parameter: step.parameter } : {}),
    });
  }
  return mapped;
}
