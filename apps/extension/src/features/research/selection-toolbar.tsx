import { Languages, MessageSquareText, PenLine } from "lucide-react";
import type { ResearchPopoverPosition } from "./floating-position";

export interface SelectionToolbarProps {
  text: string;
  position: ResearchPopoverPosition;
  onAnnotate(): void;
  onTranslate(): void;
  onAsk(): void;
}

export function SelectionToolbar({
  text,
  position,
  onAnnotate,
  onTranslate,
  onAsk,
}: SelectionToolbarProps) {
  return (
    <div
      className={`wa-selection-toolbar is-${position.placement}`}
      role="toolbar"
      aria-label={`选中文本：${text.slice(0, 80)}`}
      style={{ left: position.x, top: position.y }}
      onPointerDown={(event) => event.preventDefault()}
    >
      <button type="button" aria-label="添加批注" title="添加批注" onClick={onAnnotate}>
        <PenLine aria-hidden="true" size={16} />
      </button>
      <button type="button" aria-label="翻译选中文本" title="翻译" onClick={onTranslate}>
        <Languages aria-hidden="true" size={16} />
      </button>
      <button type="button" aria-label="询问 Inline Agent" title="询问" onClick={onAsk}>
        <MessageSquareText aria-hidden="true" size={16} />
      </button>
    </div>
  );
}
