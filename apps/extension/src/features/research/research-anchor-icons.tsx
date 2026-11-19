import type { ResearchAnchorRecord } from "@web-assist/contracts";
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

import { HOVER_DISMISS_DELAY_MS } from "./hover-surface";
import { isChineseSelection } from "./selection-language";
import { resolveTextQuote } from "./text-quote";

export const RESEARCH_ANCHOR_LAYER_Z_INDEX = 2147483647;

interface PositionedAnchor {
  record: ResearchAnchorRecord;
  left: number;
  top: number;
  actionLeft: number;
  actionTop: number;
  actionWidth: number;
  anchorX: number;
  anchorY: number;
}

function iconFor(record: ResearchAnchorRecord): ReactNode {
  if (record.kind === "translation") return <Languages aria-hidden="true" size={15} />;
  if (record.kind === "explanation") return <Sparkles aria-hidden="true" size={15} />;
  return <MessageSquareText aria-hidden="true" size={15} />;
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
  onOpen,
  onDelete,
}: {
  records: readonly ResearchAnchorRecord[];
  onOpen(record: ResearchAnchorRecord, position: { x: number; y: number }): void;
  onDelete(record: Extract<ResearchAnchorRecord, { kind: "agent" }>): Promise<boolean>;
}) {
  const [revision, setRevision] = useState(0);
  const [activeId, setActiveId] = useState<string>();
  const [confirmationId, setConfirmationId] = useState<string>();
  const [deletingId, setDeletingId] = useState<string>();
  const [deleteErrorId, setDeleteErrorId] = useState<string>();
  const hoverCloseTimer = useRef<number | undefined>(undefined);
  const confirmButtons = useRef(new Map<string, HTMLButtonElement>());
  const deleteButtons = useRef(new Map<string, HTMLButtonElement>());
  const positions = useMemo<PositionedAnchor[]>(() => {
    void revision;
    const next: PositionedAnchor[] = [];
    let previousBottom = 0;
    for (const record of records) {
      const range = resolveTextQuote(record.anchor, document.body);
      if (!range) continue;
      let rects: DOMRect[] = [];
      try {
        rects = [...(range.getClientRects?.() ?? [])].filter(
          (rect) =>
            rect.width > 0 &&
            rect.height > 0 &&
            rect.bottom > 0 &&
            rect.top < window.innerHeight &&
            rect.right > 0 &&
            rect.left < window.innerWidth,
        );
      } catch {
        rects = [];
      }
      if (rects.length === 0) {
        try {
          const rect = range.getBoundingClientRect?.();
          if (rect && (rect.width > 0 || rect.height > 0)) rects = [rect];
        } catch {
          rects = [];
        }
      }
      const target = rects.at(-1);
      if (!target) continue;
      const top = Math.max(8, target.top, previousBottom ? previousBottom + 6 : 8);
      const actionWidth = Math.min(224, Math.max(0, window.innerWidth - 82));
      const actionLeft = Math.max(
        8,
        Math.min(
          target.left + target.width / 2 - actionWidth / 2,
          window.innerWidth - actionWidth - 8,
        ),
      );
      const actionTop = Math.max(
        8,
        Math.min(target.top >= 42 ? target.top - 36 : target.bottom + 4, window.innerHeight - 38),
      );
      previousBottom = top + 30;
      next.push({
        record,
        left: Math.max(8, window.innerWidth - 38),
        top: Math.min(top, Math.max(8, window.innerHeight - 38)),
        actionLeft,
        actionTop,
        actionWidth,
        anchorX: target.left + target.width / 2,
        anchorY: target.bottom,
      });
    }
    return next;
  }, [records, revision]);

  useEffect(() => {
    const agentIds = new Set<string>(
      records.filter((record) => record.kind === "agent").map((record) => record.id),
    );
    const anchorFromTarget = (target: EventTarget | null) => {
      const element =
        target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
      return element?.closest<HTMLElement>("mark[data-web-assist-research]") ?? null;
    };
    const handleMouseOver = (event: MouseEvent) => {
      const id = anchorFromTarget(event.target)?.dataset.webAssistResearch;
      if (!id || !agentIds.has(id)) return;
      if (hoverCloseTimer.current !== undefined) window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = undefined;
      setActiveId(id);
    };
    const handleMouseOut = (event: MouseEvent) => {
      const id = anchorFromTarget(event.target)?.dataset.webAssistResearch;
      if (!id || !agentIds.has(id)) return;
      const next = event.relatedTarget instanceof Element ? event.relatedTarget : null;
      const nextAnchor = anchorFromTarget(next);
      const nextControl = next?.closest<HTMLElement>("[data-web-assist-anchor-control]");
      if (
        nextAnchor?.dataset.webAssistResearch === id ||
        nextControl?.dataset.webAssistAnchorControl === id
      )
        return;
      if (confirmationId === id || deletingId === id) return;
      if (hoverCloseTimer.current !== undefined) window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = window.setTimeout(() => {
        hoverCloseTimer.current = undefined;
        const focused = document.activeElement?.closest<HTMLElement>(
          "[data-web-assist-anchor-control]",
        );
        if (focused?.dataset.webAssistAnchorControl === id) return;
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
  }, [confirmationId, deletingId, records]);

  useEffect(() => {
    let frame = 0;
    const refresh = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        setRevision((current) => current + 1);
      });
    };
    document.addEventListener("scroll", refresh, true);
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
  }, []);

  useEffect(() => {
    if (!confirmationId) return;
    confirmButtons.current.get(confirmationId)?.focus();
  }, [confirmationId]);

  if (positions.length === 0) return null;
  return createPortal(
    <div
      data-web-assist-anchor-icon-layer="true"
      aria-hidden="false"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: RESEARCH_ANCHOR_LAYER_Z_INDEX,
        pointerEvents: "none",
        overflow: "visible",
      }}
    >
      {positions.map(
        ({ record, left, top, actionLeft, actionTop, actionWidth, anchorX, anchorY }) => {
          const agentRecord = record.kind === "agent" ? record : undefined;
          const isAgent = agentRecord !== undefined;
          const active = isAgent && activeId === record.id;
          const confirming = isAgent && confirmationId === record.id;
          const deleting = isAgent && deletingId === record.id;
          const hasDeleteError = isAgent && deleteErrorId === record.id;
          const activateActions = () => {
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
              if (!control.contains(document.activeElement))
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
              data-web-assist-anchor-control={record.id}
              onMouseEnter={activateActions}
              onMouseLeave={(event) => {
                if (event.currentTarget.contains(document.activeElement)) return;
                if (confirming || deleting) return;
                const control = event.currentTarget;
                if (hoverCloseTimer.current !== undefined)
                  window.clearTimeout(hoverCloseTimer.current);
                hoverCloseTimer.current = window.setTimeout(() => {
                  hoverCloseTimer.current = undefined;
                  if (!control.contains(document.activeElement))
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
                    left: actionLeft,
                    width: actionWidth,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "flex-end",
                    gap: 4,
                    boxSizing: "border-box",
                    padding: 4,
                    border: `1px solid ${anchorPalette.line}`,
                    borderRadius: 8,
                    background: anchorPalette.paper,
                    boxShadow: "0 3px 12px rgba(15,23,42,.16)",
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
                        width: "100%",
                        display: "grid",
                        gridTemplateColumns: "1fr auto auto",
                        alignItems: "center",
                        gap: 4,
                      }}
                    >
                      <span style={{ fontSize: 12 }}>删除这段对话及全部记录？</span>
                      <button
                        ref={(element) => {
                          if (element) confirmButtons.current.set(record.id, element);
                          else confirmButtons.current.delete(record.id);
                        }}
                        type="button"
                        disabled={deleting}
                        onClick={() => void confirmDelete()}
                        style={actionButtonStyle}
                      >
                        {deleting ? "正在删除" : "确认删除"}
                      </button>
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={cancelDelete}
                        style={actionButtonStyle}
                      >
                        取消
                      </button>
                      {hasDeleteError ? (
                        <span role="alert" style={{ gridColumn: "1 / -1", fontSize: 12 }}>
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
                data-web-assist-anchor-icon={record.id}
                aria-label={labelFor(record)}
                data-tip={labelFor(record)}
                onClick={() => onOpen(record, { x: left, y: top })}
                onMouseEnter={activateActions}
                onFocus={activateActions}
                style={{
                  width: 30,
                  height: 30,
                  display: "grid",
                  placeItems: "center",
                  flex: "0 0 30px",
                  padding: 0,
                  border: `1px solid ${anchorPalette.line}`,
                  borderRadius: 8,
                  background: anchorPalette.paper,
                  color: anchorPalette.ink,
                  colorScheme: "light dark",
                  cursor: "pointer",
                  pointerEvents: "auto",
                  boxSizing: "border-box",
                  lineHeight: 1,
                }}
              >
                {iconFor(record)}
              </button>
            </div>
          );
        },
      )}
    </div>,
    document.body,
  );
}

const anchorPalette = {
  paper: "light-dark(#fdfdff, #222534)",
  ink: "light-dark(#363c51, #dce0ef)",
  line: "light-dark(#dfe2eb, #454a61)",
};

const actionButtonStyle = {
  minHeight: 26,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 4,
  padding: "3px 7px",
  border: 0,
  borderRadius: 6,
  background: "transparent",
  color: "inherit",
  fontSize: 12,
  whiteSpace: "nowrap" as const,
  cursor: "pointer",
};
