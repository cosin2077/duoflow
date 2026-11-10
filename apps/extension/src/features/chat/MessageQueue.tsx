import type { QueuedInstruction, QueuedInstructionId } from "@web-assist/contracts";
import { GripVertical, Pencil, Telescope, X, Zap } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export function MessageQueue({
  items,
  stopped,
  onRunNext,
  onSteer,
  onUpdate,
  onRemove,
  onReorder,
}: {
  items: QueuedInstruction[];
  stopped?: boolean;
  onRunNext?: (() => void) | undefined;
  onSteer?: ((id: QueuedInstructionId) => void) | undefined;
  onUpdate?:
    | ((id: QueuedInstructionId, content: string, researchMode?: boolean) => void)
    | undefined;
  onRemove?: ((id: QueuedInstructionId) => void) | undefined;
  onReorder?: ((ids: QueuedInstructionId[]) => void) | undefined;
}) {
  const queue = useRef<HTMLElement>(null);
  const rows = useRef(new Map<QueuedInstructionId, HTMLLIElement>());
  const pendingFocus = useRef<
    | {
        id: QueuedInstructionId | undefined;
        before?: QueuedInstruction[];
        fallback: HTMLTextAreaElement | null;
      }
    | undefined
  >(undefined);
  const focusRow = (id: QueuedInstructionId | undefined, before?: QueuedInstruction[]) => {
    const fallback =
      queue.current
        ?.closest(".wa-chat-composer-slot")
        ?.querySelector<HTMLTextAreaElement>(".wa-composer textarea") ?? null;
    pendingFocus.current = { id, ...(before ? { before } : {}), fallback };
    (id ? rows.current.get(id) : fallback)?.focus();
  };
  useLayoutEffect(() => {
    const request = pendingFocus.current;
    // Initial focus is synchronous; restore again only once async item changes arrive.
    if (!request || request.before === items) return;
    const row = request.id ? rows.current.get(request.id) : undefined;
    (row ?? request.fallback)?.focus();
    pendingFocus.current = undefined;
  });
  const previousItems = useRef(items);
  const [departing, setDeparting] = useState<QueuedInstruction[]>([]);
  const departureTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useLayoutEffect(() => {
    const removed = previousItems.current.filter(({ id }) => !items.some((item) => item.id === id));
    previousItems.current = items;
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
  }, [items]);
  useEffect(
    () => () => {
      for (const timer of departureTimers.current) clearTimeout(timer);
    },
    [],
  );
  const [editingId, setEditingId] = useState<QueuedInstructionId>();
  const [draft, setDraft] = useState("");
  const [research, setResearch] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const dragging = useRef<QueuedInstructionId | undefined>(undefined);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (editingId) textarea.current?.focus();
  }, [editingId]);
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
    const ids = items.map(({ id }) => id);
    const [id] = ids.splice(from, 1);
    if (!id) return;
    ids.splice(to, 0, id);
    focusRow(id, items);
    onReorder?.(ids);
    setAnnouncement(`已将“${items[from]?.content}”移动到第 ${to + 1} 项，共 ${items.length} 项`);
  };
  const save = (id: QueuedInstructionId) => {
    if (!draft.trim()) {
      setConfirmDelete(true);
      return;
    }
    onUpdate?.(id, draft.trim(), research);
    cancel(id);
  };
  return (
    <section ref={queue} className="wa-message-queue" aria-label="排队中的指令">
      <header>
        <strong>排队 {items.length}</strong>
        {stopped ? (
          <span>
            任务已停止 ·{" "}
            <button type="button" onClick={onRunNext} disabled={!onRunNext}>
              发送下一条
            </button>
          </span>
        ) : (
          <span>
            <span className="wa-queue-description-long">当前任务</span>完成后依次发送
          </span>
        )}
      </header>
      <span className="wa-sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
      <ol>
        {departing
          .filter(({ id }) => !items.some((item) => item.id === id))
          .map((item) => (
            <li key={`leaving:${item.id}`} aria-hidden="true" className="wa-queue-departing">
              <span className="wa-queue-text">{item.content}</span>
            </li>
          ))}
        {items.map((item, index) => (
          <li
            key={item.id}
            ref={(element) => {
              if (element) rows.current.set(item.id, element);
              else rows.current.delete(item.id);
            }}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: Rows support Alt+Arrow sorting and reveal controls on focus.
            tabIndex={0}
            aria-posinset={index + 1}
            aria-setsize={items.length}
            className={editingId === item.id ? "is-editing" : undefined}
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
                  aria-label="编辑排队项"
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
                  <button
                    type="button"
                    className="wa-queue-research-toggle"
                    aria-label="队列项使用深度调研模式"
                    aria-pressed={research}
                    onClick={() => setResearch(!research)}
                  >
                    <Telescope strokeWidth={1.75} size={14} aria-hidden="true" />
                    <span>深度调研</span>
                  </button>
                  <span className="wa-queue-edit-spacer" />
                  <span className="wa-queue-edit-hint">↵ 保存 · Esc 取消</span>
                  <button type="button" onClick={() => cancel(item.id)}>
                    取消
                  </button>
                  <button type="submit" className="wa-queue-save">
                    保存
                  </button>
                </div>
                {confirmDelete ? (
                  <div className="wa-queue-delete-confirm" role="alert">
                    内容为空，删除这条指令？
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDelete(false);
                        textarea.current?.focus();
                      }}
                    >
                      保留
                    </button>
                    <button type="button" onClick={() => remove(item.id)}>
                      确认删除
                    </button>
                  </div>
                ) : null}
              </form>
            ) : (
              <>
                <span className="wa-queue-number">{index + 1}</span>
                <button
                  type="button"
                  aria-label={`拖动排序：${item.content}`}
                  className="wa-queue-grip"
                  draggable
                  data-tip="拖动排序；Alt+↑/↓ 调整顺序"
                  onDragStart={(event) => {
                    dragging.current = item.id;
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
                {item.researchMode ? (
                  <small className="wa-queue-research-badge">
                    <Telescope strokeWidth={1.75} size={12} aria-hidden="true" />
                    调研
                  </small>
                ) : null}
                <div className="wa-queue-actions">
                  <button
                    className="wa-queue-steer"
                    type="button"
                    aria-label={`转为插话：${item.content}`}
                    onClick={() => onSteer?.(item.id)}
                  >
                    <Zap strokeWidth={1.75} size={12} aria-hidden="true" />
                    插话
                  </button>
                  <button
                    type="button"
                    aria-label={`编辑：${item.content}`}
                    onClick={() => {
                      setDraft(item.content);
                      setResearch(item.researchMode === true);
                      setConfirmDelete(false);
                      setEditingId(item.id);
                    }}
                  >
                    <Pencil strokeWidth={1.75} size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={`删除：${item.content}`}
                    onClick={() => remove(item.id)}
                  >
                    <X strokeWidth={1.75} size={14} aria-hidden="true" />
                  </button>
                </div>
              </>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
