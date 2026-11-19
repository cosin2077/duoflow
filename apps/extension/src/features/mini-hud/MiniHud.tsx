import type { CanonicalMessage } from "@web-assist/contracts";
import { ArrowUp, ChevronDown, ChevronUp, Maximize2, Settings2, Square } from "lucide-react";
import {
  type CSSProperties,
  memo,
  useCallback,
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
const MINI_QUEUE_STRIP_HEIGHT = 28;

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

/** Direction keys nudge the saved position; Shift widens the step (R8 #11 keyboard dragging). */
const DRAG_KEY_STEP = 8;
const DRAG_KEY_LARGE_STEP = 32;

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
  /** 运行中已排队等待发送的补充指令数（R8 #9 运行可见性）。 */
  queuedCount?: number | undefined;
  onDraftChange(text: string): void;
  onSubmit(): void;
  onStop(): void;
  /** R8 #16 起仅作审批路由的兜底；迷你条本身不再展示完整面板按钮。 */
  onExpandPanel?: (() => void) | undefined;
  onMaximizePanel?: (() => void) | undefined;
  onExpandForApproval?: (() => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
  onConnectModel?: (() => void) | undefined;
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
  queuedCount,
  onDraftChange,
  onSubmit,
  onStop,
  onExpandPanel,
  onMaximizePanel,
  onExpandForApproval,
  onOpenSettings,
  onConnectModel = onOpenSettings,
}: MiniHudProps) {
  // R8 #7: 审批等待时强制展开答案卡，普通折叠操作不影响保存的偏好。
  const forceExpanded = approvalPending;
  const [localExpanded, setLocalExpanded] = useState(true);
  const savedOrLocal = savedExpanded ?? localExpanded;
  const expanded = forceExpanded || savedOrLocal;
  const [dragPosition, setDragPosition] = useState<MiniHudPosition | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<
    { id: number; x: number; y: number; initial: MiniHudPosition } | undefined
  >(undefined);
  const composerRef = useRef<HTMLDivElement>(null);
  const [composerHeight, setComposerHeight] = useState(50);
  const [unseen, setUnseen] = useState(false);
  const [viewport, setViewport] = useState(() => viewportSize());
  const [focusedInputRect, setFocusedInputRect] = useState<DOMRect | null>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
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

  // 草稿长度变化会改变文本域高度，需要在每次 draft 更新后重算；多行判定同样来自这次
  // 测量（resize 前的 scrollHeight 才反映换行需求，渲染期读到的几何已被上次 resize
  // 抹平，比较 scrollHeight 与 clientHeight 永远滞后一拍，长文本会一直被钉在胶囊上）。
  const [multiline, setMultiline] = useState(() => draft.includes("\n"));
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const metrics = resizeComposerTextarea(input);
    setMultiline(draft.trim() !== "" && (draft.includes("\n") || metrics.lines >= 2));
  }, [draft]);
  const [multilineVisual, setMultilineVisual] = useState(false);
  const [inputScrolled, setInputScrolled] = useState(false);
  useLayoutEffect(() => {
    // 进入多行立即切换；删除到单行后留 150ms，避免键入/删除边界处布局抖动。
    if (multiline) {
      setMultilineVisual(true);
      return;
    }
    if (!multilineVisual) return;
    const timeout = window.setTimeout(() => setMultilineVisual(false), 150);
    return () => window.clearTimeout(timeout);
  }, [multiline, multilineVisual]);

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

  const hudRootRef = useRef<HTMLDivElement>(null);
  // R8 #3: 贴底由「粘附」(stick) 决定,而不是每次位置比较。
  //
  // stick 只由真实用户输入更新:wheel / touchmove / 导航键 / 拖动滚动条(pointerdown 落在
  // scroller 自身)之后,在随后的 scroll 事件里按「距底 ≤40px」重算。程序性写入的 scrollTop
  // 也会触发 scroll 事件,但它前面没有用户输入标记,因此不会改写 stick。
  //
  // 内容变化(流式增长、6 条窗口滑移、scrollHeight 变大或变小)时,只要 stick 为真就
  // 重新写 `scrollTop = scrollHeight` —— 浏览器会自己夹紧到最大可滚动位置,所以内容变短
  // 也不会把位置"冻"在半空。ResizeObserver 观察内部内容容器,覆盖图片/异步排版导致的
  // 非 React 驱动的高度变化。
  const stick = useRef(true);
  const userScrolled = useRef(false);
  useEffect(() => {
    const scroller = answerRef.current;
    if (!scroller) return;
    const markUserIntent = () => {
      userScrolled.current = true;
    };
    const keys = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);
    const onKey = (event: KeyboardEvent) => {
      if (keys.has(event.key)) markUserIntent();
    };
    // 拖动滚动条:pointerdown 的 target 是 scroller 自身(内容子元素会命中子元素)。
    const onPointerDown = (event: PointerEvent) => {
      if (event.target === scroller) markUserIntent();
    };
    const syncScrolledTop = () => {
      if (scroller.scrollTop > 4) scroller.dataset.scrolledTop = "1";
      else delete scroller.dataset.scrolledTop;
    };
    const onScroll = () => {
      syncScrolledTop();
      const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      if (userScrolled.current) {
        userScrolled.current = false;
        stick.current = gap <= 40;
        return;
      }
      // 程序性/夹紧导致的 scroll 事件不改 stick;但若仍然处于粘附状态而位置又离开了底部
      // (浏览器夹紧、图片晚到、窗口滑移后的重排),补一次贴底。
      if (stick.current && gap > 40) {
        scroller.scrollTop = scroller.scrollHeight;
        syncScrolledTop();
      }
    };
    syncScrolledTop();
    scroller.addEventListener("wheel", markUserIntent, { passive: true });
    scroller.addEventListener("touchmove", markUserIntent, { passive: true });
    scroller.addEventListener("keydown", onKey);
    scroller.addEventListener("pointerdown", onPointerDown, { passive: true });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("wheel", markUserIntent);
      scroller.removeEventListener("touchmove", markUserIntent);
      scroller.removeEventListener("keydown", onKey);
      scroller.removeEventListener("pointerdown", onPointerDown);
      scroller.removeEventListener("scroll", onScroll);
    };
  }, []);
  const syncScrolledTop = useCallback(() => {
    const scroller = answerRef.current;
    if (!scroller) return;
    if (scroller.scrollTop > 4) scroller.dataset.scrolledTop = "1";
    else delete scroller.dataset.scrolledTop;
  }, []);
  const stickToBottom = useCallback(() => {
    const scroller = answerRef.current;
    if (!scroller || !expanded) return;
    if (stick.current) scroller.scrollTop = scroller.scrollHeight;
    syncScrolledTop();
  }, [expanded, syncScrolledTop]);
  // 内容签名比 entries.length 更可靠:slice(-6) 窗口滑移时长度不变、首元素 id 变,
  // 末条流式长度也会变。任一变化都必须重试贴底,不依赖 ResizeObserver 回调。
  const firstEntryId = entries[0]?.id ?? "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: 上述三项即内容签名
  useLayoutEffect(() => {
    stickToBottom();
  }, [entries.length, firstEntryId, lastAssistantLength, expanded, stickToBottom]);
  // 非 React 驱动的高度变化(图片、异步排版)。
  useEffect(() => {
    const inner = innerRef.current;
    if (!inner || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => stickToBottom());
    observer.observe(inner);
    return () => observer.disconnect();
  }, [stickToBottom]);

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
    composerHeight:
      composerHeight + (running && (queuedCount ?? 0) > 0 ? MINI_QUEUE_STRIP_HEIGHT : 0),
    focusedRect: focusedInputRect,
  });
  const hasAnswer =
    entries.length > 0 || Boolean(providerNotConfigured || approvalPending || error);
  const toggleExpanded = () => {
    // R8 #13: 没有任何消息与提示时，答案区没有可展开的内容——点击折叠钮等于「我要输入」，
    // 把注意力交给输入框，而不是只翻动图标。
    if (!hasAnswer) {
      inputRef.current?.focus();
      return;
    }
    if (forceExpanded) return;
    const next = !savedOrLocal;
    setLocalExpanded(next);
    onExpandedChange?.(next);
    setUnseen(false);
  };
  const applyKeyNudge = (delta: { left: number; bottom: number }) => {
    const base = dragPosition ?? currentPosition;
    const next = clampMiniPosition(
      { left: base.left + delta.left, bottom: base.bottom + delta.bottom },
      viewport,
      answerWidth,
      composerHeight,
    );
    setDragPosition(next);
    onPositionChange?.(next);
  };

  // R8 #11: Esc 在迷你条内部持有焦点且答案卡展开时折叠答案卡。Shadow DOM 的键盘事件
  // 目标必须取 composedPath()[0]，且输入法组合态不得触发；不拦截，页面快捷键照常工作。
  useEffect(() => {
    const root = hudRootRef.current;
    if (!root) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.isComposing || event.keyCode === 229) return;
      const view = root.ownerDocument.defaultView;
      if (!view) return;
      const target = event.composedPath()[0];
      if (!(target instanceof view.Element)) return;
      if (!root.contains(target)) return;
      // document.activeElement 是 shadow 宿主；真正持焦点的元素要看 ShadowRoot.activeElement。
      const shadow = root.getRootNode();
      const active = shadow instanceof view.ShadowRoot ? shadow.activeElement : null;
      if (!(active instanceof view.Element) || !root.contains(active)) return;
      // 展开才折叠；提交确认条打开时 Esc 归它管（useManagedDialog）。
      if (stop.open) return;
      if (savedOrLocal && !forceExpanded) {
        event.stopPropagation();
        toggleExpandedRef.current();
      }
    };
    root.addEventListener("keydown", onKeyDown);
    return () => root.removeEventListener("keydown", onKeyDown);
  }, [stop.open, savedOrLocal, forceExpanded]);
  // 事件监听经 ref 调用最新回调，避免为闭包重新挂监听。
  const toggleExpandedRef = useRef<() => void>(() => undefined);
  toggleExpandedRef.current = toggleExpanded;

  return (
    <div
      ref={hudRootRef}
      data-mini-hud=""
      data-exiting={exiting || undefined}
      inert={exiting}
      style={{ "--mini-hud-width": `${answerWidth}px` } as CSSProperties}
      {...(running ? { "data-running": "" } : {})}
      {...(dragging ? { "data-dragging": "" } : {})}
    >
      <style>{styles}</style>
      <div
        ref={answerRef}
        className="mini-answer"
        role="log"
        aria-label="迷你助手"
        aria-live="polite"
        hidden={!expanded || !hasAnswer}
        data-below={anchor.below || undefined}
        style={
          expanded && hasAnswer
            ? {
                left: anchor.left,
                top: anchor.top,
                // 翻转到输入条下方时，可用高度是到视口底边的那一段；超出即内部滚动。
                ...(anchor.below
                  ? {
                      maxHeight: Math.max(80, viewport.height - anchor.top - 8),
                    }
                  : {}),
              }
            : undefined
        }
      >
        <div ref={innerRef} className="mini-answer-inner">
          {entries.map((entry) => (
            <div key={entry.id} className="mini-entry" data-role={entry.role}>
              <MiniEntryContent entry={entry} />
            </div>
          ))}
          {running ? (
            <div className="mini-typing" aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
          ) : null}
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
            <div className="mini-entry mini-notice" data-level="warning" role="status">
              有操作等待确认。
              <button
                type="button"
                className="mini-approve"
                onClick={onExpandForApproval ?? onExpandPanel}
              >
                去审批
              </button>
            </div>
          ) : null}
          {error ? (
            <div className="mini-entry mini-notice" data-level="error" role="alert">
              {error}
            </div>
          ) : null}
        </div>
      </div>
      {running && (queuedCount ?? 0) > 0 ? (
        <div
          className="mini-queued"
          role="status"
          style={{
            left: currentPosition.left + 12,
            bottom: currentPosition.bottom + composerHeight - 1,
          }}
        >
          <span className="mini-queued-dot" aria-hidden="true" />
          <span className="mini-queued-count">排队中 · {queuedCount} 条</span>
        </div>
      ) : null}
      <div
        ref={composerRef}
        className="mini-composer"
        data-locked={stop.open || undefined}
        data-multiline={multilineVisual || undefined}
        style={{ left: currentPosition.left, bottom: currentPosition.bottom, transform: "none" }}
      >
        {stop.open ? (
          <StopConfirmBar
            inputRef={inputRef}
            onCancel={stop.cancel}
            onConfirm={() => void stop.confirm()}
          />
        ) : null}
        <div className="mini-input-row" data-scrolled={inputScrolled || undefined}>
          {providerNotConfigured ? (
            <span className="mini-provider-prompt">{PROVIDER_ONBOARDING_TITLE}</span>
          ) : (
            <textarea
              readOnly={stop.open}
              ref={inputRef}
              className="mini-input"
              aria-label="给 Agent 的指令"
              rows={1}
              value={draft}
              placeholder={running ? "补充指令，任务完成后发送" : "让 Agent 帮你操作这个页面…"}
              onScroll={(event) => setInputScrolled(event.currentTarget.scrollTop > 0)}
              onChange={(event) => onDraftChange(event.currentTarget.value)}
              onKeyDown={(event) => {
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
        </div>
        <div className="mini-toolbar">
          <button
            type="button"
            className="mini-collapse"
            aria-label={expanded ? "折叠答案区" : "展开答案区"}
            aria-expanded={expanded}
            onClick={toggleExpanded}
          >
            {expanded ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
            <span
              className="mini-collapse-dot"
              data-testid="mini-collapse-dot"
              data-level={approvalPending ? "warning" : undefined}
              hidden={!unseen && !approvalPending}
            />
          </button>
          <button
            type="button"
            className="mini-drag"
            aria-label="拖动迷你助手"
            aria-description="双击复位，方向键微调"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              setDragging(true);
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
              setDragging(false);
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
              setDragging(false);
              setDragPosition(null);
            }}
            onDoubleClick={() => {
              setDragPosition(null);
              onPositionChange?.(null);
            }}
            onKeyDown={(event) => {
              const step = event.shiftKey ? DRAG_KEY_LARGE_STEP : DRAG_KEY_STEP;
              const moves: Record<string, { left: number; bottom: number }> = {
                ArrowLeft: { left: -step, bottom: 0 },
                ArrowRight: { left: step, bottom: 0 },
                ArrowUp: { left: 0, bottom: step },
                ArrowDown: { left: 0, bottom: -step },
              };
              const delta = moves[event.key];
              if (!delta) return;
              event.preventDefault();
              event.stopPropagation();
              applyKeyNudge(delta);
            }}
          >
            <svg
              className="mini-grip"
              viewBox="0 0 10 16"
              width={10}
              height={16}
              aria-hidden="true"
              focusable="false"
            >
              {[2, 6, 10, 14].map((y) =>
                [3, 7].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r={1.2} />),
              )}
            </svg>
          </button>
          <span className="mini-toolbar-spacer" />
          <span className="mini-multiline-hint">Shift+Enter 换行</span>
          {providerNotConfigured ? (
            <button type="button" className="mini-connect" onClick={onConnectModel}>
              {PROVIDER_ONBOARDING_ACTION}
            </button>
          ) : null}
          <button
            type="button"
            className="mini-action"
            aria-label="设置"
            onClick={() => onOpenSettings?.()}
          >
            <Settings2 size={15} />
          </button>
          {onMaximizePanel ? (
            <button
              type="button"
              className="mini-action mini-maximize"
              aria-label="展开为窗口"
              onClick={onMaximizePanel}
            >
              <Maximize2 size={14} />
            </button>
          ) : null}
          <button
            type="button"
            className={`mini-action mini-send${running ? " mini-stop" : ""}`}
            aria-label={running ? "停止任务" : "发送指令"}
            disabled={running ? stopping || stop.open : !draft.trim() || stop.open}
            onClick={running ? stop.request : onSubmit}
          >
            {running ? (
              <Square size={14} fill="currentColor" strokeWidth={0} />
            ) : (
              <ArrowUp size={16} />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
