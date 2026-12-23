import type { QueuedInstruction, QueuedInstructionId } from "@duoflow/contracts";
import { GripVertical, Pencil, X, Zap } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../../platform/i18n/I18nContext";

interface GripTooltipState {
  text: string;
  left: number;
  top: number;
  placement: "top" | "bottom";
}

interface PointerDragState {
  id: QueuedInstructionId;
  pointerId: number;
  startY: number;
  offsetY: number;
  left: number;
  width: number;
  height: number;
  ghostTop: number;
  active: boolean;
}

export function MessageQueue({
  conversationId,
  items,
  stopped,
  runningNext,
  onRunNext,
  onSteer,
  onUpdate,
  onRemove,
  onReorder,
}: {
  conversationId?: string | undefined;
  items: QueuedInstruction[];
  stopped?: boolean;
  runningNext?: boolean;
  onRunNext?: (() => void) | undefined;
  onSteer?: ((id: QueuedInstructionId) => void) | undefined;
  onUpdate?:
    | ((id: QueuedInstructionId, content: string, researchMode?: boolean) => void)
    | undefined;
  onRemove?: ((id: QueuedInstructionId) => void) | undefined;
  onReorder?: ((ids: QueuedInstructionId[]) => void) | undefined;
}) {
  const { t } = useI18n();
  const queue = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const rows = useRef(new Map<QueuedInstructionId, HTMLLIElement>());
  const prevRowTops = useRef(new Map<QueuedInstructionId, number>());
  const pendingFocus = useRef<
    | {
        id: QueuedInstructionId | undefined;
        before?: QueuedInstruction[];
        fallback: HTMLTextAreaElement | null;
      }
    | undefined
  >(undefined);

  const [previewOrder, setPreviewOrder] = useState<QueuedInstructionId[] | null>(null);
  const previewOrderRef = useRef<QueuedInstructionId[] | null>(null);
  const [pointerDrag, setPointerDrag] = useState<PointerDragState | null>(null);
  const pointerDragRef = useRef<PointerDragState | null>(null);
  const [gripTip, setGripTip] = useState<GripTooltipState | null>(null);

  const displayItems = useMemo(() => {
    if (!previewOrder) return items;
    const byId = new Map(items.map((item) => [item.id, item]));
    const ordered: QueuedInstruction[] = [];
    for (const id of previewOrder) {
      const found = byId.get(id);
      if (found) {
        ordered.push(found);
        byId.delete(id);
      }
    }
    for (const remaining of byId.values()) ordered.push(remaining);
    return ordered;
  }, [items, previewOrder]);

  const captureRowPositions = useCallback(() => {
    const map = new Map<QueuedInstructionId, number>();
    for (const [id, el] of rows.current.entries()) {
      map.set(id, el.getBoundingClientRect().top);
    }
    prevRowTops.current = map;
  }, []);

  // FLIP animation whenever the rendered row order changes (pointer drag OR Alt+Arrow reorder).
  const orderSignature = displayItems.map((item) => item.id).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: Run FLIP layout measurement whenever rendered order changes.
  useLayoutEffect(() => {
    const prev = prevRowTops.current;
    if (prev.size === 0) return;
    prevRowTops.current = new Map();
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const activeDragId = pointerDragRef.current?.active ? pointerDragRef.current.id : undefined;
    const animated: HTMLLIElement[] = [];
    for (const [id, el] of rows.current.entries()) {
      if (id === activeDragId) continue;
      const oldTop = prev.get(id);
      if (oldTop === undefined) continue;
      const newTop = el.getBoundingClientRect().top;
      const dy = oldTop - newTop;
      if (Math.abs(dy) < 1) continue;
      el.style.transition = "none";
      el.style.transform = `translate3d(0, ${Math.round(dy)}px, 0)`;
      animated.push(el);
    }
    if (animated.length === 0) return;
    void listRef.current?.offsetHeight;
    const frame = requestAnimationFrame(() => {
      for (const el of animated) {
        el.style.transition = "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)";
        el.style.transform = "translate3d(0, 0, 0)";
      }
    });
    const cleanupTimer = setTimeout(() => {
      for (const el of animated) {
        el.style.transition = "";
        el.style.transform = "";
      }
    }, 260);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(cleanupTimer);
    };
  }, [orderSignature]);

  const focusRow = useCallback(
    (id: QueuedInstructionId | undefined, before?: QueuedInstruction[]) => {
      const fallback =
        queue.current
          ?.closest(".wa-chat-composer-slot")
          ?.querySelector<HTMLTextAreaElement>(".wa-composer textarea") ?? null;
      pendingFocus.current = { id, ...(before ? { before } : {}), fallback };
      (id ? rows.current.get(id) : fallback)?.focus();
    },
    [],
  );
  useLayoutEffect(() => {
    const request = pendingFocus.current;
    // Initial focus is synchronous; restore again only once async item changes arrive.
    if (!request || request.before === items) return;
    const row = request.id ? rows.current.get(request.id) : undefined;
    (row ?? request.fallback)?.focus();
    pendingFocus.current = undefined;
  });
  const previousItems = useRef(items);
  const previousConversationId = useRef(conversationId);
  const [departing, setDeparting] = useState<QueuedInstruction[]>([]);
  const departureTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [editingId, setEditingId] = useState<QueuedInstructionId>();
  const [draft, setDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const dragging = useRef<QueuedInstructionId | undefined>(undefined);
  const textarea = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const conversationChanged =
      conversationId !== undefined &&
      previousConversationId.current !== undefined &&
      previousConversationId.current !== conversationId;
    previousConversationId.current = conversationId;
    if (conversationChanged) {
      previousItems.current = items;
      for (const timer of departureTimers.current) clearTimeout(timer);
      departureTimers.current.clear();
      setDeparting([]);
      setEditingId(undefined);
      setConfirmDelete(false);
      setGripTip(null);
      pointerDragRef.current = null;
      previewOrderRef.current = null;
      setPointerDrag(null);
      setPreviewOrder(null);
      return;
    }
    const removed = previousItems.current.filter(({ id }) => !items.some((item) => item.id === id));
    previousItems.current = items;
    if (editingId && !items.some((item) => item.id === editingId)) {
      setEditingId(undefined);
      setConfirmDelete(false);
    }
    if (removed.length > 0) setGripTip(null);
    if (!removed.length || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    setDeparting((current) => [
      ...current.filter(({ id }) => !removed.some((item) => item.id === id)),
      ...removed,
    ]);
    const timer = setTimeout(() => {
      setDeparting((current) =>
        current.filter(({ id }) => !removed.some((item) => item.id === id)),
      );
      departureTimers.current.delete(timer);
    }, 180);
    departureTimers.current.add(timer);
  }, [conversationId, editingId, items]);
  useEffect(
    () => () => {
      for (const timer of departureTimers.current) clearTimeout(timer);
    },
    [],
  );

  useLayoutEffect(() => {
    if (editingId) textarea.current?.focus();
  }, [editingId]);

  const isPointerTracking = Boolean(pointerDrag);
  // Global pointer tracking for smooth full-row floating ghost drag & live FLIP reorder.
  useEffect(() => {
    if (!isPointerTracking) return;

    const handlePointerMove = (event: PointerEvent) => {
      const current = pointerDragRef.current;
      if (!current) return;
      if (
        typeof event.pointerId === "number" &&
        typeof current.pointerId === "number" &&
        event.pointerId !== current.pointerId
      ) {
        return;
      }
      const movedEnough = current.active || Math.abs(event.clientY - current.startY) >= 3;
      if (!movedEnough) return;

      const listEl = listRef.current;
      let nextGhostTop = event.clientY - current.offsetY;
      if (listEl) {
        const listRect = listEl.getBoundingClientRect();
        if (listRect.height > 0) {
          // Auto-scroll when dragging near the top/bottom edge of a scrollable queue list.
          if (event.clientY < listRect.top + 18 && listEl.scrollTop > 0) {
            listEl.scrollTop = Math.max(0, listEl.scrollTop - 8);
          } else if (
            event.clientY > listRect.bottom - 18 &&
            listEl.scrollTop < listEl.scrollHeight - listEl.clientHeight
          ) {
            listEl.scrollTop = Math.min(listEl.scrollHeight, listEl.scrollTop + 8);
          }
          nextGhostTop = Math.min(
            Math.max(nextGhostTop, listRect.top - 10),
            listRect.bottom - current.height + 10,
          );
        }
      }

      const nextState: PointerDragState = {
        ...current,
        active: true,
        ghostTop: nextGhostTop,
      };
      pointerDragRef.current = nextState;
      setPointerDrag(nextState);
      setGripTip(null);

      // Determine target index by comparing the ghost center against sibling row midpoints.
      const order = previewOrderRef.current ?? items.map((it) => it.id);
      const fromIndex = order.indexOf(current.id);
      if (fromIndex < 0) return;

      const ghostCenterY = nextGhostTop + current.height / 2;
      let targetIndex = fromIndex;
      for (let i = 0; i < order.length; i += 1) {
        const rowId = order[i];
        if (!rowId || rowId === current.id) continue;
        const rowEl = rows.current.get(rowId);
        if (!rowEl) continue;
        const rect = rowEl.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (fromIndex < i && ghostCenterY > midY) {
          targetIndex = i;
        } else if (fromIndex > i && ghostCenterY < midY) {
          targetIndex = i;
          break;
        }
      }

      if (targetIndex !== fromIndex) {
        captureRowPositions();
        const nextOrder = [...order];
        const [moved] = nextOrder.splice(fromIndex, 1);
        if (moved) {
          nextOrder.splice(targetIndex, 0, moved);
          previewOrderRef.current = nextOrder;
          setPreviewOrder(nextOrder);
        }
      }
    };

    const finishPointerDrag = (event: PointerEvent) => {
      const current = pointerDragRef.current;
      if (!current) return;
      if (
        typeof event.pointerId === "number" &&
        typeof current.pointerId === "number" &&
        event.pointerId !== current.pointerId
      ) {
        return;
      }
      const finalOrder = previewOrderRef.current;
      const originalOrder = items.map((it) => it.id);
      pointerDragRef.current = null;
      previewOrderRef.current = null;
      setPointerDrag(null);
      setPreviewOrder(null);

      if (current.active && finalOrder?.some((id, idx) => id !== originalOrder[idx])) {
        const movedIdx = finalOrder.indexOf(current.id);
        const movedItem = items.find((it) => it.id === current.id);
        focusRow(current.id, items);
        onReorder?.(finalOrder);
        setAnnouncement(
          t("queue.movedAnnouncement", {
            content: movedItem?.content ?? "",
            to: movedIdx + 1,
            total: items.length,
          }),
        );
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", finishPointerDrag);
    window.addEventListener("pointercancel", finishPointerDrag);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", finishPointerDrag);
      window.removeEventListener("pointercancel", finishPointerDrag);
    };
  }, [captureRowPositions, focusRow, isPointerTracking, items, onReorder, t]);

  const showGripTooltip = (button: HTMLButtonElement) => {
    if (pointerDragRef.current?.active) return;
    const rect = button.getBoundingClientRect();
    const text = t("queue.dragTip");
    const placement: "top" | "bottom" = rect.top >= 40 ? "top" : "bottom";
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - 180));
    const top = placement === "top" ? rect.top - 6 : rect.bottom + 6;
    setGripTip({ text, left, top, placement });
  };

  const hideGripTooltip = () => setGripTip(null);

  const cancel = (id: QueuedInstructionId) => {
    focusRow(id);
    setEditingId(undefined);
    setConfirmDelete(false);
  };
  const remove = (id: QueuedInstructionId) => {
    const index = items.findIndex((item) => item.id === id);
    focusRow(items[index + 1]?.id ?? items[index - 1]?.id, items);
    onRemove?.(id);
    setEditingId(undefined);
    setConfirmDelete(false);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: Resize after each controlled text change.
  useLayoutEffect(() => {
    if (!editingId || !textarea.current) return;
    textarea.current.style.height = "0px";
    textarea.current.style.height = `${textarea.current.scrollHeight}px`;
  }, [editingId, draft]);
  if (!items.length && !departing.length) return null;
  const move = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= items.length || from === to) return;
    captureRowPositions();
    const ids = items.map(({ id }) => id);
    const [id] = ids.splice(from, 1);
    if (!id) return;
    ids.splice(to, 0, id);
    focusRow(id, items);
    onReorder?.(ids);
    setAnnouncement(
      t("queue.movedAnnouncement", {
        content: items[from]?.content ?? "",
        to: to + 1,
        total: items.length,
      }),
    );
  };
  const save = (id: QueuedInstructionId) => {
    if (!draft.trim()) {
      setConfirmDelete(true);
      return;
    }
    onUpdate?.(id, draft.trim());
    cancel(id);
  };

  const activeGhostItem = pointerDrag?.active
    ? displayItems.find((it) => it.id === pointerDrag.id)
    : undefined;
  const activeGhostIndex = activeGhostItem
    ? displayItems.findIndex((it) => it.id === activeGhostItem.id)
    : -1;
  const portalTarget =
    queue.current?.ownerDocument?.body ?? (typeof document !== "undefined" ? document.body : null);

  return (
    <section
      ref={queue}
      className={`wa-message-queue${stopped ? " is-stopped" : ""}${pointerDrag?.active ? " is-dragging" : ""}`}
      aria-label={t("queue.aria")}
    >
      <header>
        <span className="wa-queue-title">
          <span
            className={`wa-queue-status-dot${stopped ? " is-paused" : ""}`}
            aria-hidden="true"
          />
          <strong>{t("queue.title", { count: items.length })}</strong>
        </span>
        {stopped ? (
          <span>
            {t("queue.stoppedPrefix")}
            <button type="button" onClick={onRunNext} disabled={!onRunNext || runningNext}>
              {t("queue.sendNext")}
            </button>
          </span>
        ) : (
          <span>
            <span className="wa-queue-description-long">{t("queue.afterCurrentPrefix")}</span>
            {t("queue.afterCurrentSuffix")}
          </span>
        )}
      </header>
      <span className="wa-sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
      <ol ref={listRef}>
        {departing
          .filter(({ id }) => !displayItems.some((item) => item.id === id))
          .map((item) => (
            <li key={`leaving:${item.id}`} aria-hidden="true" className="wa-queue-departing">
              <span className="wa-queue-text">{item.content}</span>
            </li>
          ))}
        {displayItems.map((item, index) => {
          const isPlaceholder = Boolean(pointerDrag?.active && pointerDrag.id === item.id);
          const rowClass = [
            editingId === item.id ? "is-editing" : "",
            isPlaceholder ? "is-drag-placeholder" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <li
              key={item.id}
              ref={(element) => {
                if (element) rows.current.set(item.id, element);
                else rows.current.delete(item.id);
              }}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: Rows support Alt+Arrow sorting and reveal controls on focus.
              tabIndex={0}
              aria-posinset={index + 1}
              aria-setsize={displayItems.length}
              className={rowClass || undefined}
              onKeyDown={(event) => {
                if (
                  event.nativeEvent.isComposing ||
                  editingId ||
                  !event.altKey ||
                  !["ArrowUp", "ArrowDown"].includes(event.key)
                )
                  return;
                event.preventDefault();
                move(index, index + (event.key === "ArrowUp" ? -1 : 1));
              }}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                if (dragging.current)
                  move(
                    items.findIndex(({ id }) => id === dragging.current),
                    index,
                  );
                dragging.current = undefined;
              }}
            >
              {editingId === item.id ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    save(item.id);
                  }}
                >
                  <textarea
                    ref={textarea}
                    aria-label={t("queue.editAria")}
                    rows={1}
                    value={draft}
                    onChange={(event) => {
                      setDraft(event.currentTarget.value);
                      setConfirmDelete(false);
                    }}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === "Escape") {
                        event.preventDefault();
                        cancel(item.id);
                      } else if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        save(item.id);
                      }
                    }}
                  />
                  <div className="wa-queue-edit-bar">
                    <span className="wa-queue-edit-spacer" />
                    <span className="wa-queue-edit-hint">{t("queue.editHint")}</span>
                    <button type="button" onClick={() => cancel(item.id)}>
                      {t("common.cancel")}
                    </button>
                    <button type="submit" className="wa-queue-save">
                      {t("common.save")}
                    </button>
                  </div>
                  {confirmDelete ? (
                    <div className="wa-queue-delete-confirm" role="alert">
                      {t("queue.emptyConfirm")}
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDelete(false);
                          textarea.current?.focus();
                        }}
                      >
                        {t("queue.keep")}
                      </button>
                      <button type="button" onClick={() => remove(item.id)}>
                        {t("queue.confirmDelete")}
                      </button>
                    </div>
                  ) : null}
                </form>
              ) : (
                <>
                  <span className="wa-queue-number">{index + 1}</span>
                  <button
                    type="button"
                    aria-label={t("queue.dragAria", { content: item.content })}
                    className="wa-queue-grip"
                    draggable
                    onMouseEnter={(event) => showGripTooltip(event.currentTarget)}
                    onMouseLeave={hideGripTooltip}
                    onFocus={(event) => showGripTooltip(event.currentTarget)}
                    onBlur={hideGripTooltip}
                    onPointerDown={(event) => {
                      if (event.button !== 0 || editingId || items.length < 2) return;
                      const rowEl = rows.current.get(item.id);
                      if (!rowEl) return;
                      event.preventDefault();
                      hideGripTooltip();
                      const rect = rowEl.getBoundingClientRect();
                      const nextDrag: PointerDragState = {
                        id: item.id,
                        pointerId: event.pointerId,
                        startY: event.clientY,
                        offsetY: event.clientY - rect.top,
                        left: rect.left,
                        width: rect.width,
                        height: rect.height,
                        ghostTop: rect.top,
                        active: false,
                      };
                      pointerDragRef.current = nextDrag;
                      previewOrderRef.current = items.map((it) => it.id);
                      setPointerDrag(nextDrag);
                    }}
                    onDragStart={(event) => {
                      dragging.current = item.id;
                      hideGripTooltip();
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", item.id);
                    }}
                    onDragEnd={() => {
                      dragging.current = undefined;
                    }}
                  >
                    <GripVertical strokeWidth={1.75} size={14} aria-hidden="true" />
                  </button>
                  <span className="wa-queue-text" title={item.content}>
                    {item.content}
                  </span>
                  {item.artifactIds?.length ? (
                    <span className="wa-queue-attachments">
                      {t("queue.attachmentsCount", { count: item.artifactIds.length })}
                    </span>
                  ) : null}

                  <div className="wa-queue-actions">
                    {!stopped && onSteer ? (
                      <button
                        className="wa-queue-steer"
                        type="button"
                        aria-label={t("queue.steerAria", { content: item.content })}
                        onClick={() => onSteer(item.id)}
                      >
                        <Zap strokeWidth={1.75} size={12} aria-hidden="true" />
                        {t("queue.steer")}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      aria-label={t("queue.editItemAria", { content: item.content })}
                      onClick={() => {
                        setDraft(item.content);
                        setConfirmDelete(false);
                        setEditingId(item.id);
                      }}
                    >
                      <Pencil strokeWidth={1.75} size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("queue.deleteItemAria", { content: item.content })}
                      onClick={() => remove(item.id)}
                    >
                      <X strokeWidth={1.75} size={14} aria-hidden="true" />
                    </button>
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ol>
      {gripTip && portalTarget
        ? createPortal(
            <div
              className={`wa-queue-grip-tip is-${gripTip.placement}`}
              role="tooltip"
              style={{ left: `${gripTip.left}px`, top: `${gripTip.top}px` }}
            >
              {gripTip.text}
            </div>,
            portalTarget,
          )
        : null}
      {pointerDrag?.active && activeGhostItem && portalTarget
        ? createPortal(
            <div
              className="wa-queue-drag-ghost"
              aria-hidden="true"
              style={{
                left: `${pointerDrag.left}px`,
                top: 0,
                width: `${pointerDrag.width}px`,
                height: `${pointerDrag.height}px`,
                transform: `translate3d(0, ${Math.round(pointerDrag.ghostTop)}px, 0) scale(1.015)`,
              }}
            >
              <span className="wa-queue-grip is-ghost">
                <GripVertical strokeWidth={1.75} size={14} aria-hidden="true" />
              </span>
              <span className="wa-queue-number">{activeGhostIndex + 1}</span>
              <span className="wa-queue-text">{activeGhostItem.content}</span>
              {activeGhostItem.artifactIds?.length ? (
                <span className="wa-queue-attachments">
                  {t("queue.attachmentsCount", { count: activeGhostItem.artifactIds.length })}
                </span>
              ) : null}
            </div>,
            portalTarget,
          )
        : null}
    </section>
  );
}
