export type OverlapCandidateKind = "highlight" | "note" | "translation" | "explanation" | "agent";

export interface OverlapCandidate {
  id: string;
  source: "v3" | "research";
  kind: OverlapCandidateKind;
  exact: string;
  span: number;
  start: number;
}

export const WEB_ASSIST_COLLECT_OVERLAP_EVENT = "web-assist:collect-overlap";
export const WEB_ASSIST_OPEN_OVERLAP_EVENT = "web-assist:open-overlap";
export const WEB_ASSIST_DISMISS_V3_CARD_EVENT = "web-assist:dismiss-v3-card";
export const WEB_ASSIST_V3_CARD_OPENED_EVENT = "web-assist:v3-card-opened";

export interface CollectOverlapDetail {
  target: Element | null;
  clientX?: number;
  clientY?: number;
  v3Candidates: OverlapCandidate[];
  researchCandidates: OverlapCandidate[];
}

export interface OpenOverlapDetail {
  active: OverlapCandidate;
  candidates: readonly OverlapCandidate[];
  x: number;
  y: number;
}

/** Shared per-event deduplication so nested V3 + Research marks never open two cards on one click. */
const handledClickEvents = new WeakSet<Event>();

export function markOverlapClickHandled(event: Event): boolean {
  if (handledClickEvents.has(event)) return false;
  handledClickEvents.add(event);
  return true;
}

export function isOverlapClickHandled(event: Event): boolean {
  return handledClickEvents.has(event);
}

const KIND_PRIORITY: Record<OverlapCandidateKind, number> = {
  note: 0,
  agent: 1,
  translation: 2,
  explanation: 3,
  highlight: 4,
};

export function overlapCandidateLabel(candidate: OverlapCandidate): string {
  const kindLabel =
    candidate.kind === "note"
      ? "注释"
      : candidate.kind === "agent"
        ? "问 Agent"
        : candidate.kind === "translation"
          ? "翻译"
          : candidate.kind === "explanation"
            ? "解释"
            : "高亮";
  const chars = Array.from(candidate.exact.trim());
  const preview = chars.length > 26 ? `${chars.slice(0, 25).join("")}…` : chars.join("");
  return preview ? `${kindLabel} · ${preview}` : kindLabel;
}

export function mergeOverlapCandidates(
  v3Candidates: readonly OverlapCandidate[],
  researchCandidates: readonly OverlapCandidate[],
): OverlapCandidate[] {
  const unique = new Map<string, OverlapCandidate>();
  for (const item of [...v3Candidates, ...researchCandidates]) {
    const key = `${item.source}:${item.id}`;
    if (!unique.has(key)) unique.set(key, item);
  }
  return [...unique.values()].sort(
    (left, right) =>
      left.span - right.span ||
      KIND_PRIORITY[left.kind] - KIND_PRIORITY[right.kind] ||
      left.start - right.start ||
      left.id.localeCompare(right.id),
  );
}
