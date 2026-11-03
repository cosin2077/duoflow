import type { CanonicalMessage } from "@web-assist/contracts";
import { ChevronDown, ChevronUp, Maximize2, PanelRight, Settings2, Square } from "lucide-react";
import {
  type CSSProperties,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { LauncherPosition } from "../chat/panel-geometry";
import {
  PROVIDER_ONBOARDING_ACTION,
  PROVIDER_ONBOARDING_TITLE,
  providerOnboardingPermissions,
} from "../chat/provider-onboarding";
import { resizeComposerTextarea } from "../chat/resize-composer-textarea";
import { SafeMarkdown } from "../chat/SafeMarkdown";
import { StopConfirmBar, useStopConfirmation } from "../chat/StopConfirmBar";
import {
  clampMiniPosition,
  MINI_VIEWPORT_MARGIN,
  type MiniHudPosition,
  miniAnswerPosition,
  miniAnswerWidth,
} from "./geometry";
import styles from "./mini-hud.css?inline";
import { type MiniEntry, miniEntries } from "./transcript";

/** Enough context for "what was asked / what came back" without re-parsing the whole history. */
const MINI_HUD_ENTRY_LIMIT = 6;

/**
 * Completed entries never change again, so their markdown parse is memoized. The streaming entry
 * (last assistant one) still re-parses, but it is the only one that has to.
 */
const MiniEntryContent = memo(function MiniEntryContent({ entry }: { entry: MiniEntry }) {
  return entry.role === "assistant" ? <SafeMarkdown>{entry.content}</SafeMarkdown> : entry.content;
});

function viewportSize() {
  return { width: window.innerWidth, height: window.innerHeight };
}

export interface MiniHudProps {
  exiting?: boolean | undefined;
  messages: readonly CanonicalMessage[];
  running: boolean;
  stopping: boolean;
  launcher: LauncherPosition;
  position?: MiniHudPosition | null | undefined;
  expanded?: boolean | undefined;
  onPositionChange?: ((position: MiniHudPosition | null) => void) | undefined;
  onExpandedChange?: ((expanded: boolean) => void) | undefined;
  draft: string;
  /** 有待审批工具调用时给出提示，审批本身仍在完整面板完成。 */
  approvalPending: boolean;
  /** 只有显式 false 才是未配置；undefined 表示仍在加载，不得显示引导或锁输入。 */
  providerNotConfigured?: boolean | undefined;
  error?: string | undefined;
  onDraftChange(text: string): void;
  onSubmit(): void;
  onStop(): void;
  onExpandPanel(): void;
  onMaximizePanel?: (() => void) | undefined;
  onExpandForApproval?: (() => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
}

export function MiniHud({
  exiting,
  messages,
  running,
  stopping,
  position,
  expanded: savedExpanded,
  onPositionChange,
  onExpandedChange,
  draft,
  approvalPending,
  providerNotConfigured,
  error,
  onDraftChange,
  onSubmit,
  onStop,
  onExpandPanel,
  onMaximizePanel,
  onExpandForApproval,
  onOpenSettings,
}: MiniHudProps) {
  const [localExpanded, setLocalExpanded] = useState(true);
  const expanded = savedExpanded ?? localExpanded;
  const [dragPosition, setDragPosition] = useState<MiniHudPosition | null>(null);
  const dragRef = useRef<
    { id: number; x: number; y: number; initial: MiniHudPosition } | undefined
  >(undefined);
  const composerRef = useRef<HTMLDivElement>(null);
  const [composerHeight, setComposerHeight] = useState(50);
  const [unseen, setUnseen] = useState(false);
  const [viewport, setViewport] = useState(() => viewportSize());
  const [focusedInputRect, setFocusedInputRect] = useState<DOMRect | null>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stop = useStopConfirmation({
    running,
    inputRef,
    onConfirm: () => {
      if (draft.trim() === "/stop") onDraftChange("");
      onStop();
    },
  });
  // A 360px floating card only ever shows the tail of the transcript, but the full history would
  // re-run react-markdown (two unified passes each) for every streaming delta.
  const entries = useMemo(() => miniEntries(messages).slice(-MINI_HUD_ENTRY_LIMIT), [messages]);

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

  // WA-061: 避让当前网页上获得焦点的输入框
  useEffect(() => {
    if (!expanded) return;
    const checkFocus = () => {
      const active = document.activeElement;
      if (
        active &&
        (active instanceof HTMLInputElement ||
          active instanceof HTMLTextAreaElement ||
          (active instanceof HTMLElement && active.isContentEditable)) &&
        !answerRef.current?.contains(active) &&
        !composerRef.current?.contains(active)
      ) {
        setFocusedInputRect(active.getBoundingClientRect());
      } else {
        setFocusedInputRect(null);
      }
    };
    checkFocus();
    document.addEventListener("focusin", checkFocus);
    document.addEventListener("focusout", checkFocus);
    return () => {
      document.removeEventListener("focusin", checkFocus);
      document.removeEventListener("focusout", checkFocus);
    };
  }, [expanded]);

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

  useLayoutEffect(() => {
    const element = composerRef.current;
    if (!element) return;
    const measure = () => setComposerHeight(element.offsetHeight || 50);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const defaultPosition = {
    left: Math.max(MINI_VIEWPORT_MARGIN, viewport.width - answerWidth - MINI_VIEWPORT_MARGIN),
    bottom: MINI_VIEWPORT_MARGIN,
  };
  const currentPosition = clampMiniPosition(
    dragPosition ?? position ?? defaultPosition,
    viewport,
    answerWidth,
    composerHeight,
  );
  const anchor = miniAnswerPosition({
    position: currentPosition,
    viewport,
    answerHeight,
    composerHeight,
    focusedRect: focusedInputRect,
  });
  const hasAnswer =
    entries.length > 0 || Boolean(providerNotConfigured || approvalPending || error);
  const toggleExpanded = () => {
    const next = !expanded;
    setLocalExpanded(next);
    onExpandedChange?.(next);
    setUnseen(false);
  };

  return (
    <div
      data-mini-hud=""
      data-exiting={exiting || undefined}
      inert={exiting}
      style={{ "--mini-hud-width": `${answerWidth}px` } as CSSProperties}
      {...(running ? { "data-running": "" } : {})}
    >
      <style>{styles}</style>
      <div
        ref={answerRef}
        className="mini-answer"
        role="log"
        aria-label="迷你助手"
        aria-live="polite"
        hidden={!expanded || !hasAnswer}
        style={expanded && hasAnswer ? { left: anchor.left, top: anchor.top } : undefined}
      >
        {entries.map((entry) => (
          <div key={entry.id} className="mini-entry" data-role={entry.role}>
            <MiniEntryContent entry={entry} />
          </div>
        ))}
        {providerNotConfigured ? (
          <div className="mini-entry mini-notice" role="status">
            <strong>{PROVIDER_ONBOARDING_TITLE}。</strong>
            <details>
              <summary>查看权限说明</summary>
              <span>{providerOnboardingPermissions()}</span>
            </details>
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
      <div
        ref={composerRef}
        className="mini-composer"
        data-locked={stop.open || undefined}
        style={{ left: currentPosition.left, bottom: currentPosition.bottom, transform: "none" }}
      >
        {stop.open ? (
          <StopConfirmBar
            inputRef={inputRef}
            onCancel={stop.cancel}
            onConfirm={() => void stop.confirm()}
          />
        ) : null}
        <button
          type="button"
          className="mini-collapse"
          aria-label={expanded ? "折叠答案区" : "展开答案区"}
          aria-expanded={expanded}
          title={expanded ? "折叠答案区" : "展开答案区"}
          onClick={toggleExpanded}
        >
          {expanded ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          <span className="mini-collapse-dot" data-testid="mini-collapse-dot" hidden={!unseen} />
        </button>
        <button
          type="button"
          className="mini-drag"
          aria-label="拖动迷你助手"
          title="拖动调整位置，双击复位"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            dragRef.current = {
              id: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              initial: currentPosition,
            };
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.id !== event.pointerId) return;
            setDragPosition(
              clampMiniPosition(
                {
                  left: drag.initial.left + event.clientX - drag.x,
                  bottom: drag.initial.bottom + drag.y - event.clientY,
                },
                viewport,
                answerWidth,
                composerHeight,
              ),
            );
          }}
          onPointerUp={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.id !== event.pointerId) return;
            dragRef.current = undefined;
            const next = clampMiniPosition(
              {
                left: drag.initial.left + event.clientX - drag.x,
                bottom: drag.initial.bottom + drag.y - event.clientY,
              },
              viewport,
              answerWidth,
              composerHeight,
            );
            setDragPosition(null);
            if (next.left !== drag.initial.left || next.bottom !== drag.initial.bottom)
              onPositionChange?.(next);
          }}
          onPointerCancel={() => {
            dragRef.current = undefined;
            setDragPosition(null);
          }}
          onDoubleClick={() => {
            setDragPosition(null);
            onPositionChange?.(null);
          }}
        >
          ⋮⋮
        </button>
        {providerNotConfigured ? (
          <>
            <span className="mini-provider-prompt">连接模型后即可开始</span>
            <button type="button" className="mini-connect" onClick={() => onOpenSettings?.()}>
              {PROVIDER_ONBOARDING_ACTION}
            </button>
          </>
        ) : (
          <textarea
            readOnly={stop.open}
            ref={inputRef}
            className="mini-input"
            aria-label="给 Agent 的指令"
            rows={1}
            value={draft}
            onChange={(event) => onDraftChange(event.currentTarget.value)}
            onKeyDown={(event) => {
              // 与 Composer 一致：输入法选词回车不触发发送。
              if (
                event.key !== "Enter" ||
                event.shiftKey ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229 ||
                stop.open
              )
                return;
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
          disabled={stopping || stop.open}
          onClick={stop.request}
        >
          <Square size={14} />
        </button>
        <button
          type="button"
          className="mini-action"
          aria-label="设置"
          title="设置"
          onClick={() => onOpenSettings?.()}
        >
          <Settings2 size={15} />
        </button>
        <button
          type="button"
          className="mini-action mini-panel"
          aria-label="切换到完整面板"
          title="切换到完整面板"
          onClick={onExpandPanel}
        >
          <PanelRight size={14} />
        </button>
        {onMaximizePanel ? (
          <button
            type="button"
            className="mini-action mini-maximize"
            aria-label="最大化对话面板"
            title="页面最大化"
            onClick={onMaximizePanel}
          >
            <Maximize2 size={14} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
