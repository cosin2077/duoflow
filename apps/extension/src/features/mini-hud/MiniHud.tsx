import type { CanonicalMessage } from "@web-assist/contracts";
import { ChevronDown, ChevronUp, Maximize2, Square } from "lucide-react";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { LauncherPosition } from "../chat/panel-geometry";
import {
  PROVIDER_ONBOARDING_ACTION,
  PROVIDER_ONBOARDING_HINT,
  PROVIDER_ONBOARDING_TITLE,
  providerOnboardingPermissions,
} from "../chat/provider-onboarding";
import { resizeComposerTextarea } from "../chat/resize-composer-textarea";
import { SafeMarkdown } from "../chat/SafeMarkdown";
import {
  MINI_COLLAPSE_SIZE,
  MINI_FAB_RADIUS,
  MINI_VIEWPORT_MARGIN,
  miniAnswerPosition,
  miniAnswerWidth,
} from "./geometry";
import styles from "./mini-hud.css?inline";
import { miniEntries } from "./transcript";

function viewportSize() {
  return { width: window.innerWidth, height: window.innerHeight };
}

export interface MiniHudProps {
  messages: readonly CanonicalMessage[];
  running: boolean;
  stopping: boolean;
  launcher: LauncherPosition;
  draft: string;
  /** 有待审批工具调用时给出提示，审批本身仍在完整面板完成。 */
  approvalPending: boolean;
  /** 只有显式 false 才是未配置；undefined 表示仍在加载，不得显示引导或锁输入。 */
  providerNotConfigured?: boolean | undefined;
  error?: string | undefined;
  confirmStop?: boolean | undefined;
  onDraftChange(text: string): void;
  onSubmit(): void;
  onStop(): void;
  onExpandPanel(): void;
  onExpandForApproval?: (() => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
}

export function MiniHud({
  messages,
  running,
  stopping,
  launcher,
  draft,
  approvalPending,
  providerNotConfigured,
  error,
  confirmStop = false,
  onDraftChange,
  onSubmit,
  onStop,
  onExpandPanel,
  onExpandForApproval,
  onOpenSettings,
}: MiniHudProps) {
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [unseen, setUnseen] = useState(false);
  const [viewport, setViewport] = useState(() => viewportSize());
  const answerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const entries = miniEntries(messages);

  // 答案区按视口 clamp，窗口缩放或移动端地址栏变化后必须重算。
  useEffect(() => {
    const sync = () => setViewport(viewportSize());
    window.addEventListener("resize", sync);
    window.visualViewport?.addEventListener("resize", sync);
    return () => {
      window.removeEventListener("resize", sync);
      window.visualViewport?.removeEventListener("resize", sync);
    };
  }, []);

  // 流式更新复用同一条消息，条数不变；用末条 assistant 的长度判断是否有新结论。
  const lastAssistantLength = (() => {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry?.role === "assistant") return entry.content.length;
    }
    return 0;
  })();
  const seenAssistantLength = useRef(lastAssistantLength);
  useLayoutEffect(() => {
    if (expanded) {
      seenAssistantLength.current = lastAssistantLength;
      return;
    }
    if (lastAssistantLength > seenAssistantLength.current) setUnseen(true);
  }, [lastAssistantLength, expanded]);

  // 草稿长度变化会改变文本域高度，需要在每次 draft 更新后重算。
  // biome-ignore lint/correctness/useExhaustiveDependencies: draft 是重算触发器，函数体不读取它
  useLayoutEffect(() => {
    if (inputRef.current) resizeComposerTextarea(inputRef.current);
  }, [draft]);

  // 宽度是单一真值：同一数值同时喂给 CSS 变量与几何计算，窄屏不会各算一套。
  const answerWidth = miniAnswerWidth(viewport.width);
  const [answerHeight, setAnswerHeight] = useState(240);
  // biome-ignore lint/correctness/useExhaustiveDependencies: entries 长度与展开态是重新挂载 observer 的触发器
  useLayoutEffect(() => {
    const measure = () => {
      const height = answerRef.current?.offsetHeight;
      if (height) setAnswerHeight(height);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    if (answerRef.current) observer.observe(answerRef.current);
    return () => observer.disconnect();
  }, [entries.length, expanded]);

  const anchor = miniAnswerPosition({
    launcher,
    viewport,
    answer: { width: answerWidth, height: answerHeight },
  });
  // 折叠后答案区不再渲染位置，折叠控件退回 FAB 上方；两个方向都 clamp，避免跑出视口。
  const clampLeft = (value: number) =>
    Math.max(
      MINI_VIEWPORT_MARGIN,
      Math.min(value, viewport.width - MINI_COLLAPSE_SIZE - MINI_VIEWPORT_MARGIN),
    );
  const collapseStyle = expanded
    ? {
        left: clampLeft(anchor.left + answerWidth - MINI_COLLAPSE_SIZE),
        top: Math.max(MINI_VIEWPORT_MARGIN, anchor.top),
      }
    : {
        left: clampLeft(launcher.x),
        top: Math.max(MINI_VIEWPORT_MARGIN, launcher.y - MINI_FAB_RADIUS),
      };

  const toggleExpanded = () => {
    setExpanded((current) => !current);
    setUnseen(false);
  };

  return (
    <div
      data-mini-hud=""
      style={{ "--mini-hud-width": `${answerWidth}px` } as CSSProperties}
      {...(running ? { "data-running": "" } : {})}
    >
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
        aria-label="迷你对话"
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
        {providerNotConfigured ? (
          <div className="mini-entry mini-notice" role="status">
            <strong>{PROVIDER_ONBOARDING_TITLE}</strong>
            <span>{PROVIDER_ONBOARDING_HINT}</span>
            <details>
              <summary>权限说明</summary>
              <span>{providerOnboardingPermissions()}</span>
            </details>
            {onOpenSettings ? (
              <button type="button" className="mini-link" onClick={onOpenSettings}>
                {PROVIDER_ONBOARDING_ACTION}
              </button>
            ) : null}
          </div>
        ) : null}
        {approvalPending ? (
          <div className="mini-entry mini-notice" role="status">
            有操作等待确认。
            <button
              type="button"
              className="mini-link"
              onClick={onExpandForApproval ?? onExpandPanel}
            >
              打开完整面板
            </button>
          </div>
        ) : null}
        {error ? (
          <div className="mini-entry mini-notice" data-level="error" role="alert">
            {error}
          </div>
        ) : null}
      </div>
      <div className="mini-composer">
        {providerNotConfigured ? null : (
          <textarea
            ref={inputRef}
            className="mini-input"
            aria-label="给 Agent 的指令"
            rows={1}
            value={draft}
            onChange={(event) => onDraftChange(event.currentTarget.value)}
            onKeyDown={(event) => {
              // 与 Composer 一致：输入法选词回车不触发发送。
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if (draft.trim()) onSubmit();
            }}
          />
        )}
        <button
          type="button"
          className="mini-action"
          aria-label="停止任务"
          title="停止任务"
          hidden={!running}
          disabled={stopping}
          onClick={() => {
            if (confirmStop) {
              setConfirmingStop(true);
            } else {
              onStop();
            }
          }}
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
      {confirmingStop ? (
        <div className="wa-confirm-backdrop" role="presentation">
          <div
            className="wa-confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-label="确认停止"
            aria-describedby="wa-mini-confirm-message"
          >
            <p id="wa-mini-confirm-message">确认停止当前任务？已生成内容和未发送附件会保留。</p>
            <div className="wa-confirm-actions">
              <button
                type="button"
                data-confirm-cancel
                onClick={() => setConfirmingStop(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="is-danger"
                onClick={() => {
                  setConfirmingStop(false);
                  onStop();
                }}
              >
                确认停止
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
