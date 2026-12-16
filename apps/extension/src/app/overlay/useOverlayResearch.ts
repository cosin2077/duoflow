import type {
  AnnotationRecord,
  ResearchAnchorRecord,
  ShortcutSettings,
  TextQuoteAnchor,
} from "@duoflow/contracts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { useSpeechPlayback } from "../../features/audio/use-speech-playback";
import type { PageToast } from "../../features/notifications/page-toasts";
import {
  createBrowserAnnotationRenderer,
  ResearchAnchorRenderer,
} from "../../features/research/annotation-renderer";
import type { ResearchPopoverPosition } from "../../features/research/floating-position";
import {
  DUOFLOW_DISMISS_V3_CARD_EVENT,
  type OverlapCandidate,
} from "../../features/research/overlap-candidates";
import { readingAidContextFromRange } from "../../features/research/reading-aid-context";
import { isChineseSelection } from "../../features/research/selection-language";
import { beginSelectionOperationMarker } from "../../features/research/selection-operation-marker";
import { chromeResearchSource, type ResearchSource } from "../../features/research/source";
import {
  findExactPageAnnotationMatches,
  resolveTextQuote,
} from "../../features/research/text-quote";
import type { SidePanelIntent } from "../../platform/side-panel-intent";
import {
  buildReadingAidResult,
  buildTranslationFollowupIntent,
  type SelectionState,
  type TranslationCardState,
  toAnnotationRecord,
} from "./overlay-helpers";

export interface UseOverlayResearchOptions {
  extensionEnabled: boolean;
  research: ResearchSource;
  shortcuts: ShortcutSettings;
  speechPlayback: ReturnType<typeof useSpeechPlayback>;
  pushPageToast: (kind: PageToast["kind"], title: string) => void;
  triggerOpenSidePanel: (intent?: SidePanelIntent, stagedNotice?: string) => Promise<boolean>;
}

export function useOverlayResearch({
  extensionEnabled,
  research,
  shortcuts,
  speechPlayback,
  pushPageToast,
  triggerOpenSidePanel,
}: UseOverlayResearchOptions) {
  const [annotations, setAnnotations] = useState<AnnotationRecord[]>([]);
  const [researchAnchors, setResearchAnchors] = useState<ResearchAnchorRecord[]>([]);
  const [editingAnnotation, setEditingAnnotation] = useState<SelectionState>();
  const [managingAnnotationId, setManagingAnnotationId] = useState<AnnotationRecord["id"]>();
  const [managingAnnotationCandidates, setManagingAnnotationCandidates] = useState<
    AnnotationRecord[]
  >([]);
  const [translationCard, setTranslationCard] = useState<TranslationCardState>();
  const [overlapCandidates, setOverlapCandidates] = useState<OverlapCandidate[]>([]);
  const translationCardRef = useRef<TranslationCardState | undefined>(undefined);
  translationCardRef.current = translationCard;
  const inflightTranslationsRef = useRef(new Map<string, AbortController>());
  const activeTranslationRequestIdRef = useRef<string | undefined>(undefined);

  useEffect(
    () => () => {
      for (const controller of inflightTranslationsRef.current.values()) {
        controller.abort();
      }
      inflightTranslationsRef.current.clear();
      activeTranslationRequestIdRef.current = undefined;
    },
    [],
  );

  const dismissV3AnnotationCard = useCallback(() => {
    document.dispatchEvent(new CustomEvent(DUOFLOW_DISMISS_V3_CARD_EVENT));
  }, []);

  const notifyBackgroundContinuation = useCallback(
    (card: TranslationCardState | undefined) => {
      if (!card?.loading || !card.requestId) return;
      if (!inflightTranslationsRef.current.has(card.requestId)) return;
      if (!card.anchor && !card.researchAnchorId) return;
      const shortText =
        card.selectedText.length > 16 ? `${card.selectedText.slice(0, 16)}…` : card.selectedText;
      const actionLabel = card.kind === "explanation" ? "解释" : "翻译";
      pushPageToast("info", `正在后台${actionLabel}「${shortText}」，完成后自动标记`);
    },
    [pushPageToast],
  );

  const closeTranslationCard = useCallback(() => {
    const current = translationCardRef.current;
    activeTranslationRequestIdRef.current = undefined;
    setTranslationCard(undefined);
    setOverlapCandidates([]);
    notifyBackgroundContinuation(current);
  }, [notifyBackgroundContinuation]);

  const dismissOtherReadingCards = useCallback(
    (
      keep: "translation" | "annotation" | "none",
      options?: { preserveOverlap?: boolean; dismissV3?: boolean },
    ) => {
      if (options?.dismissV3 !== false) dismissV3AnnotationCard();
      if (keep !== "translation") {
        activeTranslationRequestIdRef.current = undefined;
        setTranslationCard(undefined);
      }
      if (keep !== "annotation") {
        setEditingAnnotation(undefined);
        setManagingAnnotationId(undefined);
        setManagingAnnotationCandidates([]);
      }
      if (!options?.preserveOverlap) setOverlapCandidates([]);
    },
    [dismissV3AnnotationCard],
  );

  // A reading card can be replaced without unmounting, including by a card with the same text.
  const translationIdentity =
    translationCard?.anchor ?? translationCard?.range ?? translationCard?.selectedText;
  const previousTranslationIdentity = useRef(translationIdentity);
  useLayoutEffect(() => {
    if (previousTranslationIdentity.current !== translationIdentity) {
      previousTranslationIdentity.current = translationIdentity;
      if (speechPlayback.state?.id === "translation-card") speechPlayback.stop();
    }
  }, [speechPlayback, translationIdentity]);

  // Load persisted annotations & reading-aid anchors for the current URL.
  const refreshResearchData = useCallback(async () => {
    if (
      !extensionEnabled ||
      typeof location === "undefined" ||
      !/^https?:\/\//iu.test(location.href)
    )
      return;
    try {
      const [loadedAnnotations, loadedAnchors] = await Promise.all([
        research.listAnnotations(location.href),
        research.listResearchAnchors(location.href),
      ]);
      setAnnotations(loadedAnnotations);
      setResearchAnchors(loadedAnchors);
      setTranslationCard((current) => {
        if (!current?.researchAnchorId || current.loading) return current;
        const latest = loadedAnchors.find((item) => item.id === current.researchAnchorId);
        if (!latest) return undefined;
        if (latest.kind !== "translation" && latest.kind !== "explanation") return current;
        const nextReadingAid = buildReadingAidResult({
          kind: latest.kind,
          translation: latest.translation,
          explanation: latest.explanation,
          sources: latest.sources,
        });
        const nextResult = latest.content ?? latest.translation ?? latest.explanation;
        return {
          ...current,
          kind: latest.kind,
          ...(nextResult !== undefined ? { result: nextResult } : {}),
          ...(nextReadingAid ? { readingAid: nextReadingAid } : {}),
        };
      });
    } catch {
      // Ignore research load failures on restricted or offline contexts.
    }
  }, [extensionEnabled, research]);

  useEffect(() => {
    void refreshResearchData();
    const onRefresh = () => void refreshResearchData();
    window.addEventListener("pageshow", onRefresh);
    window.addEventListener("popstate", onRefresh);
    window.addEventListener("hashchange", onRefresh);
    return () => {
      window.removeEventListener("pageshow", onRefresh);
      window.removeEventListener("popstate", onRefresh);
      window.removeEventListener("hashchange", onRefresh);
    };
  }, [refreshResearchData]);

  // Paint persisted highlights (non-Chrome test harnesses only; Chrome renders V3 annotations in executor)
  // and reading-aid anchors on the page.
  const annotationRenderer = useMemo(
    () => createBrowserAnnotationRenderer(shortcuts.highlightEngine),
    [shortcuts.highlightEngine],
  );
  const researchAnchorRenderer = useMemo(() => new ResearchAnchorRenderer(), []);

  useEffect(() => {
    // Chrome renders canonical V3 page annotations through executor.ts's PageAnnotationRenderer.
    // Rendering legacy MarkAnnotationRenderer alongside it would double-wrap host DOM nodes.
    if (!extensionEnabled || !document.body || research === chromeResearchSource) {
      annotationRenderer.clear();
      return;
    }
    annotationRenderer.render(annotations, document.body);
    return () => annotationRenderer.clear();
  }, [annotationRenderer, annotations, extensionEnabled, research]);

  useEffect(() => {
    if (!extensionEnabled || !document.body) {
      researchAnchorRenderer.clear();
      return;
    }
    researchAnchorRenderer.render(
      researchAnchors.filter((item) => item.kind !== "agent"),
      document.body,
    );
    return () => researchAnchorRenderer.clear();
  }, [extensionEnabled, researchAnchorRenderer, researchAnchors]);

  const handleSelectedHighlight = useCallback(
    async (current: SelectionState, afterMark?: () => void) => {
      const marker = beginSelectionOperationMarker(current.range, "highlight");
      afterMark?.();
      try {
        const pageRecords =
          typeof research.listPageAnnotations === "function"
            ? await research.listPageAnnotations(location.href).catch(() => [])
            : [];
        const matches = document.body
          ? findExactPageAnnotationMatches(pageRecords, current.range, document.body)
          : [];
        if (matches.length === 0) {
          const segments = current.segments?.length ? current.segments : [current.anchor];
          if (segments.length > 1 && typeof research.createAnnotationBatch === "function") {
            const created = await research.createAnnotationBatch({
              pageUrl: location.href,
              items: segments.map((anchor) => ({ anchor, color: shortcuts.highlightColor })),
            });
            setAnnotations((list) => [...list, ...created]);
          } else {
            const created = await research.createAnnotation({
              pageUrl: location.href,
              anchor: current.anchor,
              color: shortcuts.highlightColor,
            });
            setAnnotations((list) => [...list, created]);
          }
          return;
        }
        if (matches.length === 1) {
          const record = matches[0];
          if (!record) return;
          if (record.presentation.color === shortcuts.highlightColor) {
            return;
          }
          const updated = await research.updatePageAnnotation(record, {
            presentation: {
              ...record.presentation,
              color: shortcuts.highlightColor,
            },
          });
          const mapped = toAnnotationRecord(updated);
          if (mapped) {
            setAnnotations((list) =>
              list.some((item) => item.id === mapped.id)
                ? list.map((item) => (item.id === mapped.id ? mapped : item))
                : [...list, mapped],
            );
          }
          return;
        }
        const candidates = matches
          .map(toAnnotationRecord)
          .filter((item): item is AnnotationRecord => item !== undefined);
        if (candidates.length > 0) {
          setManagingAnnotationCandidates(candidates);
          setManagingAnnotationId(candidates[0]?.id);
        }
      } catch (cause) {
        pushPageToast("error", cause instanceof Error ? cause.message : "高亮保存失败");
      } finally {
        marker?.clear();
      }
    },
    [pushPageToast, research, shortcuts.highlightColor],
  );

  // Streaming translation / explanation card (continues in background when dismissed; only explicit stop aborts).
  const runTranslation = useCallback(
    (input: {
      text: string;
      position: ResearchPopoverPosition;
      anchor?: TextQuoteAnchor;
      range?: Range;
      kind?: "translation" | "explanation";
      researchAnchorId?: ResearchAnchorRecord["id"];
      replaceRequestId?: string;
    }) => {
      dismissOtherReadingCards("translation");
      if (input.replaceRequestId) {
        inflightTranslationsRef.current.get(input.replaceRequestId)?.abort();
        inflightTranslationsRef.current.delete(input.replaceRequestId);
      }
      const requestId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const controller = new AbortController();
      inflightTranslationsRef.current.set(requestId, controller);
      activeTranslationRequestIdRef.current = requestId;
      const resolvedKind =
        input.kind ?? (isChineseSelection(input.text) ? "explanation" : "translation");
      const actionLabel = resolvedKind === "explanation" ? "解释" : "翻译";
      const shortText = input.text.length > 16 ? `${input.text.slice(0, 16)}…` : input.text;
      const pageUrlAtStart = location.href;
      setTranslationCard({
        requestId,
        kind: resolvedKind,
        selectedText: input.text,
        ...(input.anchor ? { anchor: input.anchor } : {}),
        ...(input.range ? { range: input.range } : {}),
        ...(input.researchAnchorId ? { researchAnchorId: input.researchAnchorId } : {}),
        position: { ...input.position, placement: "bottom", alignment: "left" },
        loading: true,
      });
      const context = input.range ? readingAidContextFromRange(input.range) : undefined;
      const request =
        resolvedKind === "explanation"
          ? {
              kind: "explain" as const,
              text: input.text,
              pageUrl: pageUrlAtStart,
              ...(context ? { context } : {}),
            }
          : {
              kind: "translate" as const,
              text: input.text,
              targetLanguage: "zh-CN",
              pageUrl: pageUrlAtStart,
              ...(context ? { context } : {}),
            };
      const operation = research.completeStreaming
        ? research.completeStreaming(
            request,
            (partial) => {
              setTranslationCard((current) =>
                current && !controller.signal.aborted && current.requestId === requestId
                  ? { ...current, result: partial }
                  : current,
              );
            },
            controller.signal,
          )
        : research.complete(request);
      void operation
        .then((finished) => {
          inflightTranslationsRef.current.delete(requestId);
          if (controller.signal.aborted) return;
          const readingAid = buildReadingAidResult({
            kind: finished.kind ?? resolvedKind,
            translation: finished.translation,
            explanation: finished.explanation,
            sources: finished.sources,
          });
          const cardStillViewingThis = activeTranslationRequestIdRef.current === requestId;
          setTranslationCard((current) =>
            current && !controller.signal.aborted && current.requestId === requestId
              ? {
                  ...current,
                  loading: false,
                  result: finished.text,
                  ...(readingAid ? { readingAid } : {}),
                }
              : current,
          );
          if (input.researchAnchorId) {
            void Promise.resolve(
              research.updateResearchTranslation(
                input.researchAnchorId,
                {
                  content: finished.text,
                  model: finished.model,
                  readingAid: readingAid ?? null,
                },
                pageUrlAtStart,
              ),
            )
              .then(() => refreshResearchData())
              .then(() => {
                if (!cardStillViewingThis) {
                  pushPageToast("info", `已完成「${shortText}」的${actionLabel}，点击下划线查看`);
                }
              })
              .catch(() => undefined);
          } else if (input.anchor) {
            const readingFields = {
              ...(finished.translation ? { translation: finished.translation } : {}),
              ...(finished.explanation ? { explanation: finished.explanation } : {}),
              ...(finished.sources ? { sources: finished.sources } : {}),
            };
            const payload =
              resolvedKind === "translation"
                ? {
                    kind: "translation" as const,
                    pageUrl: pageUrlAtStart,
                    anchor: input.anchor,
                    content: finished.text,
                    model: finished.model,
                    targetLanguage: "zh-CN",
                    ...readingFields,
                  }
                : {
                    kind: "explanation" as const,
                    pageUrl: pageUrlAtStart,
                    anchor: input.anchor,
                    content: finished.text,
                    model: finished.model,
                    ...readingFields,
                  };
            void Promise.resolve(research.createResearchAnchor(payload))
              .then((persisted) => {
                const refreshedRange =
                  input.anchor && document.body
                    ? resolveTextQuote(input.anchor, document.body)
                    : undefined;
                if (persisted?.id) {
                  setTranslationCard((current) =>
                    current && !controller.signal.aborted && current.requestId === requestId
                      ? {
                          ...current,
                          researchAnchorId: persisted.id,
                          ...(refreshedRange ? { range: refreshedRange } : {}),
                        }
                      : current,
                  );
                }
                return refreshResearchData();
              })
              .then(() => {
                if (!cardStillViewingThis) {
                  pushPageToast("info", `已完成「${shortText}」的${actionLabel}，点击下划线查看`);
                }
              })
              .catch(() => undefined);
          }
        })
        .catch((cause: unknown) => {
          inflightTranslationsRef.current.delete(requestId);
          if (controller.signal.aborted) return;
          const errorMessage = cause instanceof Error ? cause.message : "请求失败，请重试";
          if (activeTranslationRequestIdRef.current !== requestId) {
            pushPageToast("error", `「${shortText}」${actionLabel}失败：${errorMessage}`);
            return;
          }
          setTranslationCard((current) =>
            current && !controller.signal.aborted && current.requestId === requestId
              ? {
                  ...current,
                  loading: false,
                  error: errorMessage,
                }
              : current,
          );
        });
    },
    [dismissOtherReadingCards, pushPageToast, refreshResearchData, research],
  );

  // Open a saved translation/explanation anchor card (with optional overlap preservation).
  const openSavedReadingAnchor = useCallback(
    (
      record: ResearchAnchorRecord,
      x: number,
      y: number,
      options?: { preserveOverlap?: boolean },
    ) => {
      if (record.kind !== "translation" && record.kind !== "explanation") return;
      activeTranslationRequestIdRef.current = undefined;
      dismissOtherReadingCards("translation", {
        preserveOverlap: Boolean(options?.preserveOverlap),
      });
      const readingAid = buildReadingAidResult({
        kind: record.kind,
        translation: record.translation,
        explanation: record.explanation,
        sources: record.sources,
      });
      const textResult = record.content ?? record.translation ?? record.explanation;
      const range = document.body ? resolveTextQuote(record.anchor, document.body) : undefined;
      setTranslationCard({
        kind: record.kind,
        selectedText: record.anchor.exact,
        anchor: record.anchor,
        researchAnchorId: record.id,
        ...(range ? { range } : {}),
        ...(textResult !== undefined ? { result: textResult } : {}),
        ...(readingAid ? { readingAid } : {}),
        loading: false,
        position: { x, y, placement: "bottom", alignment: "left" },
      });
    },
    [dismissOtherReadingCards],
  );

  const revealResearchAnchorById = useCallback(
    (id: string, preferredBounds?: { left: number; bottom: number }): boolean => {
      const record = researchAnchors.find((item) => item.id === id);
      if (!record || (record.kind !== "translation" && record.kind !== "explanation")) return false;
      const range = document.body ? resolveTextQuote(record.anchor, document.body) : undefined;
      const fallbackBounds =
        range && typeof range.getBoundingClientRect === "function"
          ? range.getBoundingClientRect()
          : { left: window.innerWidth / 2 - 120, bottom: 120 };
      const bounds =
        preferredBounds &&
        Number.isFinite(preferredBounds.left) &&
        Number.isFinite(preferredBounds.bottom)
          ? preferredBounds
          : fallbackBounds;
      openSavedReadingAnchor(record, bounds.left, bounds.bottom + 8);
      return true;
    },
    [openSavedReadingAnchor, researchAnchors],
  );

  const openResearchAnchorIds = useMemo(() => {
    const ids = new Set<string>();
    if (translationCard?.researchAnchorId) ids.add(translationCard.researchAnchorId);
    return ids;
  }, [translationCard?.researchAnchorId]);

  const handleSaveAnnotation = useCallback(
    async (target: SelectionState, input: { color: AnnotationRecord["color"]; note?: string }) => {
      try {
        const segments = target.segments?.length ? target.segments : [target.anchor];
        if (segments.length > 1 && typeof research.createAnnotationBatch === "function") {
          const created = await research.createAnnotationBatch({
            pageUrl: location.href,
            items: segments.map((anchor) => ({
              anchor,
              color: input.color,
              ...(input.note ? { note: input.note } : {}),
            })),
          });
          setAnnotations((list) => [...list, ...created]);
        } else {
          const created = await research.createAnnotation({
            pageUrl: location.href,
            anchor: target.anchor,
            color: input.color,
            ...(input.note ? { note: input.note } : {}),
          });
          setAnnotations((list) => [...list, created]);
        }
        setEditingAnnotation(undefined);
      } catch {
        pushPageToast("error", "批注保存失败，请重新选择文本后重试");
      }
    },
    [pushPageToast, research],
  );

  const handleCancelTranslation = useCallback(() => {
    const requestId =
      activeTranslationRequestIdRef.current ?? translationCardRef.current?.requestId;
    if (requestId) {
      inflightTranslationsRef.current.get(requestId)?.abort();
      inflightTranslationsRef.current.delete(requestId);
    }
    setTranslationCard((current) => (current ? { ...current, loading: false } : undefined));
  }, []);

  const handleDeleteTranslationAnchor = useCallback(
    (anchorId: ResearchAnchorRecord["id"]) => {
      void Promise.resolve(research.deleteResearchAnchor(anchorId, location.href))
        .then(() => {
          setResearchAnchors((list) => list.filter((item) => item.id !== anchorId));
          setTranslationCard((current) =>
            current?.researchAnchorId === anchorId ? undefined : current,
          );
        })
        .catch(() => pushPageToast("error", "无法删除这条摘录"));
    },
    [pushPageToast, research],
  );

  const handlePromoteTranslation = useCallback(
    (current: TranslationCardState, resultText: string) => {
      closeTranslationCard();
      const { intent, stagedNotice } = buildTranslationFollowupIntent({
        selectedText: current.selectedText,
        resultText,
        mode: current.kind,
      });
      void triggerOpenSidePanel(intent, stagedNotice);
    },
    [closeTranslationCard, triggerOpenSidePanel],
  );

  const handleUpdateAnnotation = useCallback(
    (id: AnnotationRecord["id"], input: { color?: AnnotationRecord["color"]; note?: string }) => {
      void research
        .updateAnnotation(id, input, location.href)
        .then((updated) => {
          setAnnotations((list) => list.map((item) => (item.id === id ? updated : item)));
          setManagingAnnotationCandidates((list) =>
            list.map((item) => (item.id === id ? updated : item)),
          );
        })
        .catch(() => pushPageToast("error", "无法更新这条批注"));
    },
    [pushPageToast, research],
  );

  const handleDeleteAnnotation = useCallback(
    (id: AnnotationRecord["id"]) => {
      void research
        .deleteAnnotation(id, location.href)
        .then(() => {
          setAnnotations((list) => list.filter((item) => item.id !== id));
          setManagingAnnotationCandidates((list) => list.filter((item) => item.id !== id));
          setManagingAnnotationId(undefined);
        })
        .catch(() => pushPageToast("error", "无法删除这条批注"));
    },
    [pushPageToast, research],
  );

  const handleCloseAnnotationManager = useCallback(() => {
    setManagingAnnotationId(undefined);
    setManagingAnnotationCandidates([]);
  }, []);

  return {
    annotations,
    researchAnchors,
    setResearchAnchors,
    editingAnnotation,
    setEditingAnnotation,
    managingAnnotationId,
    managingAnnotationCandidates,
    translationCard,
    setTranslationCard,
    overlapCandidates,
    setOverlapCandidates,
    openResearchAnchorIds,
    closeTranslationCard,
    dismissOtherReadingCards,
    refreshResearchData,
    handleSelectedHighlight,
    runTranslation,
    openSavedReadingAnchor,
    revealResearchAnchorById,
    handleSaveAnnotation,
    handleCancelTranslation,
    handleDeleteTranslationAnchor,
    handlePromoteTranslation,
    handleUpdateAnnotation,
    handleDeleteAnnotation,
    handleCloseAnnotationManager,
  };
}
