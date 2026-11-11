import type {
  ConversationActivityPhase,
  ConversationDraft,
  ConversationId,
  RunMode,
} from "@web-assist/contracts";
import { ArrowUp, Clock, LoaderCircle, Telescope, Zap } from "lucide-react";

/** R11: 发送键统一为向上箭头，设计稿的 ↑。 */
function ArrowUpIcon() {
  return <ArrowUp strokeWidth={2} size={16} aria-hidden="true" />;
}

import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { subscribeIsolatedPaste } from "../../content/ui-input-isolation";
import type { StoredArtifact } from "../../platform/storage/database";
import { isDeepResearchRequest } from "../agent/research-mode";
import type { ResolvedArtifact } from "../artifacts/service";
import { AttachmentTray, clipboardAttachmentFiles } from "./AttachmentTray";
import { ConversationPermission, type ConversationPermissionProps } from "./ConversationPermission";
import type { ConversationDraftController } from "./draft-controller";
import { resizeComposerTextarea } from "./resize-composer-textarea";
import { StopConfirmBar, useStopConfirmation } from "./StopConfirmBar";
import { expandComposerSlashPrompt, parseComposerSlashCommand } from "./slash-commands";
import { useSlashCommandAutocomplete } from "./use-slash-command-autocomplete";
import { WebAssistIcon } from "./WebAssistIcon";

export interface ComposerProps {
  onPreviewAttachment?: ((id: string) => void) | undefined;
  onLoadArtifact?: ((id: string) => Promise<ResolvedArtifact>) | undefined;
  permission?: ConversationPermissionProps | undefined;
  running?: boolean;
  stopping?: boolean;
  activityPhase?: ConversationActivityPhase | undefined;
  disabled?: boolean;
  conversationId: ConversationId;
  draft: ConversationDraft;
  attachments: readonly StoredArtifact[];
  draftController: ConversationDraftController;
  onSend(draft: ConversationDraft): Promise<boolean | undefined> | boolean | undefined;
  onQueue?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
  onSteer?: ((message: string) => Promise<boolean | undefined> | boolean | undefined) | undefined;
  onAutoSteerPrompt?: (command: {
    kind: "get" | "clear" | "set";
    prompt?: string;
  }) => Promise<boolean | undefined> | boolean | undefined;
  onModel?: (command: {
    kind: "get" | "clear" | "set";
    model?: string;
  }) => Promise<boolean | undefined> | boolean | undefined;
  onNewConversation?: (() => void) | undefined;
  onCompact?: ((mode?: "normal" | "super") => Promise<void> | void) | undefined;
  onStop?: (() => void) | undefined;
  stopRequest?: number;
  compacting?: boolean;
  historyMessageCount?: number | undefined;
  onCommandHelp?: (() => void) | undefined;
  onExport?: ((format: "json" | "markdown" | "html") => void) | undefined;
  /** R11: 侧栏作用域，控制紧凑布局和运行时发送方式分段。 */
  variant?: "page" | "sidepanel" | undefined;
  researchArmed?: boolean | undefined;
  onResearchArmedChange?: ((armed: boolean) => void) | undefined;
}

export function Composer({ ...props }: ComposerProps) {
  return <ComposerSession key={props.conversationId} {...props} />;
}

function ComposerSession({
  onPreviewAttachment,
  onLoadArtifact,
  permission,
  running = false,
  stopping = false,
  activityPhase,
  disabled = false,
  conversationId,
  draft,
  attachments,
  draftController,
  onSend,
  onQueue,
  onSteer,
  onAutoSteerPrompt,
  onModel,
  onNewConversation,
  onCompact,
  onStop,
  stopRequest = 0,
  compacting = false,
  historyMessageCount = 3,
  onCommandHelp,
  onExport,
  variant = "page",
  researchArmed: controlledResearchArmed,
  onResearchArmedChange,
}: ComposerProps) {
  const [permissionSaving, setPermissionSaving] = useState(false);
  const [internalMode, setInternalMode] = useState<RunMode | undefined>(undefined);
  const activePermission = permission ?? {
    mode: internalMode,
    onChange: async (mode) => {
      setInternalMode(mode);
    },
  };
  const [attachmentError, setAttachmentError] = useState<string>();
  const [pendingAttachments, setPendingAttachments] = useState(0);
  const [localResearchArmed, setLocalResearchArmed] = useState(false);
  const researchArmed = controlledResearchArmed ?? localResearchArmed;
  const setResearchArmed = (update: boolean | ((current: boolean) => boolean)) => {
    const next = typeof update === "function" ? update(researchArmed) : update;
    if (onResearchArmedChange) onResearchArmedChange(next);
    else setLocalResearchArmed(next);
  };
  const fileInput = useRef<HTMLInputElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const stop = useStopConfirmation({
    running: !disabled && (running || activityPhase === "steering" || activityPhase === "approval"),
    inputRef: composerInput,
    onConfirm: async () => {
      const text = composerInput.current?.value ?? draft.text;
      if (parseComposerSlashCommand(text)?.command.action === "stop")
        await draftController.clearCommand(conversationId, text.trim());
      onStop?.();
    },
  });
  const lastStopRequest = useRef(stopRequest);
  useEffect(() => {
    if (stopRequest === lastStopRequest.current) return;
    lastStopRequest.current = stopRequest;
    stop.request();
  }, [stopRequest, stop.request]);
  const hasText = Boolean(draft.text.trim());
  const autoSteering = activityPhase === "steering";
  const taskState = stopping
    ? "stopping"
    : activityPhase === "approval"
      ? "approval"
      : running
        ? "running"
        : autoSteering
          ? "steering"
          : "idle";
  const [sendMode, setSendMode] = useState<"queue" | "steer">("queue");
  useEffect(() => {
    if (!running) setSendMode("queue");
  }, [running]);
  const locked = stopping || taskState === "approval" || stop.open || compacting;
  const active = running || autoSteering || stopping || taskState === "approval";
  // Sidepanel run controls stay stable while the user types; an empty send has no action.
  const showSendModeSegment = active && !autoSteering && (variant !== "sidepanel" || !locked);
  const reserveSidepanelModeSegment = variant === "sidepanel" && active && !showSendModeSegment;
  const steerMode = autoSteering || (running && sendMode === "steer");
  const sendLabel = active ? (steerMode ? "插话" : "排队") : "发送指令";
  const steerShortcut = /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⌘+Enter 插话"
    : "Ctrl+Enter 插话";
  const stopVisible =
    onStop !== undefined && (running || autoSteering || taskState === "approval" || stopping);
  const sendButtonVisible = !locked && (!active || hasText || autoSteering);
  const reserveSidepanelSendButton =
    variant === "sidepanel" && active && locked && !sendButtonVisible;
  // WA-023: an empty send does nothing, so it must not look actionable.
  const canSubmit = hasText || attachments.length > 0;
  // Only the text changes the required height; width changes are owned by the observer below.
  // Without a dependency list this forced a synchronous layout on every render.
  // biome-ignore lint/correctness/useExhaustiveDependencies: draft.text is the trigger, not a read.
  useLayoutEffect(() => {
    const input = composerInput.current;
    if (input) resizeComposerTextarea(input);
  }, [draft.text]);
  useLayoutEffect(() => {
    if (variant !== "page") return;
    const toolbar = composerInput.current
      ?.closest<HTMLElement>(".wa-composer")
      ?.querySelector<HTMLElement>(".wa-composer-toolbar");
    if (!toolbar || typeof ResizeObserver === "undefined") return;
    const updateResearchLabel = () => {
      if (toolbar.getBoundingClientRect().width < 300) toolbar.dataset.researchCompact = "true";
      else delete toolbar.dataset.researchCompact;
    };
    updateResearchLabel();
    const observer = new ResizeObserver(updateResearchLabel);
    observer.observe(toolbar);
    return () => {
      observer.disconnect();
      delete toolbar.dataset.researchCompact;
    };
  }, [variant]);
  useEffect(() => {
    const input = composerInput.current;
    if (!input || typeof ResizeObserver === "undefined") return;
    let observedWidth = input.getBoundingClientRect().width;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width;
      if (width === undefined || width === observedWidth) return;
      observedWidth = width;
      resizeComposerTextarea(input);
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, []);
  const autocomplete = useSlashCommandAutocomplete(
    draft.text,
    (command, name, execute) => {
      const suffix = draft.text.replace(/^\/[a-z0-9-]*/iu, "");
      const completed = `${name}${suffix}`;
      if (execute) {
        if (command.action === "stop" && draft.text.trim() !== completed.trim()) {
          void draftController
            .setText(conversationId, completed)
            .then(() => submit(completed))
            .catch((error: unknown) =>
              setAttachmentError(error instanceof Error ? error.message : "无法保存草稿"),
            );
          return;
        }
        submit(completed);
        return;
      }
      const value = `${name}${suffix || " "}`;
      void draftController.setText(conversationId, value);
    },
    { running, inputRef: composerInput, disabled: locked },
  );
  const submit = (liveText?: string, forceSteer = false) => {
    const message =
      (liveText ?? draft.text).trim() || (attachments.length > 0 ? "请分析这些附件" : "");
    if (!message || disabled || locked || pendingAttachments > 0 || permissionSaving) return;
    if (running && attachments.length > 0) {
      setAttachmentError("带附件的消息请等待当前运行结束");
      return;
    }
    const parsed = parseComposerSlashCommand(message);
    if (parsed && !parsed.command.acceptsArgs && parsed.args) {
      setAttachmentError(`${parsed.command.name} 不接受参数`);
      return;
    }
    if (parsed?.command.action === "help") {
      onCommandHelp?.();
      setAttachmentError(undefined);
      void draftController.setText(conversationId, "");
      return;
    }
    if (parsed?.command.action === "new") {
      if (attachments.length > 0) {
        setAttachmentError("请先发送或移除待发送附件，再新建会话");
        return;
      }
      void draftController.setText(conversationId, "");
      if (!onNewConversation) setAttachmentError("当前无法新建会话");
      else onNewConversation();
      return;
    }
    if (parsed?.command.action === "attach") {
      void draftController.setText(conversationId, "");
      if (fileInput.current) fileInput.current.click();
      else setAttachmentError("当前无法选择附件");
      return;
    }
    if (parsed?.command.action === "stop") {
      if (!running || !onStop) {
        setAttachmentError("当前没有正在运行的任务");
        return;
      }
      stop.request();
      return;
    }
    if (parsed?.command.action === "compact") {
      if (historyMessageCount < 3 && !onCompact) {
        setAttachmentError("当前历史无需压缩");
        return;
      }
      if (running || !onCompact) {
        setAttachmentError(running ? "请等待当前任务结束后再压缩会话" : "当前无法压缩会话");
        return;
      }
      void draftController.setText(conversationId, "");
      onCompact(parsed.command.name === "/super-compact" ? "super" : "normal");
      return;
    }
    if (parsed?.command.action === "export") {
      const format = (parsed.args.toLowerCase() || "json") as string;
      if (!["json", "markdown", "md", "html"].includes(format)) {
        setAttachmentError("格式无效。请使用 /export json、/export markdown 或 /export html");
        return;
      }
      if (!onExport) {
        setAttachmentError("当前无法导出会话");
        return;
      }
      onExport(format === "md" ? "markdown" : (format as "json" | "markdown" | "html"));
      void draftController.setText(conversationId, "");
      setAttachmentError(undefined);
      return;
    }
    if (parsed?.command.action === "model") {
      if (!onModel) {
        setAttachmentError("请先打开一个 Agent 会话，再设置模型");
        return;
      }
      const command =
        parsed.args.toLowerCase() === "--clear"
          ? { kind: "clear" as const }
          : parsed.args
            ? { kind: "set" as const, model: parsed.args }
            : { kind: "get" as const };
      void Promise.resolve(onModel(command))
        .then((accepted) => {
          if (accepted !== false) void draftController.clearCommand(conversationId, message);
        })
        .catch((error: unknown) =>
          setAttachmentError(error instanceof Error ? error.message : "无法更新会话模型"),
        );
      return;
    }
    if (parsed?.command.action === "auto-steering-prompt" && onAutoSteerPrompt) {
      const argument = parsed.args;
      const command =
        argument.toLowerCase() === "--clear"
          ? { kind: "clear" as const }
          : argument
            ? { kind: "set" as const, prompt: argument }
            : { kind: "get" as const };
      void Promise.resolve(onAutoSteerPrompt(command))
        .then((accepted) => {
          if (accepted !== false) void draftController.setText(conversationId, "");
        })
        .catch((error: unknown) =>
          setAttachmentError(
            error instanceof Error ? error.message : "无法更新 Auto Steering 规则",
          ),
        );
      return;
    }
    if (parsed?.command.action === "auto-steering-prompt") {
      setAttachmentError("请先启动一个 Agent 会话，再设置 Auto Steering 规则");
      return;
    }
    if (parsed?.command.action === "research" && !parsed.args) {
      setAttachmentError("深度研究需要一个研究主题，例如：/research 比较浏览器 Agent 架构");
      return;
    }
    const prompt = expandComposerSlashPrompt(message);
    if (!prompt) {
      setAttachmentError("深度研究需要一个研究主题，例如：/research 比较浏览器 Agent 架构");
      return;
    }
    void (async () => {
      const researchMessage =
        researchArmed || parsed?.command.action === "research" || isDeepResearchRequest(prompt);
      const researchPrompt =
        researchMessage && !isDeepResearchRequest(prompt) ? `/research ${prompt}` : prompt;
      const prepared = (await draftController.prepareSubmission(conversationId, researchPrompt))
        .draft;
      const accepted = await (forceSteer || steerMode
        ? onSteer?.(researchPrompt)
        : running
          ? onQueue?.(researchPrompt)
          : onSend(prepared));
      if (accepted === false) return;
      setResearchArmed(false);
      if (running || autoSteering) await draftController.setText(conversationId, "");
      setAttachmentError(undefined);
      if (fileInput.current) fileInput.current.value = "";
    })().catch((error: unknown) =>
      setAttachmentError(error instanceof Error ? error.message : "无法更新草稿"),
    );
  };
  const addFiles = useCallback(
    (files: readonly File[]) => {
      if (active) {
        setAttachmentError("带附件的消息请等待当前运行结束");
        return;
      }
      setPendingAttachments((count) => count + 1);
      void draftController
        .addFiles(conversationId, files)
        .then((view) => setAttachmentError(view.attachmentWarnings?.join("；")))
        .catch((error: unknown) =>
          setAttachmentError(error instanceof Error ? error.message : "无法添加附件"),
        )
        .finally(() => setPendingAttachments((count) => count - 1));
    },
    [conversationId, draftController, active],
  );
  /**
   * The draft round-trips through the background (slower from the side panel), so Enter right
   * after typing/pasting could see a stale or empty draft. Send what is actually in the box.
   */
  useEffect(() => {
    const input = composerInput.current;
    if (!input) return;
    return subscribeIsolatedPaste(input, (clipboardData) => {
      const files = clipboardAttachmentFiles(clipboardData);
      if (files.length === 0) return false;
      addFiles(files);
      return true;
    });
  }, [addFiles]);
  const submitLive = (forceSteer = false) => {
    const live = composerInput.current?.value;
    if (live === undefined || live === draft.text) {
      submit(undefined, forceSteer);
      return;
    }
    void draftController
      .setText(conversationId, live)
      .catch(() => undefined)
      .then(() => submit(live, forceSteer));
  };
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    submitLive();
  };
  const stopButton = stopVisible ? (
    <button
      type="button"
      className="wa-composer-stop"
      aria-label="停止任务"
      data-tip="停止任务"
      disabled={stopping || disabled || stop.open}
      onClick={stop.request}
    >
      {stopping ? (
        <LoaderCircle strokeWidth={1.75} size={14} aria-hidden="true" />
      ) : (
        <span aria-hidden="true" />
      )}
    </button>
  ) : null;
  const sendButton =
    sendButtonVisible || reserveSidepanelSendButton ? (
      <button
        className={`wa-send-button${reserveSidepanelSendButton ? " is-reserved" : ""}`}
        type="submit"
        aria-label={sendLabel}
        data-tip={sendLabel}
        aria-hidden={reserveSidepanelSendButton || undefined}
        tabIndex={reserveSidepanelSendButton ? -1 : undefined}
        disabled={
          reserveSidepanelSendButton ||
          permissionSaving ||
          disabled ||
          pendingAttachments > 0 ||
          !canSubmit ||
          (active && attachments.length > 0)
        }
      >
        {steerMode ? <Zap strokeWidth={1.6} size={16} aria-hidden="true" /> : <ArrowUpIcon />}
      </button>
    ) : null;
  const steerNow = () => {
    if (attachments.length > 0) {
      setAttachmentError("带附件的消息请等待当前运行结束");
      return;
    }
    submit(composerInput.current?.value, true);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      autocomplete.composing
    )
      return;
    autocomplete.onKeyDown(event);
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      setAttachmentError(undefined);
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (running && (event.ctrlKey || event.metaKey)) {
      if (attachments.length > 0) {
        setAttachmentError("带附件的消息请等待当前运行结束");
        return;
      }
      if (parseComposerSlashCommand(composerInput.current?.value ?? "")) submitLive(true);
      else steerNow();
      return;
    }
    submitLive();
  };

  return (
    <form
      className={`wa-composer${active ? " is-active" : ""}`}
      data-task-state={taskState}
      data-locked={stop.open || undefined}
      onSubmit={handleSubmit}
    >
      {attachmentError ? <p className="wa-attachment-error">{attachmentError}</p> : null}
      {autocomplete.menu}
      {stop.open ? (
        <StopConfirmBar
          inputRef={composerInput}
          onCancel={stop.cancel}
          onConfirm={() =>
            void stop
              .confirm()
              .catch((error: unknown) =>
                setAttachmentError(error instanceof Error ? error.message : "无法停止任务"),
              )
          }
        />
      ) : null}
      <label className="wa-sr-only" htmlFor="wa-agent-composer">
        {running ? "给 Agent 的补充指令" : "给 Agent 的指令"}
      </label>
      <div className="wa-composer-card">
        <AttachmentTray
          onPreview={onPreviewAttachment}
          onLoad={onLoadArtifact}
          artifacts={attachments}
          onRemove={(artifactId) =>
            void draftController
              .removeAttachment(conversationId, artifactId)
              .catch((error: unknown) =>
                setAttachmentError(error instanceof Error ? error.message : "无法移除附件"),
              )
          }
        />
        <div className="wa-composer-input-wrap">
          {autocomplete.ghost}
          <textarea
            {...autocomplete.inputProps}
            ref={composerInput}
            id="wa-agent-composer"
            aria-label={running ? "给 Agent 的补充指令" : "给 Agent 的指令"}
            disabled={disabled || permissionSaving}
            readOnly={stop.open || compacting}
            placeholder={
              compacting
                ? "压缩完成后可继续对话"
                : stopping
                  ? "正在停止，可先输入下一条"
                  : variant === "sidepanel" && active
                    ? "继续补充指令"
                    : taskState === "approval"
                      ? "先处理上方确认"
                      : active
                        ? steerMode
                          ? "补充指令，按所选方式发送"
                          : variant === "sidepanel"
                            ? "继续补充指令"
                            : "补充指令，任务完成后发送"
                        : variant === "sidepanel"
                          ? "询问当前页面，或输入 / 使用命令"
                          : "告诉我你想在这页面上做什么…"
            }
            rows={1}
            value={draft.text}
            onChange={(event) =>
              void draftController
                .setText(conversationId, event.currentTarget.value)
                .catch((error: unknown) =>
                  setAttachmentError(error instanceof Error ? error.message : "无法保存草稿"),
                )
            }
            onKeyDown={handleKeyDown}
            onPaste={(event) => {
              const files = clipboardAttachmentFiles(event.clipboardData);
              if (files.length === 0) return;
              event.preventDefault();
              addFiles(files);
            }}
          />
        </div>
        <div className="wa-composer-toolbar">
          <fieldset className="wa-composer-actions">
            <legend className="wa-sr-only">消息发送选项</legend>
            <label className="wa-icon-button wa-attach-button" data-tip="添加附件">
              <WebAssistIcon name="paperclip" aria-hidden="true" />
              <input
                ref={fileInput}
                type="file"
                multiple
                aria-label="添加附件"
                onChange={(event) => {
                  addFiles([...(event.currentTarget.files ?? [])]);
                }}
              />
            </label>
            <button
              type="button"
              className={`wa-deep-research-toggle${researchArmed ? " is-armed" : ""}`}
              aria-label="单次深度调研"
              aria-pressed={researchArmed}
              data-tip={
                researchArmed
                  ? "取消单次深度调研"
                  : "开启后仅应用于下一条成功提交的消息；不会自动判断或触发"
              }
              onClick={() => setResearchArmed((armed) => !armed)}
            >
              <Telescope strokeWidth={1.75} aria-hidden="true" size={15} />
              <span className="wa-r9-tool-label">深度调研</span>
            </button>
          </fieldset>
          <div className={`wa-composer-permission${active ? " is-running" : ""}`}>
            <ConversationPermission
              {...activePermission}
              disabled={activePermission.disabled || active || activityPhase === "compacting"}
              onSaving={setPermissionSaving}
            />
          </div>
          <div className="wa-composer-toolbar-spacer" aria-hidden="true" />
          {active && variant !== "sidepanel" && !autoSteering ? (
            <div
              className="wa-send-mode"
              role="radiogroup"
              aria-label="运行中发送方式"
              aria-disabled={locked}
              {...(showSendModeSegment ? {} : { hidden: true })}
            >
              {(["queue", "steer"] as const).map((mode) => (
                // biome-ignore lint/a11y/useSemanticElements: Explicit ARIA radio buttons match the segmented-control design and roving focus.
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={sendMode === mode}
                  tabIndex={sendMode === mode ? 0 : -1}
                  disabled={locked || disabled}
                  className={mode === "steer" ? "is-steer" : undefined}
                  data-tip={mode === "steer" ? steerShortcut : undefined}
                  onClick={() => setSendMode(mode)}
                  onKeyDown={(event) => {
                    if (
                      event.nativeEvent.isComposing ||
                      !["ArrowLeft", "ArrowRight"].includes(event.key)
                    )
                      return;
                    event.preventDefault();
                    const next = sendMode === "queue" ? "steer" : "queue";
                    setSendMode(next);
                    event.currentTarget.parentElement
                      ?.querySelectorAll<HTMLButtonElement>("button")
                      [next === "queue" ? 0 : 1]?.focus();
                  }}
                >
                  <span className="wa-send-mode-visual">
                    {mode === "queue" ? (
                      <Clock strokeWidth={1.75} size={12} aria-hidden="true" />
                    ) : (
                      <Zap strokeWidth={1.75} size={12} aria-hidden="true" />
                    )}
                    {mode === "queue" ? "排队" : "插话"}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          {variant === "sidepanel" && (showSendModeSegment || reserveSidepanelModeSegment) ? (
            <div
              className={`wa-r11-queue-mode${reserveSidepanelModeSegment ? " is-reserved" : ""}`}
              role="radiogroup"
              aria-label="运行中发送方式"
              aria-hidden={reserveSidepanelModeSegment || undefined}
            >
              {(["queue", "steer"] as const).map((mode) => (
                // biome-ignore lint/a11y/useSemanticElements: Radio buttons share the existing keyboard send mode state.
                <button
                  type="button"
                  role="radio"
                  key={mode}
                  aria-checked={sendMode === mode}
                  tabIndex={!reserveSidepanelModeSegment && sendMode === mode ? 0 : -1}
                  onKeyDown={(event) => {
                    if (
                      !event.nativeEvent.isComposing &&
                      ["ArrowLeft", "ArrowRight"].includes(event.key)
                    ) {
                      event.preventDefault();
                      const next = sendMode === "queue" ? "steer" : "queue";
                      setSendMode(next);
                      event.currentTarget.parentElement
                        ?.querySelectorAll<HTMLButtonElement>("button")
                        [next === "queue" ? 0 : 1]?.focus();
                    }
                  }}
                  onClick={() => setSendMode(mode)}
                  disabled={reserveSidepanelModeSegment || locked || disabled}
                >
                  {mode === "queue" ? "排队" : "插话"}
                </button>
              ))}
            </div>
          ) : null}
          {variant === "sidepanel" && showSendModeSegment ? (
            <button
              type="button"
              className="wa-r11-queue-mode-compact"
              aria-label="插话模式"
              aria-pressed={sendMode === "steer"}
              data-tip={sendMode === "queue" ? "当前排队，切换到插话" : "当前插话，切换到排队"}
              onClick={() => setSendMode((mode) => (mode === "queue" ? "steer" : "queue"))}
              onKeyDown={(event) => {
                if (
                  !event.nativeEvent.isComposing &&
                  ["ArrowLeft", "ArrowRight"].includes(event.key)
                ) {
                  event.preventDefault();
                  setSendMode(event.key === "ArrowRight" ? "steer" : "queue");
                }
              }}
            >
              {sendMode === "queue" ? "排队" : "插话"}
            </button>
          ) : null}
          {variant === "sidepanel" ? (
            <>
              {sendButton}
              {stopButton}
            </>
          ) : (
            <>
              {stopButton}
              {sendButton}
            </>
          )}
        </div>
      </div>
      <div className="wa-composer-hint">
        {stopping
          ? "停止后排队项保留，可继续发送或删除"
          : taskState === "approval"
            ? "—"
            : running
              ? "↵ 按所选方式发送 · ⇧↵ 换行"
              : steerMode
                ? "↵ 发送 · ⇧↵ 换行"
                : "↵ 发送 · ⇧↵ 换行"}
      </div>
    </form>
  );
}
