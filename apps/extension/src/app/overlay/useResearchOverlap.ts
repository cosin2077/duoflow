import type { ResearchAnchorRecord } from "@duoflow/contracts";
import { type Dispatch, type SetStateAction, useCallback, useEffect, useMemo } from "react";
import {
  type CollectOverlapDetail,
  DUOFLOW_COLLECT_OVERLAP_EVENT,
  DUOFLOW_OPEN_OVERLAP_EVENT,
  DUOFLOW_V3_CARD_OPENED_EVENT,
  isOverlapClickHandled,
  markOverlapClickHandled,
  mergeOverlapCandidates,
  type OpenOverlapDetail,
  type OverlapCandidate,
} from "../../features/research/overlap-candidates";
import type { TranslationCardState } from "./overlay-helpers";

export interface UseResearchOverlapOptions {
  researchAnchors: ResearchAnchorRecord[];
  setResearchAnchors: Dispatch<SetStateAction<ResearchAnchorRecord[]>>;
  setTranslationCard: Dispatch<SetStateAction<TranslationCardState | undefined>>;
  overlapCandidates: OverlapCandidate[];
  setOverlapCandidates: Dispatch<SetStateAction<OverlapCandidate[]>>;
  dismissOtherReadingCards: (
    keep: "translation" | "annotation" | "none",
    options?: { preserveOverlap?: boolean; dismissV3?: boolean },
  ) => void;
  openSavedReadingAnchor: (
    record: ResearchAnchorRecord,
    x: number,
    y: number,
    options?: { preserveOverlap?: boolean },
  ) => void;
  revealResearchAnchorById: (
    id: string,
    preferredBounds?: { left: number; bottom: number },
  ) => boolean;
  refreshResearchData: () => Promise<void>;
}

export function useResearchOverlap({
  researchAnchors,
  setResearchAnchors,
  setTranslationCard,
  overlapCandidates,
  setOverlapCandidates,
  dismissOtherReadingCards,
  openSavedReadingAnchor,
  revealResearchAnchorById,
  refreshResearchData,
}: UseResearchOverlapOptions) {
  // Unified overlap arbitration between V3 annotations (executor.ts) and Research reading anchors.
  const collectResearchOverlapCandidates = useCallback(
    (target: Element | null, clientX?: number, clientY?: number): OverlapCandidate[] => {
      const byId = new Map<string, OverlapCandidate>();
      const x = Number(clientX);
      const y = Number(clientY);
      const hasPoint = Number.isFinite(x) && Number.isFinite(y);
      const marks = document.querySelectorAll<HTMLElement>("mark[data-duoflow-research]");
      for (const mark of marks) {
        const id = mark.dataset.duoflowResearch;
        if (!id || byId.has(id)) continue;
        let matched = Boolean(target && (mark === target || mark.contains(target)));
        if (!matched) {
          const rects = [...(mark.getClientRects?.() ?? [])];
          const boxes = (rects.length > 0 ? rects : [mark.getBoundingClientRect()]).filter(
            (rect) => rect.width > 0 || rect.height > 0,
          );
          if (hasPoint && boxes.length > 0) {
            matched = boxes.some(
              (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
            );
          } else if (target?.contains(mark)) {
            matched = true;
          }
        }
        if (!matched) continue;
        const record = researchAnchors.find((candidate) => candidate.id === id);
        if (!record || record.kind === "agent") continue;
        byId.set(id, {
          id: record.id,
          source: "research",
          kind: record.kind,
          exact: record.anchor.exact,
          span: record.anchor.exact.length || Number.MAX_SAFE_INTEGER,
          start: record.anchor.start ?? 0,
        });
      }
      return [...byId.values()];
    },
    [researchAnchors],
  );

  const selectOverlapCandidate = useCallback(
    (
      candidate: OverlapCandidate,
      allCandidates: readonly OverlapCandidate[],
      x: number,
      y: number,
    ) => {
      if (candidate.source === "research") {
        const record = researchAnchors.find((item) => item.id === candidate.id);
        if (!record) return;
        setOverlapCandidates(allCandidates.length > 1 ? [...allCandidates] : []);
        openSavedReadingAnchor(record, x, y, { preserveOverlap: true });
        return;
      }
      dismissOtherReadingCards("none", { dismissV3: false });
      const detail: OpenOverlapDetail = {
        active: candidate,
        candidates: allCandidates,
        x,
        y,
      };
      document.dispatchEvent(new CustomEvent(DUOFLOW_OPEN_OVERLAP_EVENT, { detail }));
    },
    [dismissOtherReadingCards, openSavedReadingAnchor, researchAnchors, setOverlapCandidates],
  );

  const liveOverlapCandidates = useMemo(() => {
    if (overlapCandidates.length <= 1) return [];
    const researchIds = new Set<string>(researchAnchors.map((record) => record.id));
    const filtered = overlapCandidates.filter(
      (item) => item.source === "v3" || researchIds.has(item.id),
    );
    return filtered.length > 1 ? filtered : [];
  }, [overlapCandidates, researchAnchors]);

  useEffect(() => {
    const onCollectOverlap = (event: Event) => {
      if (!(event instanceof CustomEvent) || !event.detail) return;
      const detail = event.detail as CollectOverlapDetail;
      const matched = collectResearchOverlapCandidates(
        detail.target,
        detail.clientX,
        detail.clientY,
      );
      for (const candidate of matched) {
        if (
          !detail.researchCandidates.some(
            (existing) => existing.source === candidate.source && existing.id === candidate.id,
          )
        ) {
          detail.researchCandidates.push(candidate);
        }
      }
    };
    const onOpenOverlap = (event: Event) => {
      if (!(event instanceof CustomEvent) || !event.detail) return;
      const detail = event.detail as OpenOverlapDetail;
      if (detail.active.source === "research") {
        const record = researchAnchors.find((item) => item.id === detail.active.id);
        if (!record) return;
        setOverlapCandidates(detail.candidates.length > 1 ? [...detail.candidates] : []);
        openSavedReadingAnchor(record, detail.x, detail.y, { preserveOverlap: true });
        return;
      }
      dismissOtherReadingCards("none", { dismissV3: false });
    };
    const onV3CardOpened = () => {
      dismissOtherReadingCards("none", { dismissV3: false });
    };
    const findResearchMark = (event: Event): HTMLElement | null => {
      if (typeof event.composedPath === "function") {
        for (const node of event.composedPath()) {
          if (node instanceof HTMLElement && node.matches("mark[data-duoflow-research]")) {
            return node;
          }
        }
      }
      const raw = event.target;
      const el = raw instanceof Element ? raw : raw instanceof Node ? raw.parentElement : null;
      return el?.closest<HTMLElement>("mark[data-duoflow-research]") ?? null;
    };
    const onResearchMarkClick = (event: MouseEvent) => {
      if (event.button !== 0) return;
      const currentSelection = document.getSelection();
      if (currentSelection && !currentSelection.isCollapsed && currentSelection.toString().trim()) {
        return;
      }
      const target = findResearchMark(event);
      if (!target) return;
      if (isOverlapClickHandled(event) || !markOverlapClickHandled(event)) return;
      const id = target.dataset.duoflowResearch;
      if (!id) return;
      const clickTarget = event.target instanceof Element ? event.target : target;
      const researchCandidates = collectResearchOverlapCandidates(
        clickTarget,
        event.clientX,
        event.clientY,
      );
      if (!researchCandidates.some((candidate) => candidate.id === id)) {
        const direct = researchAnchors.find((candidate) => candidate.id === id);
        if (direct && direct.kind !== "agent") {
          researchCandidates.push({
            id: direct.id,
            source: "research",
            kind: direct.kind,
            exact: direct.anchor.exact,
            span: direct.anchor.exact.length || Number.MAX_SAFE_INTEGER,
            start: direct.anchor.start ?? 0,
          });
        }
      }
      const detail: CollectOverlapDetail = {
        target: clickTarget,
        clientX: event.clientX,
        clientY: event.clientY,
        v3Candidates: [],
        researchCandidates,
      };
      document.dispatchEvent(new CustomEvent(DUOFLOW_COLLECT_OVERLAP_EVENT, { detail }));
      const merged = mergeOverlapCandidates(detail.v3Candidates, detail.researchCandidates);
      const bounds = target.getBoundingClientRect();
      if (merged.length > 1 && merged[0]) {
        selectOverlapCandidate(merged[0], merged, bounds.left, bounds.bottom + 8);
        event.preventDefault();
        return;
      }
      if (!revealResearchAnchorById(id, { left: bounds.left, bottom: bounds.bottom })) {
        void refreshResearchData();
        return;
      }
      event.preventDefault();
    };
    const onResearchAnchorReveal = (event: Event) => {
      if (!(event instanceof CustomEvent) || !event.detail) return;
      const detail = event.detail as { id?: unknown; revealed?: unknown };
      if (typeof detail.id === "string") detail.revealed = revealResearchAnchorById(detail.id);
    };
    const onReadingAidChange = (event: Event) => {
      if (!(event instanceof CustomEvent) || !event.detail) return;
      const detail = event.detail as
        | { action?: "remove"; ids?: unknown }
        | { action?: "upsert"; record?: unknown };
      if (detail.action === "remove" && Array.isArray(detail.ids)) {
        const removedIds = new Set(
          detail.ids.filter((item): item is string => typeof item === "string"),
        );
        if (removedIds.size === 0) return;
        setResearchAnchors((list) => list.filter((item) => !removedIds.has(item.id)));
        setTranslationCard((current) =>
          current?.researchAnchorId && removedIds.has(current.researchAnchorId)
            ? undefined
            : current,
        );
        return;
      }
      if (detail.action === "upsert") {
        void refreshResearchData();
      }
    };
    document.addEventListener(DUOFLOW_COLLECT_OVERLAP_EVENT, onCollectOverlap);
    document.addEventListener(DUOFLOW_OPEN_OVERLAP_EVENT, onOpenOverlap);
    document.addEventListener(DUOFLOW_V3_CARD_OPENED_EVENT, onV3CardOpened);
    document.addEventListener("click", onResearchMarkClick, true);
    window.addEventListener("__wa_rar", onResearchAnchorReveal);
    window.addEventListener("__wa_ra", onReadingAidChange);
    return () => {
      document.removeEventListener(DUOFLOW_COLLECT_OVERLAP_EVENT, onCollectOverlap);
      document.removeEventListener(DUOFLOW_OPEN_OVERLAP_EVENT, onOpenOverlap);
      document.removeEventListener(DUOFLOW_V3_CARD_OPENED_EVENT, onV3CardOpened);
      document.removeEventListener("click", onResearchMarkClick, true);
      window.removeEventListener("__wa_rar", onResearchAnchorReveal);
      window.removeEventListener("__wa_ra", onReadingAidChange);
    };
  }, [
    collectResearchOverlapCandidates,
    dismissOtherReadingCards,
    openSavedReadingAnchor,
    refreshResearchData,
    researchAnchors,
    revealResearchAnchorById,
    selectOverlapCandidate,
    setOverlapCandidates,
    setResearchAnchors,
    setTranslationCard,
  ]);

  return {
    liveOverlapCandidates,
    selectOverlapCandidate,
  };
}
