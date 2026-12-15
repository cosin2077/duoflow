import type { PageTarget } from "@duoflow/contracts";
import {
  type BatchActionStep,
  type PageSnapshot,
  type SnapshotNode,
  TargetRiskSchema,
} from "../page-control/types";
import type { PageCommandSender } from "./page-tools";
import type { SkillGuide, SkillGuideStep, SkillStepLocatorCandidate } from "./skill-guides";

export interface DeterministicStepRecord {
  stepIndex: number;
  action: SkillGuideStep["action"];
  ok: boolean;
  matchedBy?: string;
  idx?: number;
  note?: string;
}

export interface DeterministicSkillRunResult {
  type: "deterministic-skill-run";
  name: string;
  version: number;
  mode: "deterministic";
  status: "completed" | "paused_for_commit_approval" | "handoff_to_llm";
  completedCount: number;
  totalSteps: number;
  completedSteps: DeterministicStepRecord[];
  failedStepIndex?: number;
  pausedStepIndex?: number;
  failureReason?: string;
  remainingSteps: Array<{ index: number; step: SkillGuideStep; runtimeValue?: unknown }>;
  lastCausalDelta?: unknown;
  instruction: string;
}

function normalizeText(value: string | undefined): string {
  return (value ?? "").replace(/\s+/gu, " ").trim().toLowerCase();
}

function candidateListForStep(step: SkillGuideStep): SkillStepLocatorCandidate[] {
  const list: SkillStepLocatorCandidate[] = [];
  if (step.locatorCandidates && step.locatorCandidates.length > 0) {
    list.push(...step.locatorCandidates);
  }
  if (step.target) {
    const fallback: SkillStepLocatorCandidate = {
      ...(step.target.role ? { role: step.target.role } : {}),
      ...(step.target.name ? { name: step.target.name } : {}),
      ...(step.target.label ? { label: step.target.label } : {}),
      ...(step.target.placeholder ? { placeholder: step.target.placeholder } : {}),
      ...(step.target.selector ? { css: step.target.selector } : {}),
      ...(step.target.anchor ? { textAnchor: step.target.anchor } : {}),
    };
    if (Object.keys(fallback).length > 0) list.push(fallback);
  }
  return list;
}

function scoreNodeAgainstCandidate(
  node: SnapshotNode,
  candidate: SkillStepLocatorCandidate,
): { score: number; matchedBy: string } {
  if (node.disabled) return { score: 0, matchedBy: "" };
  let score = 0;
  const reasons: string[] = [];

  const nodeName = normalizeText(node.name);
  const nodePlaceholder = normalizeText(node.placeholder);
  const nodeRole = normalizeText(node.role);
  const nodeTag = normalizeText(node.tag);

  const candName = normalizeText(candidate.name);
  const candLabel = normalizeText(candidate.label);
  const candPlaceholder = normalizeText(candidate.placeholder);
  const candRole = normalizeText(candidate.role);
  const candAnchor = normalizeText(candidate.textAnchor);

  if (candName) {
    if (nodeName === candName) {
      score += 60;
      reasons.push("exact-name");
    } else if (nodeName && (nodeName.includes(candName) || candName.includes(nodeName))) {
      score += 32;
      reasons.push("partial-name");
    }
  }
  if (candLabel) {
    if (nodeName === candLabel || nodePlaceholder === candLabel) {
      score += 55;
      reasons.push("exact-label");
    } else if (nodeName.includes(candLabel) || nodePlaceholder.includes(candLabel)) {
      score += 28;
      reasons.push("partial-label");
    }
  }
  if (candPlaceholder) {
    if (nodePlaceholder === candPlaceholder || nodeName === candPlaceholder) {
      score += 50;
      reasons.push("exact-placeholder");
    } else if (nodePlaceholder.includes(candPlaceholder)) {
      score += 24;
      reasons.push("partial-placeholder");
    }
  }
  if (candAnchor && nodeName.includes(candAnchor)) {
    score += 18;
    reasons.push("text-anchor");
  }

  if (candRole) {
    if (nodeRole === candRole || nodeTag === candRole) {
      score += 20;
      reasons.push("role");
    } else if (
      (candRole === "textbox" && (nodeTag === "input" || nodeTag === "textarea")) ||
      (candRole === "combobox" && nodeTag === "select")
    ) {
      score += 15;
      reasons.push("role-tag");
    } else {
      // Role mismatch reduces confidence so we don't click a link instead of a button with similar text
      score -= 12;
    }
  }

  return { score, matchedBy: reasons.join("+") };
}

export function resolveNodeForSkillStep(
  snapshot: PageSnapshot,
  step: SkillGuideStep,
): { node: SnapshotNode; score: number; matchedBy: string } | undefined {
  const candidates = candidateListForStep(step);
  if (candidates.length === 0) return undefined;

  let best: { node: SnapshotNode; score: number; matchedBy: string } | undefined;
  let secondScore = 0;

  for (const candidate of candidates) {
    for (const node of snapshot.nodes) {
      const evaluated = scoreNodeAgainstCandidate(node, candidate);
      if (evaluated.score <= 0) continue;
      if (!best || evaluated.score > best.score) {
        if (best && best.node.index !== node.index) {
          secondScore = Math.max(secondScore, best.score);
        }
        best = { node, score: evaluated.score, matchedBy: evaluated.matchedBy };
      } else if (best.node.index !== node.index && evaluated.score > secondScore) {
        secondScore = evaluated.score;
      }
    }
    // Early exit on a clear exact match
    if (best && best.score >= 60 && best.score - secondScore >= 15) break;
  }

  if (!best || best.score < 32) return undefined;
  // Reject ambiguous ties so deterministic replay never clicks the wrong element
  if (secondScore > 0 && best.score - secondScore < 10) return undefined;
  return best;
}

export function hasCompiledDeterministicPlan(guide: SkillGuide): boolean {
  return guide.steps.some(
    (step) =>
      (step.locatorCandidates !== undefined && step.locatorCandidates.length > 0) ||
      step.postCondition !== undefined ||
      step.riskHint !== undefined,
  );
}

function interpolateRuntimeValue(
  step: SkillGuideStep,
  parameters: Record<string, unknown>,
): string | undefined {
  if (step.parameter && Object.hasOwn(parameters, step.parameter)) {
    const val = parameters[step.parameter];
    if (val === undefined || val === null) return undefined;
    return String(val);
  }
  return undefined;
}

function remainingStepsFrom(
  guide: SkillGuide,
  startIndex: number,
  parameters: Record<string, unknown>,
): DeterministicSkillRunResult["remainingSteps"] {
  return guide.steps.slice(startIndex).map((step, offset) => {
    const runtimeValue = step.parameter === undefined ? undefined : parameters[step.parameter];
    return {
      index: startIndex + offset + 1,
      step,
      ...(runtimeValue === undefined ? {} : { runtimeValue }),
    };
  });
}

function isDeterministicActionSupported(action: SkillGuideStep["action"]): boolean {
  return [
    "input",
    "select",
    "check",
    "click",
    "dblclick",
    "right_click",
    "hover",
    "scroll",
    "keypress",
    "wait",
  ].includes(action);
}

export async function executeDeterministicSkillGuide(
  guide: SkillGuide,
  parameters: Record<string, unknown>,
  deps: {
    send: PageCommandSender;
    target: PageTarget;
    signal?: AbortSignal | undefined;
  },
): Promise<DeterministicSkillRunResult> {
  const completedSteps: DeterministicStepRecord[] = [];
  let lastCausalDelta: unknown;
  let currentSnapshot: PageSnapshot | undefined;

  const refreshSnapshot = async (): Promise<PageSnapshot> => {
    const snap = (await deps.send(deps.target, { type: "snapshot" }, deps.signal)) as PageSnapshot;
    if (!snap || typeof snap !== "object" || !Array.isArray(snap.nodes)) {
      throw new Error("页面快照返回格式无效");
    }
    currentSnapshot = snap;
    return snap;
  };

  const handoff = (
    failedStepIndex: number,
    failureReason: string,
  ): DeterministicSkillRunResult => ({
    type: "deterministic-skill-run",
    name: guide.name,
    version: guide.version,
    mode: "deterministic",
    status: "handoff_to_llm",
    completedCount: completedSteps.length,
    totalSteps: guide.steps.length,
    completedSteps,
    failedStepIndex: failedStepIndex + 1,
    failureReason,
    remainingSteps: remainingStepsFrom(guide, failedStepIndex, parameters),
    ...(lastCausalDelta === undefined ? {} : { lastCausalDelta }),
    instruction: `确定性微技能已完成前 ${completedSteps.length} 步，在第 ${failedStepIndex + 1} 步遇到偏差（${failureReason}）。请直接基于当前页面状态仅对剩余步骤进行局部自愈。`,
  });

  if (guide.steps.length === 0) {
    return handoff(0, "该技能仅含 Markdown 指南正文，无可执行结构化步骤");
  }

  for (let i = 0; i < guide.steps.length; i += 1) {
    deps.signal?.throwIfAborted();
    const step = guide.steps[i]!;
    if (!isDeterministicActionSupported(step.action)) {
      return handoff(i, `步骤 action="${step.action}" 需要 LLM 语义判断或人工辅助`);
    }

    // Never execute a declared commit step without handing back for guarded approval!
    if (step.riskHint === "commit") {
      return {
        type: "deterministic-skill-run",
        name: guide.name,
        version: guide.version,
        mode: "deterministic",
        status: "paused_for_commit_approval",
        completedCount: completedSteps.length,
        totalSteps: guide.steps.length,
        completedSteps,
        pausedStepIndex: i + 1,
        remainingSteps: remainingStepsFrom(guide, i, parameters),
        ...(lastCausalDelta === undefined ? {} : { lastCausalDelta }),
        instruction: `确定性微技能已完成前 ${completedSteps.length} 步，第 ${i + 1} 步（${step.instruction ?? step.action}）为高风险提交/外部写入操作，已自动暂停。请先向用户确认或使用常规交互工具走审批流程继续。`,
      };
    }

    let snapshot: PageSnapshot;
    try {
      snapshot = currentSnapshot ?? (await refreshSnapshot());
    } catch (error) {
      return handoff(
        i,
        `获取页面快照失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    let resolvedIdx: number | undefined;
    let matchedBy: string | undefined;
    const needsElement = !["scroll", "wait", "keypress"].includes(step.action);
    if (needsElement || candidateListForStep(step).length > 0) {
      let resolved = resolveNodeForSkillStep(snapshot, step);
      if (!resolved && currentSnapshot) {
        // Retry once with a fresh snapshot in case DOM updated asynchronously
        try {
          snapshot = await refreshSnapshot();
          resolved = resolveNodeForSkillStep(snapshot, step);
        } catch {
          resolved = undefined;
        }
      }
      if (!resolved && needsElement) {
        return handoff(
          i,
          `未能在当前页面唯一定位第 ${i + 1} 步目标（${step.instruction ?? step.action}）`,
        );
      }
      if (resolved) {
        resolvedIdx = resolved.node.index;
        matchedBy = resolved.matchedBy;
      }
    }

    // Double-check live DOM risk on click / keypress steps (fail closed on page-commit!)
    if (
      step.action === "click" ||
      step.action === "dblclick" ||
      step.action === "right_click" ||
      step.action === "keypress"
    ) {
      try {
        const riskProbe = TargetRiskSchema.parse(
          await deps.send(
            deps.target,
            {
              type: "classifyTarget",
              ...(resolvedIdx === undefined ? {} : { index: resolvedIdx }),
              revision: snapshot.revision,
              ...(step.action === "keypress" ? { key: "Enter", modifiers: [] } : { modifiers: [] }),
            },
            deps.signal,
          ),
        );
        if (riskProbe.risk === "page-commit") {
          return {
            type: "deterministic-skill-run",
            name: guide.name,
            version: guide.version,
            mode: "deterministic",
            status: "paused_for_commit_approval",
            completedCount: completedSteps.length,
            totalSteps: guide.steps.length,
            completedSteps,
            pausedStepIndex: i + 1,
            remainingSteps: remainingStepsFrom(guide, i, parameters),
            ...(lastCausalDelta === undefined ? {} : { lastCausalDelta }),
            instruction: `确定性微技能已完成前 ${completedSteps.length} 步，第 ${i + 1} 步命中高风险提交目标（${riskProbe.label ?? riskProbe.hit}），已自动暂停并交回审批流程。`,
          };
        }
      } catch (error) {
        return handoff(
          i,
          `风险预检失败: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // Build batch step for this single compiled action
    let batchStep: BatchActionStep;
    if (step.action === "input") {
      const value = interpolateRuntimeValue(step, parameters);
      if (value === undefined) {
        return handoff(i, `缺少步骤 ${i + 1} 的运行时输入参数 ${step.parameter ?? ""}`);
      }
      batchStep = {
        action: "input",
        ...(resolvedIdx === undefined ? {} : { idx: resolvedIdx }),
        text: value,
        ...(step.postCondition?.valueEquals ? { expectValue: step.postCondition.valueEquals } : {}),
      };
    } else if (step.action === "select") {
      const value = interpolateRuntimeValue(step, parameters);
      if (value === undefined || resolvedIdx === undefined) {
        return handoff(i, `缺少步骤 ${i + 1} 的运行时下拉选项参数或目标`);
      }
      batchStep = { action: "select", idx: resolvedIdx, values: [value] };
    } else if (step.action === "check") {
      if (resolvedIdx === undefined) return handoff(i, "缺少复选框目标");
      batchStep = {
        action: "check",
        idx: resolvedIdx,
        ...(step.state === undefined ? {} : { checked: step.state }),
      };
    } else if (
      step.action === "click" ||
      step.action === "dblclick" ||
      step.action === "right_click"
    ) {
      if (resolvedIdx === undefined) return handoff(i, "缺少点击目标");
      batchStep = {
        action: "click",
        idx: resolvedIdx,
        button: step.action === "right_click" ? "right" : "left",
        clickCount: step.action === "dblclick" ? 2 : 1,
        modifiers: [],
      };
    } else if (step.action === "hover") {
      if (resolvedIdx === undefined) return handoff(i, "缺少悬停目标");
      batchStep = { action: "hover", idx: resolvedIdx };
    } else if (step.action === "scroll") {
      batchStep = {
        action: "scroll",
        ...(resolvedIdx === undefined ? {} : { idx: resolvedIdx }),
        direction: "down",
      };
    } else if (step.action === "keypress") {
      batchStep = {
        action: "pressKey",
        ...(resolvedIdx === undefined ? {} : { idx: resolvedIdx }),
        key: "Enter",
        modifiers: [],
      };
    } else {
      // wait
      const selector = step.postCondition?.selectorVisible ?? step.target?.selector;
      if (!selector) return handoff(i, "wait 步骤缺少可验证的 selector");
      batchStep = { action: "waitFor", selector, state: "visible", timeoutMs: 5_000 };
    }

    const batchSteps: BatchActionStep[] = [batchStep];
    if (step.postCondition?.selectorVisible && batchStep.action !== "waitFor") {
      batchSteps.push({
        action: "waitFor",
        selector: step.postCondition.selectorVisible,
        state: "visible",
        timeoutMs: 4_000,
      });
    }
    if (step.postCondition?.networkStatus !== undefined) {
      batchSteps.push({
        action: "waitNetwork",
        statusMin: step.postCondition.networkStatus,
        statusMax: step.postCondition.networkStatus,
        timeoutMs: 4_000,
      });
    }

    try {
      const outcome = (await deps.send(
        deps.target,
        {
          type: "batchActions",
          revision: snapshot.revision,
          steps: batchSteps,
          onError: "abort",
          stopOnUrlChange: false,
          settleMs: 180,
          commitApproved: false,
        },
        deps.signal,
      )) as {
        ok: boolean;
        error?: string;
        causalDelta?: { urlChanged?: { from: string; to: string } };
      };
      lastCausalDelta = outcome.causalDelta;
      if (!outcome.ok) {
        return handoff(i, outcome.error ?? "步骤执行失败");
      }
      if (step.postCondition?.urlIncludes) {
        const nextUrl = outcome.causalDelta?.urlChanged?.to ?? snapshot.url;
        if (!nextUrl.includes(step.postCondition.urlIncludes)) {
          const postSnap = await refreshSnapshot();
          if (!postSnap.url.includes(step.postCondition.urlIncludes)) {
            return handoff(
              i,
              `后置条件未满足：URL 未包含 "${step.postCondition.urlIncludes}"（当前 ${postSnap.url}）`,
            );
          }
        }
      }
    } catch (error) {
      return handoff(i, error instanceof Error ? error.message : String(error));
    }

    completedSteps.push({
      stepIndex: i + 1,
      action: step.action,
      ok: true,
      ...(matchedBy ? { matchedBy } : {}),
      ...(resolvedIdx === undefined ? {} : { idx: resolvedIdx }),
    });

    // Click / select / keypress / check may mutate DOM; invalidate cached snapshot for next step
    if (["click", "dblclick", "right_click", "select", "check", "keypress"].includes(step.action)) {
      currentSnapshot = undefined;
    }
  }

  return {
    type: "deterministic-skill-run",
    name: guide.name,
    version: guide.version,
    mode: "deterministic",
    status: "completed",
    completedCount: completedSteps.length,
    totalSteps: guide.steps.length,
    completedSteps,
    remainingSteps: [],
    ...(lastCausalDelta === undefined ? {} : { lastCausalDelta }),
    instruction: `确定性微技能已一次自动完成全部 ${completedSteps.length} 步操作，请核对最终页面结果后直接向用户汇报。`,
  };
}
