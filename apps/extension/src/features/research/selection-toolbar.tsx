import type { ReactNode } from "react";

export interface SelectionToolbarProps {
  text: string;
  position: { x: number; y: number; placement: "top" | "bottom"; alignment?: "left" };
  speakEnabled?: boolean;
  onHighlight(): void;
  onAnnotate(): void;
  onTranslate(): void;
  onAsk(): void;
  onSpeak(): void;
}

const ICON_PROPS = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  focusable: false,
};

function SelectionIcon({ children }: { children: ReactNode }) {
  return <svg {...ICON_PROPS}>{children}</svg>;
}

export function SelectionToolbar({
  text,
  position,
  speakEnabled = false,
  onHighlight,
  onAnnotate,
  onTranslate,
  onAsk,
  onSpeak,
}: SelectionToolbarProps) {
  return (
    <div
      id="wa-sel-bar"
      className={`wa-sel-bar is-${position.placement}${position.alignment === "left" ? " is-left" : ""}`}
      role="toolbar"
      aria-label={`选中文本：${text.slice(0, 80)}`}
      style={{ left: position.x, top: position.y }}
      onPointerDown={(event) => event.preventDefault()}
    >
      <button type="button" title="用配置的高亮颜色高亮选中文本（颜色可在设置中修改）" onClick={onHighlight}>
        <SelectionIcon>
          <path d="m9 11-6 6v3h9l3-3" />
          <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
        </SelectionIcon>
        <span>高亮</span>
      </button>
      <button type="button" title="高亮并添加注释" onClick={onAnnotate}>
        <SelectionIcon>
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </SelectionIcon>
        <span>注释</span>
      </button>
      <button type="button" title="翻译选中文本并解释含义（必要时联网验证，按域名持久化）" onClick={onTranslate}>
        <SelectionIcon>
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </SelectionIcon>
        <span>翻译</span>
      </button>
      <button type="button" title="基于选中内容对话（inline），并留下段落标记，之后 hover 可继续对话" onClick={onAsk}>
        <SelectionIcon>
          <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
        </SelectionIcon>
        <span>问 Agent</span>
      </button>
      {speakEnabled ? (
        <button type="button" title="朗读选中文本（经本地 server 的 tts 能力，edge-tts 免费语音）" onClick={onSpeak}>
          <SelectionIcon>
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
          </SelectionIcon>
          <span>朗读</span>
        </button>
      ) : null}
    </div>
  );
}
