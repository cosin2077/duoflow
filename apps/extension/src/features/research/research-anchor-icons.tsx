import type { ResearchAnchorRecord } from "@duoflow/contracts";
import { Languages, MessageSquareText, Sparkles, Trash2 } from "lucide-react";
import {
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { deepActiveElement, useUiRoot } from "../../platform/ui/ui-root";

import { HOVER_DISMISS_DELAY_MS } from "./hover-surface";
import { stickyTopHeaderClearance } from "./research-card";
import { isChineseSelection } from "./selection-language";
import { resolveTextQuote } from "./text-quote";

// Stay above regular page content while yielding to Web Assist's own cards, popovers, and toasts
// (which sit at 2147483600–2147483647), so anchor icons never cover close buttons or toast actions.
export const RESEARCH_ANCHOR_LAYER_Z_INDEX = 2147482000;

interface PositionedAnchor {
  record: ResearchAnchorRecord;
  left: number;
  top: number;
  actionLeft: number;
  actionTop: number;
  anchorX: number;
  anchorY: number;
}

const anchorIconSvgStyle = {
  display: "block",
  width: 15,
  height: 15,
  margin: 0,
  padding: 0,
  position: "static" as const,
  transform: "none",
  verticalAlign: "middle",
  flex: "none",
};

function iconFor(record: ResearchAnchorRecord): ReactNode {
  if (record.kind === "translation")
    return <Languages aria-hidden="true" size={15} style={anchorIconSvgStyle} />;
  if (record.kind === "explanation")
    return <Sparkles aria-hidden="true" size={15} style={anchorIconSvgStyle} />;
  return <MessageSquareText aria-hidden="true" size={15} style={anchorIconSvgStyle} />;
}

function labelFor(record: ResearchAnchorRecord): string {
  if (record.kind === "agent") return "打开已保存 Inline 对话";
  if (record.kind === "translation" || record.kind === "explanation") {
    const label =
      record.kind === "explanation" || isChineseSelection(record.anchor.exact) ? "解释" : "翻译";
    if (record.model === "pending") return `查看${label}状态`;
    return `打开已保存${label}`;
  }
  return "打开网页标记";
}

export function ResearchAnchorIcons({
  records,
  openAnchorIds,
  hideIcons = false,
  onOpen,
  onDelete,
}: {
  records: readonly ResearchAnchorRecord[];
  openAnchorIds?: ReadonlySet<string> | undefined;
  hideIcons?: boolean | undefined;
  onOpen(record: ResearchAnchorRecord, position: { x: number; y: number }): void;
  onDelete(record: Extract<ResearchAnchorRecord, { kind: "agent" }>): Promise<boolean>;
}) {
  const uiRoot = useUiRoot();
  const [revision, setRevision] = useState(0);
  const [activeId, setActiveId] = useState<string>();
  const [confirmationId, setConfirmationId] = useState<string>();
  const [deletingId, setDeletingId] = useState<string>();
  const [deleteErrorId, setDeleteErrorId] = useState<string>();
  const hoverCloseTimer = useRef<number | undefined>(undefined);
  const confirmButtons = useRef(new Map<string, HTMLButtonElement>());
  const deleteButtons = useRef(new Map<string, HTMLButtonElement>());
  const resolvedRangeCache = useRef(new Map<string, { anchorKey: string; range: Range | null }>());
  const positions = useMemo<PositionedAnchor[]>(() => {
    void revision;
    if (hideIcons || records.length === 0) return [];
    const next: PositionedAnchor[] = [];
    let previousBottom = 0;
    const topClearance = stickyTopHeaderClearance(document);
    const minTop = topClearance + 8;
    const isVisibleInViewport = (rect: {
      left: number;
      right: number;
      top: number;
      bottom: number;
      width: number;
      height: number;
    }) =>
      (rect.width > 0 || rect.height > 0) &&
      rect.bottom > topClearance &&
      rect.top < window.innerHeight &&
      rect.right > 0 &&
      rect.left < window.innerWidth;
    const resolvedTargets: Array<{ record: ResearchAnchorRecord; target: DOMRect }> = [];
    const activeIds = new Set<string>();
    for (const record of records) {
      activeIds.add(record.id);
      const anchorKey = `${record.anchor.exact}\0${record.anchor.prefix ?? ""}\0${record.anchor.suffix ?? ""}`;
      const cached = resolvedRangeCache.current.get(record.id);
      let range: Range | null;
      if (
        cached &&
        cached.anchorKey === anchorKey &&
        cached.range &&
        cached.range.startContainer.isConnected &&
        cached.range.endContainer.isConnected
      ) {
        range = cached.range;
      } else {
        range = resolveTextQuote(record.anchor, document.body) ?? null;
        resolvedRangeCache.current.set(record.id, { anchorKey, range });
      }
      if (!range) continue;
      let rects: DOMRect[] = [];
      try {
        rects = [...(range.getClientRects?.() ?? [])].filter(isVisibleInViewport);
      } catch {
        rects = [];
      }
      if (rects.length === 0) {
        try {
          const rect = range.getBoundingClientRect?.();
          if (rect && isVisibleInViewport(rect)) rects = [rect];
        } catch {
          rects = [];
        }
      }
      const target = rects.at(-1);
      // Do not pin off-screen anchors to the top-right corner of the viewport.
      if (!target) continue;
      resolvedTargets.push({ record, target });
    }
    // Sort by vertical position ascending before spacing icons so a lower anchor earlier in
    // `records` cannot push higher visible anchors below the viewport.
    resolvedTargets.sort((left, right) => left.target.top - right.target.top);
    for (const { record, target } of resolvedTargets) {
      const top = Math.max(minTop, target.top, previousBottom ? previousBottom + 6 : minTop);
      if (top > window.innerHeight - 38) continue;
      const estimatedWidth = Math.min(240, Math.max(0, window.innerWidth - 16));
      const actionLeft = Math.max(
        8,
        Math.min(
          target.left + target.width / 2 - estimatedWidth / 2,
          Math.max(8, window.innerWidth - estimatedWidth - 8),
        ),
      );
      const actionTop = Math.max(
        minTop,
        Math.min(
          target.top >= topClearance + 42 ? target.top - 36 : target.bottom + 4,
          window.innerHeight - 38,
        ),
      );
      previousBottom = top + 30;
      next.push({
        record,
        left: Math.max(8, window.innerWidth - 38),
        top: Math.min(top, Math.max(minTop, window.innerHeight - 38)),
        actionLeft,
        actionTop,
        anchorX: target.left + target.width / 2,
        anchorY: target.bottom,
      });
    }
    return next;
  }, [hideIcons, records, revision]);

  // Dismiss any active hover bar immediately when its card opens, when the user clicks/drags
  // outside the anchor toolbar, or when a new text selection begins elsewhere on the page.
  useEffect(() => {
    if (activeId && openAnchorIds?.has(activeId)) {
      setActiveId(undefined);
      setConfirmationId(undefined);
      setDeleteErrorId(undefined);
    }
  }, [activeId, openAnchorIds]);

  useEffect(() => {
    if (!activeId) return;
    const dismissOutside = (event: PointerEvent) => {
      if (deletingId === activeId) return;
      const path = event.composedPath();
      const inControl = path.some(
        (node) =>
          node instanceof HTMLElement &&
          (node.dataset.duoflowAnchorControl === activeId ||
            node.closest<HTMLElement>("[data-duoflow-anchor-control]")?.dataset
              .duoflowAnchorControl === activeId),
      );
      const inMark = path.some(
        (node) =>
          node instanceof HTMLElement &&
          (node.dataset.duoflowResearch === activeId ||
            node.closest<HTMLElement>("mark[data-duoflow-research]")?.dataset.duoflowResearch ===
              activeId),
      );
      if (inControl || inMark) return;
      if (hoverCloseTimer.current !== undefined) window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = undefined;
      setConfirmationId(undefined);
      setDeleteErrorId(undefined);
      setActiveId(undefined);
    };
    const dismissOnSelection = () => {
      if (confirmationId === activeId || deletingId === activeId) return;
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed) {
        setActiveId(undefined);
      }
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("selectionchange", dismissOnSelection);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("selectionchange", dismissOnSelection);
    };
  }, [activeId, confirmationId, deletingId]);

  useEffect(() => {
    const agentIds = new Set<string>(
      records.filter((record) => record.kind === "agent").map((record) => record.id),
    );
    const anchorFromTarget = (target: EventTarget | null) => {
      const element =
        target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
      return element?.closest<HTMLElement>("mark[data-duoflow-research]") ?? null;
    };
    const handleMouseOver = (event: MouseEvent) => {
      const id = anchorFromTarget(event.target)?.dataset.duoflowResearch;
      if (!id || !agentIds.has(id) || openAnchorIds?.has(id)) return;
      if (hoverCloseTimer.current !== undefined) window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = undefined;
      setActiveId(id);
    };
    const handleMouseOut = (event: MouseEvent) => {
      const id = anchorFromTarget(event.target)?.dataset.duoflowResearch;
      if (!id || !agentIds.has(id)) return;
      const next = event.relatedTarget instanceof Element ? event.relatedTarget : null;
      const nextAnchor = anchorFromTarget(next);
      const nextControl = next?.closest<HTMLElement>("[data-duoflow-anchor-control]");
      if (
        nextAnchor?.dataset.duoflowResearch === id ||
        nextControl?.dataset.duoflowAnchorControl === id
      )
        return;
      if (confirmationId === id || deletingId === id) return;
      if (hoverCloseTimer.current !== undefined) window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = window.setTimeout(() => {
        hoverCloseTimer.current = undefined;
        const focused = deepActiveElement(document)?.closest<HTMLElement>(
          "[data-duoflow-anchor-control]",
        );
        if (focused?.dataset.duoflowAnchorControl === id) return;
        setActiveId((current) => (current === id ? undefined : current));
      }, HOVER_DISMISS_DELAY_MS);
    };
    document.addEventListener("mouseover", handleMouseOver);
    document.addEventListener("mouseout", handleMouseOut);
    return () => {
      document.removeEventListener("mouseover", handleMouseOver);
      document.removeEventListener("mouseout", handleMouseOut);
      if (hoverCloseTimer.current !== undefined) window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = undefined;
    };
  }, [confirmationId, deletingId, openAnchorIds, records]);

  const hasVisibleAnchorRecords = !hideIcons && records.length > 0;
  useEffect(() => {
    if (!hasVisibleAnchorRecords) return;
    let frame = 0;
    const refresh = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        setRevision((current) => current + 1);
      });
    };
    document.addEventListener("scroll", refresh, { capture: true, passive: true });
    window.addEventListener("resize", refresh, { passive: true });
    window.visualViewport?.addEventListener("scroll", refresh);
    window.visualViewport?.addEventListener("resize", refresh);
    return () => {
      document.removeEventListener("scroll", refresh, true);
      window.removeEventListener("resize", refresh);
      window.visualViewport?.removeEventListener("scroll", refresh);
      window.visualViewport?.removeEventListener("resize", refresh);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [hasVisibleAnchorRecords]);

  useEffect(() => {
    if (!confirmationId) return;
    confirmButtons.current.get(confirmationId)?.focus();
  }, [confirmationId]);

  if (positions.length === 0) return null;
  return createPortal(
    <div
      data-duoflow-anchor-icon-layer="true"
      aria-hidden="false"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: RESEARCH_ANCHOR_LAYER_Z_INDEX,
        pointerEvents: "none",
        overflow: "visible",
      }}
    >
      {positions.map(({ record, left, top, actionLeft, actionTop, anchorX, anchorY }) => {
        const agentRecord = record.kind === "agent" ? record : undefined;
        const isAgent = agentRecord !== undefined;
        const isCardOpen = openAnchorIds?.has(record.id) ?? false;
        const active = isAgent && !isCardOpen && activeId === record.id;
        const confirming = isAgent && confirmationId === record.id;
        const deleting = isAgent && deletingId === record.id;
        const hasDeleteError = isAgent && deleteErrorId === record.id;
        const activateActions = () => {
          if (isCardOpen) return;
          if (hoverCloseTimer.current !== undefined) window.clearTimeout(hoverCloseTimer.current);
          hoverCloseTimer.current = undefined;
          if (isAgent) setActiveId(record.id);
        };
        const onBlur = (event: FocusEvent<HTMLDivElement>) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )
            return;
          if (confirming || deleting) return;
          const control = event.currentTarget;
          if (hoverCloseTimer.current !== undefined) window.clearTimeout(hoverCloseTimer.current);
          hoverCloseTimer.current = window.setTimeout(() => {
            hoverCloseTimer.current = undefined;
            if (!control.contains(deepActiveElement(document)))
              setActiveId((current) => (current === record.id ? undefined : current));
          }, HOVER_DISMISS_DELAY_MS);
        };
        const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
          if (event.key === "Escape" && confirming && !deleting) {
            event.preventDefault();
            setConfirmationId(undefined);
            setDeleteErrorId(undefined);
            window.requestAnimationFrame(() => deleteButtons.current.get(record.id)?.focus());
            return;
          }
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          const activeButton =
            event.target instanceof Element
              ? event.target.closest<HTMLButtonElement>("button")
              : null;
          if (!activeButton) return;
          const buttons = [
            ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
          ].filter((button) => !button.disabled);
          const index = buttons.indexOf(activeButton);
          if (index < 0 || buttons.length < 2) return;
          event.preventDefault();
          const direction = event.key === "ArrowRight" ? 1 : -1;
          buttons[(index + direction + buttons.length) % buttons.length]?.focus();
        };
        const cancelDelete = () => {
          setConfirmationId(undefined);
          setDeleteErrorId(undefined);
          setActiveId(record.id);
          window.requestAnimationFrame(() => deleteButtons.current.get(record.id)?.focus());
        };
        const continueConversation = () => {
          if (hoverCloseTimer.current !== undefined) window.clearTimeout(hoverCloseTimer.current);
          hoverCloseTimer.current = undefined;
          setActiveId((current) => (current === record.id ? undefined : current));
          onOpen(record, { x: anchorX, y: anchorY });
        };
        const confirmDelete = async () => {
          if (!agentRecord || deleting) return;
          setDeletingId(record.id);
          setDeleteErrorId(undefined);
          try {
            const deleted = await onDelete(agentRecord);
            if (deleted) {
              setConfirmationId(undefined);
              setActiveId(undefined);
            } else {
              setDeleteErrorId(record.id);
            }
          } catch {
            setDeleteErrorId(record.id);
          } finally {
            setDeletingId(undefined);
          }
        };

        return (
          <div
            key={record.id}
            role="toolbar"
            aria-label={`网页锚点操作：${record.anchor.exact.slice(0, 40)}`}
            aria-orientation="horizontal"
            data-duoflow-anchor-control={record.id}
            onMouseEnter={activateActions}
            onMouseLeave={(event) => {
              if (event.currentTarget.contains(deepActiveElement(document))) return;
              if (confirming || deleting) return;
              const control = event.currentTarget;
              if (hoverCloseTimer.current !== undefined)
                window.clearTimeout(hoverCloseTimer.current);
              hoverCloseTimer.current = window.setTimeout(() => {
                hoverCloseTimer.current = undefined;
                if (!control.contains(deepActiveElement(document)))
                  setActiveId((current) => (current === record.id ? undefined : current));
              }, HOVER_DISMISS_DELAY_MS);
            }}
            onFocusCapture={activateActions}
            onBlurCapture={onBlur}
            onKeyDownCapture={onKeyDown}
            style={{
              position: "fixed",
              left,
              top,
              width: 30,
              height: 30,
              zIndex: RESEARCH_ANCHOR_LAYER_Z_INDEX,
              pointerEvents: active ? "auto" : "none",
            }}
          >
            {active ? (
              <div
                style={{
                  position: "fixed",
                  top: actionTop,
                  left: Math.max(
                    8,
                    Math.min(
                      actionLeft,
                      Math.max(8, window.innerWidth - (confirming ? 340 : 240) - 8),
                    ),
                  ),
                  width: "max-content",
                  maxWidth: "min(340px, calc(100vw - 16px))",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 4,
                  boxSizing: "border-box",
                  padding: "4px 6px",
                  border: `1px solid ${anchorPalette.line}`,
                  borderRadius: 8,
                  background: anchorPalette.paper,
                  boxShadow: "0 4px 14px rgba(15,23,42,.16)",
                  color: anchorPalette.ink,
                  colorScheme: "light dark",
                  pointerEvents: "auto",
                }}
              >
                {confirming ? (
                  <div
                    role="alertdialog"
                    aria-label="删除 Inline 对话"
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <span style={{ fontSize: 12, whiteSpace: "nowrap" }}>
                      删除这段对话及全部记录？
                    </span>
                    <button
                      ref={(element) => {
                        if (element) confirmButtons.current.set(record.id, element);
                        else confirmButtons.current.delete(record.id);
                      }}
                      type="button"
                      disabled={deleting}
                      onClick={() => void confirmDelete()}
                      style={dangerActionButtonStyle}
                    >
                      {deleting ? "正在删除" : "确认删除"}
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={cancelDelete}
                      style={secondaryActionButtonStyle}
                    >
                      取消
                    </button>
                    {hasDeleteError ? (
                      <span
                        role="alert"
                        style={{ flexBasis: "100%", fontSize: 12, color: anchorPalette.danger }}
                      >
                        删除失败；锚点和会话仍保留，请重试。
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      aria-label={`继续对话：${record.anchor.exact.slice(0, 40)}`}
                      onClick={continueConversation}
                      style={actionButtonStyle}
                    >
                      <MessageSquareText aria-hidden="true" size={14} />
                      <span>继续对话</span>
                    </button>
                    <button
                      ref={(element) => {
                        if (element) deleteButtons.current.set(record.id, element);
                        else deleteButtons.current.delete(record.id);
                      }}
                      type="button"
                      aria-label={`删除对话：${record.anchor.exact.slice(0, 40)}`}
                      onClick={() => {
                        setDeleteErrorId(undefined);
                        setConfirmationId(record.id);
                      }}
                      style={actionButtonStyle}
                    >
                      <Trash2 aria-hidden="true" size={14} />
                      <span>删除对话</span>
                    </button>
                  </>
                )}
              </div>
            ) : null}
            <button
              type="button"
              data-duoflow-anchor-icon={record.id}
              aria-label={labelFor(record)}
              data-tip={labelFor(record)}
              onClick={() => onOpen(record, { x: left, y: top })}
              onMouseEnter={activateActions}
              onFocus={activateActions}
              style={{
                all: "unset",
                width: 30,
                height: 30,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                flex: "0 0 30px",
                margin: 0,
                padding: 0,
                border: `1px solid ${anchorPalette.line}`,
                borderRadius: 8,
                background: anchorPalette.paper,
                color: anchorPalette.ink,
                colorScheme: "light dark",
                cursor: "pointer",
                pointerEvents: "auto",
                boxSizing: "border-box",
                lineHeight: 0,
                overflow: "hidden",
              }}
            >
              {iconFor(record)}
            </button>
          </div>
        );
      })}
    </div>,
    uiRoot.getOverlayContainer(),
  );
}

const anchorPalette = {
  paper: "light-dark(#fdfdff, #222534)",
  muted: "light-dark(#f3f4f8, #2b2f42)",
  ink: "light-dark(#363c51, #dce0ef)",
  line: "light-dark(#dfe2eb, #454a61)",
  danger: "light-dark(#b91c1c, #fca5a5)",
  dangerLine: "light-dark(#dc2626, #f87171)",
  dangerBg: "light-dark(#fef2f2, rgba(239, 68, 68, 0.18))",
};

const actionButtonStyle = {
  minHeight: 26,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 4,
  padding: "3px 8px",
  border: 0,
  borderRadius: 6,
  background: "transparent",
  color: "inherit",
  fontSize: 12,
  whiteSpace: "nowrap" as const,
  cursor: "pointer",
};

const secondaryActionButtonStyle = {
  ...actionButtonStyle,
  border: `1px solid ${anchorPalette.line}`,
  background: anchorPalette.muted,
};

const dangerActionButtonStyle = {
  ...actionButtonStyle,
  border: `1px solid ${anchorPalette.dangerLine}`,
  background: anchorPalette.dangerBg,
  color: anchorPalette.danger,
  fontWeight: 500,
};
