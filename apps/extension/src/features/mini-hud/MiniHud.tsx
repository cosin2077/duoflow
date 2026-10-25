import type { CanonicalMessage } from "@web-assist/contracts";
import { ChevronDown, ChevronUp, Maximize2, Square } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import type { LauncherPosition } from "../chat/panel-geometry";
import { resizeComposerTextarea } from "../chat/resize-composer-textarea";
import { SafeMarkdown } from "../chat/SafeMarkdown";
import { MINI_HUD_SIZE, miniAnswerPosition } from "./geometry";
import styles from "./mini-hud.css?inline";
import { miniEntries } from "./transcript";

export interface MiniHudProps {
  messages: readonly CanonicalMessage[];
  running: boolean;
  stopping: boolean;
  launcher: LauncherPosition;
  draft: string;
  onDraftChange(text: string): void;
  onSubmit(): void;
  onStop(): void;
  onExpandPanel(): void;
}

export function MiniHud({
  messages,
  running,
  stopping,
  launcher,
  draft,
  onDraftChange,
  onSubmit,
  onStop,
  onExpandPanel,
}: MiniHudProps) {
  const [expanded, setExpanded] = useState(true);
  const [unseen, setUnseen] = useState(false);
  const answerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const entries = miniEntries(messages);

  // 折叠期间 assistant 条数增长即点亮提醒点；展开后清除。
  const assistantCount = entries.filter((entry) => entry.role === "assistant").length;
  const seenAssistantCount = useRef(assistantCount);
  useLayoutEffect(() => {
    if (expanded) {
      seenAssistantCount.current = assistantCount;
      return;
    }
    if (assistantCount > seenAssistantCount.current) setUnseen(true);
  }, [assistantCount, expanded]);

  // 草稿长度变化会改变文本域高度，需要在每次 draft 更新后重算。
  // biome-ignore lint/correctness/useExhaustiveDependencies: draft 是重算触发器，函数体不读取它
  useLayoutEffect(() => {
    if (inputRef.current) resizeComposerTextarea(inputRef.current);
  }, [draft]);

  const anchor = miniAnswerPosition({
    launcher,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    answer: {
      width: Math.min(MINI_HUD_SIZE, window.innerWidth - 24),
      height: answerRef.current?.offsetHeight || 240,
    },
  });
  // 折叠后答案区不再渲染位置，折叠控件退回 FAB 正上方，保持可点。
  const collapseStyle = expanded
    ? { left: anchor.left + Math.min(MINI_HUD_SIZE, window.innerWidth - 24) - 32, top: anchor.top }
    : { left: Math.min(launcher.x, window.innerWidth - 32), top: launcher.y - 32 };

  const toggleExpanded = () => {
    setExpanded((current) => !current);
    setUnseen(false);
  };

  return (
    <div data-mini-hud="" {...(running ? { "data-running": "" } : {})}>
      <style>{styles}</style>
      <button
        type="button"
        className="mini-collapse"
        aria-label={expanded ? "折叠答案区" : "展开答案区"}
        title={expanded ? "折叠答案区" : "展开答案区"}
        style={collapseStyle}
        onClick={toggleExpanded}
      >
        {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        <span className="mini-collapse-dot" data-testid="mini-collapse-dot" hidden={!unseen} />
      </button>
      <div
        ref={answerRef}
        className="mini-answer"
        role="log"
        aria-label="Mini HUD 对话"
        aria-live="polite"
        hidden={!expanded}
        style={expanded ? { left: anchor.left, top: anchor.top } : undefined}
      >
        {entries.map((entry) => (
          <div key={entry.id} className="mini-entry" data-role={entry.role}>
            {entry.role === "assistant" ? (
              <SafeMarkdown>{entry.content}</SafeMarkdown>
            ) : (
              entry.content
            )}
          </div>
        ))}
      </div>
      <div className="mini-composer">
        <textarea
          ref={inputRef}
          className="mini-input"
          aria-label="给 Agent 的指令"
          rows={1}
          value={draft}
          onChange={(event) => onDraftChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            if (draft.trim()) onSubmit();
          }}
        />
        <button
          type="button"
          className="mini-action"
          aria-label="停止任务"
          title="停止任务"
          hidden={!running}
          disabled={stopping}
          onClick={onStop}
        >
          <Square size={14} />
        </button>
        <button
          type="button"
          className="mini-action"
          aria-label="切换到完整面板"
          title="切换到完整面板"
          onClick={onExpandPanel}
        >
          <Maximize2 size={14} />
        </button>
      </div>
    </div>
  );
}
