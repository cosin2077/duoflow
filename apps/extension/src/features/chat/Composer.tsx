import type {
  ConversationActivityPhase,
  ConversationDraft,
  ConversationId,
  RunMode,
} from "@web-assist/contracts";
import { Square, Telescope } from "lucide-react";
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
import { AttachmentTray, clipboardAttachmentFiles } from "./AttachmentTray";
import { ConversationPermission, type ConversationPermissionProps } from "./ConversationPermission";
import type { ConversationDraftController } from "./draft-controller";
import { resizeComposerTextarea } from "./resize-composer-textarea";
import { expandComposerSlashPrompt, parseComposerSlashCommand } from "./slash-commands";
import { useSlashCommandAutocomplete } from "./use-slash-command-autocomplete";
import { WebAssistIcon } from "./WebAssistIcon";

export interface ComposerProps {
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
  onCompact?: ((mode?: "normal" | "super") => void) | undefined;
  onStop?: (() => void) | undefined;
}

export function Composer({ ...props }: ComposerProps) {
  return <ComposerSession key={props.conversationId} {...props} />;
}

function ComposerSession({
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
  const [researchArmed, setResearchArmed] = useState(false);
  const [showCommandHelp, setShowCommandHelp] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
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
  const runningLabel = taskState === "approval" ? "等待确认" : "任务运行中";
  const statusOnly =
    stopping || ((running || taskState === "approval") && (!hasText || attachments.length > 0));
  // Round 4: the running status is plain text plus a separate stop icon. One big button that
  // looked like a status but stopped the task on click was the actual UX-015 complaint. Without
  // a stop handler there is nothing to separate, so the disabled status button stays.
  const statusWithStop =
    statusOnly &&
    !stopping &&
    running &&
    !autoSteering &&
    taskState !== "approval" &&
    onStop !== undefined;
  // WA-023: an empty send does nothing, so it must not look actionable.
  const canSubmit = hasText || attachments.length > 0;
  useLayoutEffect(() => {
    const input = composerInput.current;
    if (input) resizeComposerTextarea(input);
  });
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
  const autocomplete = useSlashCommandAutocomplete(draft.text, (command) => {
    const value = `${command.name}${command.acceptsArgs ? " " : ""}`;
    void draftController.setText(conversationId, value);
    setShowCommandHelp(false);
  });
  const submit = (liveText?: string) => {
    const message =
      (liveText ?? draft.text).trim() || (attachments.length > 0 ? "请分析这些附件" : "");
    if (!message || disabled || pendingAttachments > 0 || permissionSaving) return;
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
      setShowCommandHelp(true);
      setAttachmentError(undefined);
      void draftController.setText(conversationId, "");
      return;
    }
    if (parsed?.command.action === "new") {
      setShowCommandHelp(false);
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
      setShowCommandHelp(false);
      void draftController.setText(conversationId, "");
      if (fileInput.current) fileInput.current.click();
      else setAttachmentError("当前无法选择附件");
      return;
    }
    if (parsed?.command.action === "stop") {
      setShowCommandHelp(false);
      if (!running || !onStop) {
        setAttachmentError("当前没有正在运行的任务");
        return;
      }
      void draftController.setText(conversationId, "");
      onStop();
      return;
    }
    if (parsed?.command.action === "compact") {
      setShowCommandHelp(false);
      if (running || !onCompact) {
        setAttachmentError(running ? "请等待当前任务结束后再压缩会话" : "当前无法压缩会话");
        return;
      }
      void draftController.setText(conversationId, "");
      onCompact(parsed.command.name === "/super-compact" ? "super" : "normal");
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
      void Promise.resolve(onAutoSteerPrompt(command)).then((accepted) => {
        if (accepted !== false) void draftController.setText(conversationId, "");
      });
      return;
    }
    if (parsed?.command.action === "auto-steering-prompt") {
      setAttachmentError("请先启动一个 Agent 会话，再设置 Auto Steering 规则");
      return;
    }
    const prompt = expandComposerSlashPrompt(message);
    if (!prompt) {
      setAttachmentError("深度研究需要一个研究主题，例如：/research 比较浏览器 Agent 架构");
      return;
    }
    if (prompt !== message) setShowCommandHelp(false);
    void (async () => {
      const researchMessage =
        researchArmed || parsed?.command.action === "research" || isDeepResearchRequest(prompt);
      const researchPrompt =
        researchMessage && !isDeepResearchRequest(prompt) ? `/research ${prompt}` : prompt;
      const prepared = (await draftController.prepareSubmission(conversationId, researchPrompt))
        .draft;
      const accepted = await (autoSteering && !researchMessage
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
      setPendingAttachments((count) => count + 1);
      void draftController
        .addFiles(conversationId, files)
        .then((view) => setAttachmentError(view.attachmentWarnings?.join("；")))
        .catch((error: unknown) =>
          setAttachmentError(error instanceof Error ? error.message : "无法添加附件"),
        )
        .finally(() => setPendingAttachments((count) => count - 1));
    },
    [conversationId, draftController],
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
  const submitLive = () => {
    const live = composerInput.current?.value;
    if (live === undefined || live === draft.text) {
      submit();
      return;
    }
    void draftController
      .setText(conversationId, live)
      .catch(() => undefined)
      .then(() => submit(live));
  };
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    submitLive();
  };
  const steerNow = () => {
    const message = (composerInput.current?.value ?? draft.text).trim();
    if (!message || disabled || pendingAttachments > 0 || !onSteer) return;
    if (parseComposerSlashCommand(message) || isDeepResearchRequest(message)) {
      submit();
      return;
    }
    void (async () => {
      await draftController.prepareSubmission(conversationId, message);
      const accepted = await onSteer(message);
      if (accepted === false) return;
      await draftController.setText(conversationId, "");
      setAttachmentError(undefined);
    })().catch((error: unknown) =>
      setAttachmentError(error instanceof Error ? error.message : "无法立即调整方向"),
    );
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    autocomplete.onKeyDown(event);
    if (event.defaultPrevented) return;
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (running && (event.ctrlKey || event.metaKey)) {
      if (attachments.length > 0) {
        setAttachmentError("带附件的消息请等待当前运行结束");
        return;
      }
      steerNow();
      return;
    }
    submitLive();
  };

  return (
    <form className="wa-composer" onSubmit={handleSubmit}>
      <AttachmentTray
        artifacts={attachments}
        onRemove={(artifactId) =>
          void draftController
            .removeAttachment(conversationId, artifactId)
            .catch((error: unknown) =>
              setAttachmentError(error instanceof Error ? error.message : "无法移除附件"),
            )
        }
      />
      {attachmentError ? <p className="wa-attachment-error">{attachmentError}</p> : null}
      {showCommandHelp ? (
        <div className="wa-command-help" role="status">
          命令：/compact、/super-compact、/auto-steering-prompt、/explain、/research、/summarize、/new、/attach、/stop
        </div>
      ) : null}
      {autocomplete.menu}
      <label className="wa-sr-only" htmlFor="wa-agent-composer">
        {running ? "给 Agent 的补充指令" : "给 Agent 的指令"}
      </label>
      <div className="wa-composer-card">
        <textarea
          ref={composerInput}
          id="wa-agent-composer"
          aria-label={running ? "给 Agent 的补充指令" : "给 Agent 的指令"}
          disabled={disabled || permissionSaving}
          placeholder="告诉我你想在这页面上做什么…"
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
        <div className="wa-composer-toolbar">
          <label className="wa-icon-button wa-attach-button" title="添加附件">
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
          <fieldset className="wa-composer-actions">
            <legend className="wa-sr-only">消息发送选项</legend>
            <button
              type="button"
              className={`wa-deep-research-toggle${researchArmed ? " is-armed" : ""}`}
              aria-label="单次深度调研"
              aria-pressed={researchArmed}
              title={
                researchArmed
                  ? "取消单次深度调研"
                  : "开启后仅应用于下一条成功提交的消息；不会自动判断或触发"
              }
              onClick={() => setResearchArmed((armed) => !armed)}
            >
              <Telescope aria-hidden="true" size={15} />
            </button>
            <ConversationPermission
              {...activePermission}
              disabled={
                activePermission.disabled ||
                running ||
                autoSteering ||
                activityPhase === "compacting"
              }
              onSaving={setPermissionSaving}
            />
            <fieldset className="wa-submit-group" data-task-state={taskState}>
              <legend className="wa-sr-only">任务操作</legend>
              {onStop &&
              !statusWithStop &&
              (running || autoSteering || taskState === "approval") ? (
                <button
                  type="button"
                  className="wa-icon-button wa-stop-button"
                  aria-label={
                    stopping ? "停止中" : autoSteering ? "停止 Auto Steering" : "停止当前任务"
                  }
                  title={
                    stopping ? "正在停止" : autoSteering ? "停止 Auto Steering" : "停止当前任务"
                  }
                  disabled={stopping || disabled}
                  onClick={onStop}
                >
                  <Square aria-hidden="true" size={15} fill="currentColor" strokeWidth={0} />
                </button>
              ) : null}
              {statusWithStop ? (
                <>
                  {/* Same visual slot as before, but plain status text: the stop action is the
                      separate icon button next to it, so a stray click cannot end the task. */}
                  <span className="wa-send-button wa-submit-status" role="status">
                    {runningLabel}
                  </span>
                  {onStop ? (
                    <button
                      className="wa-icon-button wa-stop-button"
                      type="button"
                      aria-label="停止当前任务"
                      title="停止当前任务"
                      disabled={disabled}
                      onClick={onStop}
                    >
                      <Square aria-hidden="true" size={15} fill="currentColor" strokeWidth={0} />
                    </button>
                  ) : null}
                </>
              ) : (
                <>
                  {running &&
                  !autoSteering &&
                  !stopping &&
                  hasText &&
                  attachments.length === 0 &&
                  onSteer ? (
                    <button
                      className="wa-steer-button"
                      type="button"
                      aria-label="立即插话：打断当前步骤并按新指令调整"
                      title="立即插话（Ctrl/⌘+Enter）· 排队则等当前任务结束后再运行"
                      disabled={disabled || pendingAttachments > 0}
                      onClick={steerNow}
                    >
                      插话
                    </button>
                  ) : null}
                  <button
                    className={`wa-send-button${statusOnly ? " wa-submit-status" : ""}`}
                    type="submit"
                    disabled={
                      stopping ||
                      permissionSaving ||
                      disabled ||
                      (!running && pendingAttachments > 0) ||
                      ((running || taskState === "approval") &&
                        (!hasText || attachments.length > 0)) ||
                      (autoSteering && !hasText && attachments.length === 0) ||
                      (!running && !autoSteering && !canSubmit)
                    }
                    aria-label={
                      stopping
                        ? "任务正在停止"
                        : autoSteering
                          ? hasText || attachments.length > 0
                            ? "Auto Steering 运行中，发送新指令"
                            : "自动续跑判断中"
                          : (running || taskState === "approval") &&
                              (!hasText || attachments.length > 0)
                            ? runningLabel
                            : running
                              ? "加入待运行队列"
                              : "发送指令"
                    }
                    title={
                      stopping
                        ? "任务正在停止"
                        : autoSteering
                          ? hasText || attachments.length > 0
                            ? "Auto Steering 运行中，发送新指令"
                            : "自动续跑判断中"
                          : (running || taskState === "approval") &&
                              (!hasText || attachments.length > 0)
                            ? runningLabel
                            : running
                              ? "加入待运行队列"
                              : "发送指令"
                    }
                  >
                    {stopping
                      ? "正在停止"
                      : autoSteering
                        ? hasText || attachments.length > 0
                          ? "调整 ↵"
                          : "判断中"
                        : (running || taskState === "approval") &&
                            (!hasText || attachments.length > 0)
                          ? runningLabel
                          : running && hasText
                            ? "排队 ↵"
                            : "发送"}
                  </button>
                </>
              )}
            </fieldset>
          </fieldset>
        </div>
      </div>
    </form>
  );
}
