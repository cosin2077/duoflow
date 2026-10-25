import { Highlighter, Languages, MessageSquareText, PenLine, Volume2 } from "lucide-react";
import type { ResearchPopoverPosition } from "./floating-position";

export interface SelectionToolbarProps {
  text: string;
  position: ResearchPopoverPosition;
  onHighlight(): void;
  onAnnotate(): void;
  onTranslate(): void;
  onAsk(): void;
  onSpeak(): void;
}

export function SelectionToolbar({
  text,
  position,
  onHighlight,
  onAnnotate,
  onTranslate,
  onAsk,
  onSpeak,
}: SelectionToolbarProps) {
  return (
    <div
      className={`wa-selection-toolbar is-${position.placement}${position.alignment === "left" ? " is-left" : ""}`}
      role="toolbar"
      aria-label={`选中文本：${text.slice(0, 80)}`}
      style={{ left: position.x, top: position.y }}
      onPointerDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        aria-label="高亮选中文本"
        title="高亮"
        data-tip="高亮"
        onClick={onHighlight}
      >
        <Highlighter aria-hidden="true" size={16} />
      </button>
      <button
        type="button"
        aria-label="添加批注"
        title="添加批注"
        data-tip="添加批注"
        onClick={onAnnotate}
      >
        <PenLine aria-hidden="true" size={16} />
      </button>
      <button
        type="button"
        aria-label="翻译选中文本"
        title="翻译"
        data-tip="翻译"
        onClick={onTranslate}
      >
        <Languages aria-hidden="true" size={16} />
        <span className="wa-selection-label">翻译</span>
      </button>
      <button
        type="button"
        aria-label="询问 Inline Agent"
        title="询问"
        data-tip="询问"
        onClick={onAsk}
      >
        <MessageSquareText aria-hidden="true" size={16} />
        <span className="wa-selection-label">问这段</span>
      </button>
      <button
        type="button"
        aria-label="朗读选中文本"
        title="朗读"
        data-tip="朗读"
        onClick={onSpeak}
      >
        <Volume2 aria-hidden="true" size={16} />
      </button>
    </div>
  );
}
