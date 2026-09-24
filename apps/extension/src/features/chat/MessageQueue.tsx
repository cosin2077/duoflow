import type { QueuedInstruction, QueuedInstructionId } from "@web-assist/contracts";
import { ArrowDown, ArrowUp, CornerUpLeft, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";

export function MessageQueue({
  items,
  onSteer,
  onUpdate,
  onRemove,
  onReorder,
}: {
  items: QueuedInstruction[];
  onSteer?: ((id: QueuedInstructionId) => void) | undefined;
  onUpdate?:
    | ((id: QueuedInstructionId, content: string, researchMode?: boolean) => void)
    | undefined;
  onRemove?: ((id: QueuedInstructionId) => void) | undefined;
  onReorder?: ((ids: QueuedInstructionId[]) => void) | undefined;
}) {
  const [editingId, setEditingId] = useState<QueuedInstructionId>();
  const [draft, setDraft] = useState("");
  const [draftResearchMode, setDraftResearchMode] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  if (items.length === 0) return null;

  const move = (index: number, offset: -1 | 1) => {
    const target = index + offset;
    if (target < 0 || target >= items.length) return;
    const ids = items.map(({ id }) => id);
    const [selected] = ids.splice(index, 1);
    if (!selected) return;
    ids.splice(target, 0, selected);
    onReorder?.(ids);
    setAnnouncement(
      `已将“${items[index]?.content ?? "队列项"}”移动到第 ${target + 1} 项，共 ${items.length} 项`,
    );
  };

  return (
    <section className="wa-message-queue" aria-label="待运行队列">
      <header>
        <strong>待运行</strong>
        <span>{items.length}</span>
      </header>
      <span className="wa-sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
      <ol>
        {items.map((item, index) => (
          <li key={item.id} aria-posinset={index + 1} aria-setsize={items.length}>
            {editingId === item.id ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const content = draft.trim();
                  if (content) onUpdate?.(item.id, content, draftResearchMode);
                  setEditingId(undefined);
                }}
              >
                <input
                  aria-label="编辑队列项"
                  value={draft}
                  onChange={(event) => setDraft(event.currentTarget.value)}
                />
                <label className="wa-queue-research-toggle">
                  <input
                    type="checkbox"
                    className="wa-queue-research-checkbox"
                    aria-label="队列项使用深度调研模式"
                    checked={draftResearchMode}
                    onChange={(event) => setDraftResearchMode(event.currentTarget.checked)}
                  />
                  深度调研
                </label>
                <button type="submit">保存</button>
              </form>
            ) : (
              <span title={item.content}>
                {item.content}
                {item.researchMode ? (
                  <small className="wa-queue-research-badge">深度调研</small>
                ) : null}
              </span>
            )}
            <div className="wa-queue-actions">
              <button
                type="button"
                aria-label={`上移队列项：${item.content}`}
                title="上移"
                disabled={index === 0}
                onClick={() => move(index, -1)}
                onKeyDown={(event) => {
                  if (!event.altKey) return;
                  if (event.key === "ArrowUp") {
                    event.preventDefault();
                    move(index, -1);
                  } else if (event.key === "ArrowDown") {
                    event.preventDefault();
                    move(index, 1);
                  }
                }}
              >
                <ArrowUp aria-hidden="true" size={14} />
              </button>
              <button
                type="button"
                aria-label={`下移队列项：${item.content}`}
                title="下移"
                disabled={index === items.length - 1}
                onClick={() => move(index, 1)}
                onKeyDown={(event) => {
                  if (!event.altKey) return;
                  if (event.key === "ArrowUp") {
                    event.preventDefault();
                    move(index, -1);
                  } else if (event.key === "ArrowDown") {
                    event.preventDefault();
                    move(index, 1);
                  }
                }}
              >
                <ArrowDown aria-hidden="true" size={14} />
              </button>
              <button
                type="button"
                aria-label={`编辑队列项：${item.content}`}
                title="编辑"
                onClick={() => {
                  setDraft(item.content);
                  setDraftResearchMode(item.researchMode === true);
                  setEditingId(item.id);
                }}
              >
                <Pencil aria-hidden="true" size={14} />
              </button>
              <button
                type="button"
                aria-label={`立即转向：${item.content}`}
                title="立即转向"
                onClick={() => onSteer?.(item.id)}
              >
                <CornerUpLeft aria-hidden="true" size={14} />
              </button>
              <button
                type="button"
                aria-label={`删除队列项：${item.content}`}
                title="删除"
                onClick={() => onRemove?.(item.id)}
              >
                <Trash2 aria-hidden="true" size={14} />
              </button>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
