import type {
  FastLanePlanner,
  FastLanePlanResult,
  SnapshotElementLite,
  VisionFrameSource,
} from "@duoflow/agent-core";
import type { UIElement } from "@opendive/stream/hybrid";
import {
  type ActionCommand,
  createSafetyGate,
  matchInstantAction,
} from "@opendive/stream/orchestrator";

const ZH_SCROLL_RE = /^请?向(上|下)滚动(?:\s*(\d+))?$/u;

function toOpenDiveElements(elements: readonly SnapshotElementLite[]): UIElement[] {
  return elements.map((el) => ({
    n: el.idx,
    role: el.role || "generic",
    x: el.x ?? 0,
    y: el.y ?? 0,
    // OpenDive's matchElement rejects zero-area elements; supply sensible fallback dimensions
    // when lightweight snapshot entries omit bounding boxes.
    w: el.width && el.width > 0 ? el.width : 100,
    h: el.height && el.height > 0 ? el.height : 32,
    ...(el.label ? { title: el.label, label: el.label } : {}),
    ...(el.placeholder ? { placeholder: el.placeholder } : {}),
    ...(el.value ? { value: el.value } : {}),
    ...(el.enabled !== undefined ? { enabled: el.enabled } : {}),
  }));
}

/**
 * OpenDive Lane-0 zero-LLM fast-lane planner powered by real `@opendive/stream/orchestrator`
 * (`matchInstantAction` + `matchElement` ordinal/visual negative rejection + `createSafetyGate`
 * multilingual risky-label floor).
 *
 * Strictly emits DuoFlow's real registered tools (`click_element` / `scroll`) which MUST still
 * execute through DuoFlow's `Dispatcher` (preserving `read_only`, `guarded` approvals & audit).
 */
export function createOpenDiveFastLanePlanner(deps: {
  frameSource: VisionFrameSource;
}): FastLanePlanner {
  const safetyGate = createSafetyGate();

  return {
    id: "opendive-fast-lane",

    async tryPlan(input): Promise<FastLanePlanResult | null> {
      const cleaned = input.userText
        .trim()
        .replace(/[.!?。！？]+$/u, "")
        .trim();
      if (!cleaned || cleaned.includes("\n")) return null;

      // Chinese single-step scroll convenience (maps to DuoFlow's real `scroll` tool)
      const zhScroll = ZH_SCROLL_RE.exec(cleaned);
      if (zhScroll) {
        const direction = zhScroll[1] === "下" ? "down" : "up";
        const steps = zhScroll[2] ? Math.min(30, Math.max(1, Number.parseInt(zhScroll[2], 10))) : 3;
        const y = steps * 120;
        return {
          toolName: "scroll",
          arguments: { direction, y },
          reason: `instant-scroll-${direction}`,
          summary: `已通过快车道向${direction === "down" ? "下" : "上"}滚动页面。`,
        };
      }

      const uiElements = toOpenDiveElements(input.elements);
      const commands = matchInstantAction(cleaned, uiElements, {
        width: input.viewportWidth,
        height: input.viewportHeight,
        app: "Google Chrome",
      });
      if (!commands || commands.length !== 1) return null;

      const cmd: ActionCommand = commands[0]!;
      const verdict = await safetyGate.assess(cmd, uiElements);
      // Fail-closed: any denied or risky/confirm-required target (e.g. Send/Delete/Pay/提交/删除)
      // must NOT bypass the full LLM + DuoFlow approval workflow.
      if (verdict.action !== "allow") {
        return null;
      }

      if (cmd.kind === "scroll") {
        const direction = cmd.dy >= 0 ? "down" : "up";
        const y = Math.abs(cmd.dy);
        return {
          toolName: "scroll",
          arguments: { direction, ...(y > 0 ? { y } : {}) },
          reason: `instant-scroll-${direction}`,
          summary: `已通过快车道向${direction === "down" ? "下" : "上"}滚动页面。`,
        };
      }

      if (cmd.kind === "el_press") {
        const label = cmd.element.title || cmd.element.label || `#${cmd.n}`;
        return {
          toolName: "click_element",
          arguments: { idx: cmd.n },
          reason: `instant-click-idx-${cmd.n}`,
          summary: `已通过零模型快车道点击「${label}」（#${cmd.n}）。`,
        };
      }

      // Browser-level keyboard shortcuts (`press` cmd+t/r/f/z) fall back cleanly to DuoFlow Agent.
      return null;
    },

    async waitForSettle(opts) {
      if (!deps.frameSource.waitForSettle) return false;
      return deps.frameSource.waitForSettle(opts);
    },
  };
}
