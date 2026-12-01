import type { FrameExtractionRequestItem } from "./offscreen-messages";
import type { FrameOverlaySpec } from "./som-renderer";
import type { DomSetElement, DomSetSnapshot, PointerTraceEvent, SkillRecordingStep } from "./types";

export interface PlannedKeyframe {
  frameLabel: string;
  timestampMs: number;
  reason: string;
  priority: number;
  overlay: FrameOverlaySpec;
  snapshot?: DomSetSnapshot;
}

export interface SmartKeyframePlan {
  frames: PlannedKeyframe[];
  extractionRequests: FrameExtractionRequestItem[];
  compressedTraceText: string;
  frameTextBlocks: Array<{
    frameLabel: string;
    timestampMs: number;
    header: string;
    domDeltaText: string;
    traceSegmentText: string;
  }>;
}

const SIGNIFICANT_ACTION_KINDS = new Set<PointerTraceEvent["kind"]>([
  "click",
  "dblclick",
  "right_click",
  "drag_start",
  "drag_end",
  "hover",
  "input",
  "navigate",
  "tab_switch",
]);

function formatSec(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(2)}s`;
}

function actionCaption(ev?: PointerTraceEvent): string | undefined {
  if (!ev) return undefined;
  const elTag = ev.elementId ? ` [${ev.elementId}]` : "";
  switch (ev.kind) {
    case "click":
      return `L-CLICK${elTag}`;
    case "dblclick":
      return `DBL-CLICK${elTag}`;
    case "right_click":
      return `R-CLICK${elTag}`;
    case "hover":
      return `HOVER${elTag}${ev.dwellMs ? ` ${(ev.dwellMs / 1000).toFixed(1)}s` : ""}`;
    case "drag_start":
      return `DRAG-START${elTag}`;
    case "drag_end":
      return `DRAG-END${elTag}`;
    case "input":
      return `INPUT${elTag}`;
    case "keydown":
      return `KEY ${ev.key ?? ""}`.trim();
    case "wheel":
      return `SCROLL ${(ev.deltaY ?? 0) >= 0 ? "DOWN" : "UP"}`;
    case "navigate":
      return "NAVIGATE";
    case "tab_switch":
      return "TAB-SWITCH";
    default:
      return undefined;
  }
}

export function findClosestDomSnapshot(
  snapshots: readonly DomSetSnapshot[],
  timestampMs: number,
): DomSetSnapshot | undefined {
  if (snapshots.length === 0) return undefined;
  let bestBefore: DomSetSnapshot | undefined;
  let bestAfter: DomSetSnapshot | undefined;
  for (const snap of snapshots) {
    if (snap.t <= timestampMs) {
      if (!bestBefore || snap.t > bestBefore.t) bestBefore = snap;
    } else if (!bestAfter || snap.t < bestAfter.t) {
      bestAfter = snap;
    }
  }
  if (bestBefore && bestAfter) {
    // Prefer snapshot right at/before timestamp unless an after-snapshot is much closer (<120ms).
    if (bestAfter.t - timestampMs <= 120 && timestampMs - bestBefore.t > 250) {
      return bestAfter;
    }
    return bestBefore;
  }
  return bestBefore ?? bestAfter;
}

/**
 * Builds the exact SoM + mouse trail overlay payload for any timestamp in a recording.
 * Used both for initial smart keyframes and on-demand 100ms zoom-in inspection.
 */
export function buildOverlaySpecForTimestamp(input: {
  timestampMs: number;
  frameLabel: string;
  trace: readonly PointerTraceEvent[];
  domSnapshots: readonly DomSetSnapshot[];
  captionOverride?: string | undefined;
}): { overlay: FrameOverlaySpec; snapshot?: DomSetSnapshot } {
  const { timestampMs, frameLabel, trace, domSnapshots } = input;
  const snapshot = findClosestDomSnapshot(domSnapshots, timestampMs);

  // Past 450ms pointer trail (sampled up to 16 points)
  const trailWindowStart = Math.max(0, timestampMs - 450);
  const trailRaw = trace.filter(
    (ev) =>
      ev.t >= trailWindowStart &&
      ev.t <= timestampMs + 30 &&
      typeof ev.x === "number" &&
      typeof ev.y === "number",
  );
  const pointerTrail =
    trailRaw.length <= 16
      ? trailRaw
      : trailRaw.filter(
          (_, idx) => idx === trailRaw.length - 1 || idx % Math.ceil(trailRaw.length / 16) === 0,
        );

  // Closest significant action within ±180ms
  let actionEvent: PointerTraceEvent | undefined;
  let bestDist = 181;
  for (const ev of trace) {
    if (!SIGNIFICANT_ACTION_KINDS.has(ev.kind) && ev.kind !== "keydown") continue;
    const dist = Math.abs(ev.t - timestampMs);
    if (dist < bestDist) {
      bestDist = dist;
      actionEvent = ev;
    }
  }

  const activeElementId =
    actionEvent?.elementId ??
    [...pointerTrail].reverse().find((ev) => ev.elementId !== undefined)?.elementId;

  const caption = input.captionOverride ?? actionCaption(actionEvent);

  const overlay: FrameOverlaySpec = {
    frameLabel,
    timestampMs,
    ...(caption ? { caption } : {}),
    ...(snapshot?.viewport ? { viewport: snapshot.viewport } : {}),
    elements: snapshot?.elements ?? [],
    ...(activeElementId !== undefined ? { activeElementId } : {}),
    pointerTrail,
    ...(actionEvent ? { actionEvent } : {}),
  };

  return {
    overlay,
    ...(snapshot ? { snapshot } : {}),
  };
}

function elementFingerprint(el: DomSetElement): string {
  return `${el.category}|${el.name ?? ""}|${el.placeholder ?? ""}|${Math.round(el.rect.x * 50)},${Math.round(el.rect.y * 50)}`;
}

function formatElementLine(el: DomSetElement): string {
  if (el.sensitive) return `[${el.id}] <${el.tag}> [SENSITIVE REDACTED]`;
  const parts: string[] = [`[${el.id}]`, el.role || el.category || el.tag];
  if (el.name) parts.push(`"${el.name.slice(0, 56)}"`);
  else if (el.placeholder) parts.push(`placeholder="${el.placeholder.slice(0, 44)}"`);
  if (el.selector && el.selector !== el.tag) parts.push(`(${el.selector.slice(0, 60)})`);
  if (el.focused) parts.push("*ACTIVE*");
  return parts.join(" ");
}

/**
 * Formats visible DOM Set elements incrementally across frames so unchanged background controls
 * are not repeated on every frame, keeping token usage compact.
 */
export function formatIncrementalDomSet(
  frameIndex: number,
  snapshot: DomSetSnapshot | undefined,
  seenFingerprints: Map<number, string>,
  activeElementId?: number,
): string {
  if (!snapshot || snapshot.elements.length === 0) return "(no interactive DOM elements captured)";
  const lines: string[] = [];
  const currentIds = new Set<number>();

  if (frameIndex === 0) {
    for (const el of snapshot.elements.slice(0, 45)) {
      currentIds.add(el.id);
      seenFingerprints.set(el.id, elementFingerprint(el));
      lines.push(formatElementLine(el));
    }
    return `URL: ${snapshot.url}${snapshot.title ? ` | ${snapshot.title}` : ""}\n${lines.join("\n")}`;
  }

  let unchangedCount = 0;
  const changed: DomSetElement[] = [];
  for (const el of snapshot.elements) {
    currentIds.add(el.id);
    const fp = elementFingerprint(el);
    const prev = seenFingerprints.get(el.id);
    if (prev !== fp || el.id === activeElementId || el.focused) {
      changed.push(el);
      seenFingerprints.set(el.id, fp);
    } else {
      unchangedCount += 1;
    }
  }
  for (const prevId of [...seenFingerprints.keys()]) {
    if (!currentIds.has(prevId)) seenFingerprints.delete(prevId);
  }

  for (const el of changed.slice(0, 30)) {
    lines.push(formatElementLine(el));
  }
  const header = `URL: ${snapshot.url} (${changed.length} changed/active, ${unchangedCount} unchanged)`;
  return lines.length > 0 ? `${header}\n${lines.join("\n")}` : header;
}

/**
 * Compresses raw high-frequency pointer trace events into concise, high-signal timeline entries
 * preserving hover dwells, clicks, right-clicks, double-clicks, drags, scrolls, and keystrokes.
 */
export function compressPointerTrace(
  trace: readonly PointerTraceEvent[],
  startMs = 0,
  endMs = Number.POSITIVE_INFINITY,
): string {
  const slice = trace.filter((ev) => ev.t >= startMs && ev.t <= endMs);
  if (slice.length === 0) return "(no pointer/keyboard events in this window)";

  const lines: string[] = [];
  let moveBurstStart: PointerTraceEvent | null = null;
  let moveBurstEnd: PointerTraceEvent | null = null;
  let moveBurstCount = 0;

  const flushMoves = () => {
    if (!moveBurstStart || !moveBurstEnd || moveBurstCount === 0) return;
    if (
      moveBurstStart.x !== undefined &&
      moveBurstStart.y !== undefined &&
      moveBurstEnd.x !== undefined &&
      moveBurstEnd.y !== undefined
    ) {
      const dist = Math.hypot(moveBurstEnd.x - moveBurstStart.x, moveBurstEnd.y - moveBurstStart.y);
      if (dist >= 0.04) {
        const toEl = moveBurstEnd.elementId ? ` -> [${moveBurstEnd.elementId}]` : "";
        lines.push(
          `  ${formatSec(moveBurstStart.t)}..${formatSec(moveBurstEnd.t)} move (${Math.round(moveBurstStart.x * 100)}%,${Math.round(moveBurstStart.y * 100)}%)->(${Math.round(moveBurstEnd.x * 100)}%,${Math.round(moveBurstEnd.y * 100)}%)${toEl}`,
        );
      }
    }
    moveBurstStart = null;
    moveBurstEnd = null;
    moveBurstCount = 0;
  };

  for (const ev of slice) {
    if (ev.kind === "move") {
      if (!moveBurstStart) moveBurstStart = ev;
      moveBurstEnd = ev;
      moveBurstCount += 1;
      continue;
    }
    if (ev.kind === "down" || ev.kind === "up") {
      // Raw press/release already summarized by click/dblclick/right_click/drag events.
      continue;
    }
    flushMoves();
    const pos =
      ev.x !== undefined && ev.y !== undefined
        ? ` @(${Math.round(ev.x * 100)}%,${Math.round(ev.y * 100)}%)`
        : "";
    const el = ev.elementId ? ` [${ev.elementId}]` : "";
    const lbl = ev.label ? ` "${ev.label.slice(0, 64)}"` : "";
    if (ev.kind === "hover") {
      lines.push(`  ${formatSec(ev.t)} HOVER${el}${lbl}${pos} dwell=${ev.dwellMs ?? 350}ms`);
    } else if (ev.kind === "wheel") {
      const dir = (ev.deltaY ?? 0) >= 0 ? "down" : "up";
      lines.push(`  ${formatSec(ev.t)} SCROLL ${dir} dy=${Math.round(ev.deltaY ?? 0)}`);
    } else if (ev.kind === "keydown") {
      lines.push(`  ${formatSec(ev.t)} KEY ${ev.key ?? ""}${el}`);
    } else if (ev.kind === "drag_end") {
      const from =
        ev.fromX !== undefined && ev.fromY !== undefined
          ? ` from (${Math.round(ev.fromX * 100)}%,${Math.round(ev.fromY * 100)}%)`
          : "";
      lines.push(`  ${formatSec(ev.t)} DRAG${from} ->${pos}${el}`);
    } else if (ev.kind === "navigate" || ev.kind === "tab_switch") {
      lines.push(`  ${formatSec(ev.t)} ${ev.kind.toUpperCase()} ${ev.url ?? ""}`);
    } else {
      lines.push(`  ${formatSec(ev.t)} ${ev.kind.toUpperCase()}${el}${lbl}${pos}`);
    }
  }
  flushMoves();

  return lines.length > 0 ? lines.slice(0, 120).join("\n") : "(minor pointer adjustments only)";
}

interface CandidateFrame {
  t: number;
  priority: number;
  reason: string;
  caption?: string | undefined;
}

/**
 * Selects 8..24 high-value keyframes from high-frequency recording telemetry using
 * action-anchored micro-bursts (t-200ms / t / t+350ms), temporal deduplication, and priority ranking.
 */
export function selectSmartKeyframes(input: {
  trace: readonly PointerTraceEvent[];
  domSnapshots: readonly DomSetSnapshot[];
  steps: readonly SkillRecordingStep[];
  startedAt: number;
  durationMs: number;
  minFrames?: number | undefined;
  maxFrames?: number | undefined;
}): SmartKeyframePlan {
  const durationMs = Math.max(0, Math.round(input.durationMs));
  const maxFrames = Math.max(4, Math.min(24, input.maxFrames ?? 20));
  const minFrames = Math.min(maxFrames, Math.max(1, input.minFrames ?? 8));

  const candidates: CandidateFrame[] = [];

  // Always anchor start & end of recording
  candidates.push({ t: 0, priority: 4, reason: "start", caption: "START" });
  if (durationMs > 400) {
    candidates.push({ t: durationMs, priority: 4, reason: "end", caption: "END" });
  }

  // Action-anchored micro-bursts from pointer trace
  for (const ev of input.trace) {
    if (ev.kind === "click" || ev.kind === "dblclick" || ev.kind === "right_click") {
      if (ev.t >= 250) {
        candidates.push({ t: ev.t - 200, priority: 2.6, reason: "pre_action" });
      }
      candidates.push({
        t: ev.t,
        priority: 5,
        reason: ev.kind,
        caption: actionCaption(ev),
      });
      if (ev.t + 350 <= durationMs + 200) {
        candidates.push({
          t: Math.min(durationMs, ev.t + 350),
          priority: 4.1,
          reason: "post_action",
          caption: `AFTER ${actionCaption(ev) ?? "ACTION"}`,
        });
      }
    } else if (ev.kind === "hover" && (ev.dwellMs ?? 0) >= 350) {
      candidates.push({
        t: ev.t,
        priority: 4.3,
        reason: "hover",
        caption: actionCaption(ev),
      });
    } else if (ev.kind === "drag_start" || ev.kind === "drag_end") {
      candidates.push({
        t: ev.t,
        priority: 4.8,
        reason: ev.kind,
        caption: actionCaption(ev),
      });
    } else if (ev.kind === "input" || ev.kind === "navigate" || ev.kind === "tab_switch") {
      candidates.push({
        t: ev.t,
        priority: 4.2,
        reason: ev.kind,
        caption: actionCaption(ev),
      });
    } else if (ev.kind === "keydown" && (ev.key === "Enter" || ev.key === "Escape")) {
      candidates.push({
        t: ev.t,
        priority: 4.0,
        reason: "keydown",
        caption: actionCaption(ev),
      });
      if (ev.t + 350 <= durationMs) {
        candidates.push({
          t: ev.t + 350,
          priority: 3.6,
          reason: "post_key",
        });
      }
    }
  }

  // Also anchor semantic steps in case pointer trace was sparse (e.g. keyboard-only or subframe)
  for (const step of input.steps) {
    const t = Math.max(0, Math.min(durationMs, step.at - input.startedAt));
    candidates.push({
      t,
      priority: 4.6,
      reason: `step:${step.action}`,
      caption: step.action.toUpperCase(),
    });
  }

  // Merge timestamps within 160ms keeping highest priority
  candidates.sort((a, b) => a.t - b.t || b.priority - a.priority);
  const merged: CandidateFrame[] = [];
  for (const cand of candidates) {
    const prev = merged.at(-1);
    if (prev && Math.abs(cand.t - prev.t) <= 160) {
      if (cand.priority > prev.priority) {
        merged[merged.length - 1] = cand;
      }
    } else {
      merged.push(cand);
    }
  }

  // If sparse visual demo (e.g., Canvas/reading) has fewer than minFrames, fill evenly across gaps >= 600ms
  const targetMin =
    durationMs >= 1_200 ? Math.min(minFrames, Math.max(2, Math.floor(durationMs / 600) + 1)) : 1;
  if (merged.length < targetMin && durationMs > 0) {
    const stepMs = durationMs / Math.max(1, targetMin - 1);
    for (let i = 0; i < targetMin; i += 1) {
      const t = Math.round(i * stepMs);
      if (!merged.some((item) => Math.abs(item.t - t) <= 220)) {
        merged.push({ t, priority: 1.5, reason: "periodic" });
      }
    }
    merged.sort((a, b) => a.t - b.t);
  }

  // Enforce maxFrames budget by keeping highest-priority anchors, then restoring chronological order
  let chosen = merged;
  if (chosen.length > maxFrames) {
    const ranked = [...chosen]
      .sort((a, b) => b.priority - a.priority || a.t - b.t)
      .slice(0, maxFrames);
    ranked.sort((a, b) => a.t - b.t);
    chosen = ranked;
  }

  const seenFingerprints = new Map<number, string>();
  const frames: PlannedKeyframe[] = [];
  const extractionRequests: FrameExtractionRequestItem[] = [];
  const frameTextBlocks: SmartKeyframePlan["frameTextBlocks"] = [];

  chosen.forEach((item, index) => {
    const frameLabel = `F${String(index + 1).padStart(2, "0")}`;
    const built = buildOverlaySpecForTimestamp({
      timestampMs: item.t,
      frameLabel,
      trace: input.trace,
      domSnapshots: input.domSnapshots,
      captionOverride: item.caption,
    });
    const planned: PlannedKeyframe = {
      frameLabel,
      timestampMs: item.t,
      reason: item.reason,
      priority: item.priority,
      overlay: built.overlay,
      ...(built.snapshot ? { snapshot: built.snapshot } : {}),
    };
    frames.push(planned);
    extractionRequests.push({
      timestampMs: item.t,
      overlay: built.overlay,
    });

    const windowStart = index === 0 ? 0 : chosen[index - 1]!.t + 1;
    const domDeltaText = formatIncrementalDomSet(
      index,
      built.snapshot,
      seenFingerprints,
      built.overlay.activeElementId,
    );
    const traceSegmentText = compressPointerTrace(input.trace, windowStart, item.t + 50);
    const header = `[${frameLabel}] t=${formatSec(item.t)} (${item.reason}${built.overlay.caption ? ` · ${built.overlay.caption}` : ""})`;
    frameTextBlocks.push({
      frameLabel,
      timestampMs: item.t,
      header,
      domDeltaText,
      traceSegmentText,
    });
  });

  return {
    frames,
    extractionRequests,
    compressedTraceText: compressPointerTrace(input.trace),
    frameTextBlocks,
  };
}
