import type {
  ArtifactId,
  CanonicalMessage,
  ConversationActivityPhase,
  ConversationDraft,
  ConversationId,
  RunMode,
} from "@duoflow/contracts";
import {
  ArrowUp,
  CornerUpLeft,
  CornerUpRight,
  Globe,
  Image as ImageIcon,
  Link2,
  ListPlus,
  LoaderCircle,
  Quote,
  Radio,
  X,
  Zap,
} from "lucide-react";

/** R11: 发送键统一为向上箭头，设计稿的 ↑。 */
function ArrowUpIcon() {
  return <ArrowUp strokeWidth={2} size={16} aria-hidden="true" />;
}

import { Paperclip } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { subscribeIsolatedPaste } from "../../content/ui-input-isolation";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { StoredArtifact } from "../../platform/storage/database";
import { isDeepResearchRequest } from "../agent/research-mode";
import type { ResolvedArtifact } from "../artifacts/service";
import { AttachmentTray, clipboardAttachmentFiles } from "./AttachmentTray";
import {
  ConversationModelControl,
  type ConversationModelControlProps,
} from "./ConversationModelControl";
import { ConversationPermission, type ConversationPermissionProps } from "./ConversationPermission";
import type { ConversationDraftController } from "./draft-controller";
import { formatErrorSummary } from "./error-presentation";
import { InlineNotice, useInlineNotice } from "./InlineNotice";
import { resizeComposerTextarea } from "./resize-composer-textarea";
import { StopConfirmBar, useStopConfirmation } from "./StopConfirmBar";
import { expandComposerSlashPrompt, parseComposerSlashCommand } from "./slash-commands";
import { useSlashCommandAutocomplete } from "./use-slash-command-autocomplete";

type RelatedPage = { title: string; url: string; text: string };
export interface ComposerContextReference {
  id: string;
  kind: "page" | "selection" | "link" | "image" | "reply";
  label: string;
  text?: string | undefined;
  prefix?: string | undefined;
  suffix?: string | undefined;
  url?: string | undefined;
  sourceTitle?: string | undefined;
  sourceUrl?: string | undefined;
  sourceMessageId?: CanonicalMessage["id"] | undefined;
}
const MAX_RELATED_PAGES = 3;

export interface ComposerProps {
  focusRequest?: number | undefined;
  contextReferences?: readonly ComposerContextReference[] | undefined;
  onRemoveContextReference?: ((id: string) => void) | undefined;
  onListContextTabs?:
    | (() => Promise<Array<{ id: number; title: string; url: string }>>)
    | undefined;
  onReadContextTab?:
    | ((tabId: number) => Promise<{ title: string; url: string; text: string }>)
    | undefined;
  onPreviewAttachment?: ((id: string) => void) | undefined;
  onLoadArtifact?: ((id: string) => Promise<ResolvedArtifact>) | undefined;
  permission?: ConversationPermissionProps | undefined;
  modelControl?: ConversationModelControlProps | undefined;
  running?: boolean;
  stopping?: boolean;
  /** A send was accepted but the run has not reported a status yet (the 0s window). */
  starting?: boolean;
  activityPhase?: ConversationActivityPhase | undefined;
  disabled?: boolean;
  conversationId: ConversationId;
  draft: ConversationDraft;
  attachments: readonly StoredArtifact[];
  draftController: ConversationDraftController;
  onSend(
    draft: ConversationDraft,
    relatedPages?: RelatedPage[],
  ): Promise<boolean | undefined> | boolean | undefined;
  onQueue?:
    | ((
        message: string,
        artifactIds: readonly ArtifactId[],
      ) => Promise<boolean | undefined> | boolean | undefined)
    | undefined;
  onSteer?:
    | ((
        message: string,
        artifactIds: readonly ArtifactId[],
      ) => Promise<boolean | undefined> | boolean | undefined)
    | undefined;
  runningSendMode?: "queue" | "steer";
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
  onToggleLive?: (() => void) | undefined;
  liveStatus?: "idle" | "connecting" | "active" | "stopping" | "error" | undefined;
  liveConfigured?: boolean | undefined;
  liveReadinessReason?: "disabled" | "missing_api_key" | "unsupported_model" | undefined;
  pageUnavailable?: boolean | undefined;
  /** R11: 侧栏作用域，控制紧凑布局和运行时发送方式分段。 */
  variant?: "page" | "sidepanel" | undefined;
}

export function Composer({ ...props }: ComposerProps) {
  return <ComposerSession key={props.conversationId} {...props} />;
}

function ComposerSession({
  focusRequest = 0,
  contextReferences = [],
  onRemoveContextReference,
  onListContextTabs,
  onReadContextTab,
  onPreviewAttachment,
  onLoadArtifact,
  permission,
  modelControl,
  running = false,
  stopping = false,
  starting = false,
  activityPhase,
  disabled = false,
  conversationId,
  draft,
  attachments,
  draftController,
  onSend,
  onQueue,
  onSteer,
  runningSendMode = "queue",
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
  onToggleLive,
  liveStatus = "idle",
  liveConfigured,
  liveReadinessReason,
  pageUnavailable = false,
  variant = "page",
}: ComposerProps) {
  const { t } = useI18n();
  const [permissionSaving, setPermissionSaving] = useState(false);
  const [internalMode, setInternalMode] = useState<RunMode | undefined>(undefined);
  const activePermission = permission ?? {
    mode: internalMode,
    onChange: async (mode) => {
      setInternalMode(mode);
    },
  };
  const [contextTabs, setContextTabs] = useState<Array<{ id: number; title: string; url: string }>>(
    [],
  );
  const [contextOpen, setContextOpen] = useState(false);
  const [contextBusy, setContextBusy] = useState(false);
  const [contextIndex, setContextIndex] = useState(0);
  const [contextPages, setContextPages] = useState<Array<RelatedPage & { id: number }>>([]);
  const contextListId = useId();
  const contextStatusId = useId();
  const [pendingAttachments, setPendingAttachments] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const contextMenu = useRef<HTMLDivElement>(null);
  const contextRequest = useRef(0);
  useEffect(() => {
    const flushNow = () => {
      draftController.flushPending(conversationId);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushNow();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", flushNow);
      window.addEventListener("beforeunload", flushNow);
    }
    return () => {
      flushNow();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", flushNow);
        window.removeEventListener("beforeunload", flushNow);
      }
    };
  }, [conversationId, draftController]);
  useEffect(() => {
    if (focusRequest <= 0 || disabled) return;
    const input = composerInput.current;
    if (!input) return;
    input.focus();
    const end = input.value.length;
    try {
      input.setSelectionRange(end, end);
    } catch {
      // Ignore selection range errors on detached inputs.
    }
  }, [focusRequest, disabled]);
  const closeContextTabs = useCallback(() => {
    contextRequest.current += 1;
    setContextOpen(false);
    setContextBusy(false);
  }, []);
  const openContextTabs = () => {
    if (!onListContextTabs || active || disabled || compacting) return;
    const request = ++contextRequest.current;
    setNotice();
    setContextTabs([]);
    setContextBusy(true);
    setContextOpen(true);
    setContextIndex(0);
    composerInput.current?.focus();
    void onListContextTabs()
      .then((tabs) => {
        if (contextRequest.current === request) setContextTabs(tabs);
      })
      .catch((error: unknown) => {
        if (contextRequest.current !== request) return;
        closeContextTabs();
        setNotice(formatErrorSummary(error, t("composer.listPagesError")));
      })
      .finally(() => {
        if (contextRequest.current === request) setContextBusy(false);
      });
  };
  const selectContextTab = (tab: { id: number; title: string; url: string }) => {
    if (!onReadContextTab || contextBusy) return;
    const alreadyAttached = contextPages.some((page) => page.id === tab.id);
    if (!alreadyAttached && contextPages.length >= MAX_RELATED_PAGES) {
      closeContextTabs();
      setNotice(t("composer.maxPagesLimit", { max: MAX_RELATED_PAGES }), "page-limit");
      return;
    }
    const request = ++contextRequest.current;
    setContextBusy(true);
    void onReadContextTab(tab.id)
      .then((page) => {
        if (contextRequest.current !== request) return;
        if (!alreadyAttached) setContextPages((pages) => [...pages, { id: tab.id, ...page }]);
        closeContextTabs();
        setNotice();
        const current = composerInput.current?.value ?? draft.text;
        if (current.endsWith("@"))
          void draftController.setText(conversationId, current.slice(0, -1));
        composerInput.current?.focus();
      })
      .catch((error: unknown) => {
        if (contextRequest.current !== request) return;
        closeContextTabs();
        setNotice(formatErrorSummary(error, t("composer.readPageError")));
      });
  };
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
  const liveActive = liveStatus === "active";
  const liveConnecting = liveStatus === "connecting";
  const liveStopping = liveStatus === "stopping";
  const liveEngaged = liveActive || liveConnecting || liveStopping;
  const hasText = Boolean(draft.text.trim());
  const autoSteering = activityPhase === "steering";
  /** Between an accepted send and the run's first status the composer still looked idle. */
  const startingRun = starting && !running && !autoSteering && !stopping;
  const taskState =
    stopping || liveStopping
      ? "stopping"
      : activityPhase === "approval"
        ? "approval"
        : running
          ? "running"
          : autoSteering
            ? "steering"
            : startingRun
              ? "starting"
              : "idle";
  // While the accepted send is still starting the run there is nothing to submit against, so the
  // visible running controls stay inert instead of firing a second message or stopping a stale run.
  const locked =
    stopping ||
    liveStopping ||
    liveConnecting ||
    taskState === "approval" ||
    stop.open ||
    compacting ||
    startingRun;
  const active =
    (!liveActive && (running || autoSteering || startingRun)) ||
    stopping ||
    liveStopping ||
    taskState === "approval";
  const {
    notice,
    show: setNotice,
    dismiss: dismissNotice,
  } = useInlineNotice<
    "task-active" | "task-idle" | "page-limit" | "attachments-pending" | "short-history"
  >(conversationId, {
    "task-active": active,
    "task-idle": !running || !onStop,
    "page-limit": contextPages.length >= MAX_RELATED_PAGES,
    "attachments-pending": attachments.length > 0,
    "short-history": historyMessageCount < 3,
  });
  useLayoutEffect(() => {
    if (active || disabled || compacting) closeContextTabs();
  }, [active, disabled, compacting, closeContextTabs]);
  useLayoutEffect(
    () => () => {
      contextRequest.current += 1;
    },
    [],
  );
  useEffect(() => {
    if (!contextOpen) return;
    const insideMenu = (event: Event) => {
      const path = event.composedPath();
      return [contextMenu.current, composerInput.current].some(
        (node) => node && path.includes(node),
      );
    };
    const dismissOutside = (event: Event) => {
      if (!insideMenu(event)) closeContextTabs();
    };
    const dismissEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      closeContextTabs();
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    document.addEventListener("keydown", dismissEscape, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
      document.removeEventListener("keydown", dismissEscape, true);
    };
  }, [contextOpen, closeContextTabs]);
  // Sidepanel run controls stay stable while the user types; an empty send has no action.
  const steerMode = autoSteering || (running && runningSendMode === "steer");
  const sendLabel = active
    ? steerMode
      ? t("composer.steer")
      : t("composer.queue")
    : t("chat.sendCommand");
  /**
   * One primary control expresses the next send. While a run is active and the composer has
   * content, the button previews the delivery mode with its icon — 排队（ListPlus）or 插话
   *（CornerUpRight）— and holding Ctrl/⌘ flips to the alternate mode in place, matching the
   * Ctrl/⌘+Enter shortcut. The separate idle stop button only exists while there is nothing
   * to send; stopping stays reachable through the status bar and /stop meanwhile.
   */
  const [modifierHeld, setModifierHeld] = useState(false);
  useEffect(() => {
    if (!active) {
      setModifierHeld(false);
      return;
    }
    const isModifier = (event: globalThis.KeyboardEvent) => event.ctrlKey || event.metaKey;
    const down = (event: globalThis.KeyboardEvent) => {
      if (isModifier(event)) setModifierHeld(true);
    };
    const up = (event: globalThis.KeyboardEvent) => {
      if (!isModifier(event)) setModifierHeld(false);
    };
    const reset = () => setModifierHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", reset);
    };
  }, [active]);
  // WA-023: an empty send does nothing, so it must not look actionable.
  const canSubmit = hasText || attachments.length > 0;
  const intentSend = active && !locked && canSubmit && (running || autoSteering);
  const intentMode: "queue" | "steer" =
    intentSend && modifierHeld && running && !autoSteering
      ? steerMode
        ? "queue"
        : "steer"
      : steerMode
        ? "steer"
        : "queue";
  const intentVisible = intentSend && (intentMode === "steer" ? onSteer : onQueue) !== undefined;
  const intentButton = intentVisible ? (
    <button
      className="wa-send-button is-intent"
      type="button"
      aria-label={intentMode === "steer" ? t("composer.steerSend") : t("composer.queueSend")}
      data-tip={
        autoSteering
          ? t("composer.steerSend")
          : intentMode === "steer"
            ? t("composer.steerSendTip")
            : t("composer.queueSendTip")
      }
      disabled={permissionSaving || disabled || pendingAttachments > 0}
      onClick={() =>
        intentMode === "steer" ? submit(composerInput.current?.value, true) : submitLive()
      }
    >
      {intentMode === "steer" ? (
        <CornerUpRight strokeWidth={1.6} size={16} aria-hidden="true" />
      ) : (
        <ListPlus strokeWidth={1.6} size={16} aria-hidden="true" />
      )}
    </button>
  ) : null;
  const stopVisible =
    onStop !== undefined &&
    !intentVisible &&
    !liveActive &&
    (running || autoSteering || taskState === "approval" || stopping || startingRun);
  // Attachments travel with the accepted message, so a running send is actionable with files only.
  const sendButtonVisible =
    !locked && !intentVisible && (liveActive || !active || hasText || attachments.length > 0);
  // The sidepanel toolbar keeps its width where the run state used to show a control that is
  // now not deliverable: approval locks the slot, and Auto Steering always offered a send.
  const reserveSidepanelSendButton =
    variant === "sidepanel" &&
    active &&
    !sendButtonVisible &&
    !intentVisible &&
    (locked || autoSteering);
  // Only the text changes the required height; width changes are owned by the observer below.
  // Without a dependency list this forced a synchronous layout on every render.
  // biome-ignore lint/correctness/useExhaustiveDependencies: draft.text is the trigger, not a read.
  useLayoutEffect(() => {
    const input = composerInput.current;
    if (input) resizeComposerTextarea(input);
  }, [draft.text]);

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
              setNotice(formatErrorSummary(error, t("composer.saveDraftError"))),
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
      (liveText ?? draft.text).trim() ||
      (attachments.length > 0 ? t("composer.analyzeAttachments") : "");
    if (!message || disabled || locked || pendingAttachments > 0 || permissionSaving) return;
    setNotice();
    const parsed = parseComposerSlashCommand(message);
    if (parsed && !parsed.command.acceptsArgs && parsed.args) {
      setNotice(t("composer.cmdNoArgs", { name: parsed.command.name }));
      return;
    }
    if (parsed?.command.action === "help") {
      onCommandHelp?.();
      void draftController.setText(conversationId, "");
      return;
    }
    if (parsed?.command.action === "new") {
      if (attachments.length > 0) {
        setNotice(t("composer.cmdNewAttachmentsPending"), "attachments-pending");
        return;
      }
      void draftController.setText(conversationId, "");
      if (!onNewConversation) setNotice(t("composer.cmdNewUnavailable"));
      else onNewConversation();
      return;
    }
    if (parsed?.command.action === "attach") {
      void draftController.setText(conversationId, "");
      if (fileInput.current) fileInput.current.click();
      else setNotice(t("composer.cmdAttachUnavailable"));
      return;
    }
    if (parsed?.command.action === "stop") {
      if (!running || !onStop) {
        setNotice(t("composer.cmdStopIdle"), "task-idle");
        return;
      }
      stop.request();
      return;
    }
    if (parsed?.command.action === "compact") {
      if (active) {
        setNotice(t("composer.cmdCompactActive"), "task-active");
        return;
      }
      if (historyMessageCount < 3) {
        setNotice(t("composer.cmdCompactShort"), "short-history");
        return;
      }
      if (!onCompact) {
        setNotice(t("composer.cmdCompactUnavailable"));
        return;
      }
      void draftController.setText(conversationId, "");
      onCompact(parsed.command.name === "/super-compact" ? "super" : "normal");
      return;
    }
    if (parsed?.command.action === "export") {
      const format = (parsed.args.toLowerCase() || "json") as string;
      if (!["json", "markdown", "md", "html"].includes(format)) {
        setNotice(t("composer.cmdExportInvalid"));
        return;
      }
      if (!onExport) {
        setNotice(t("composer.cmdExportUnavailable"));
        return;
      }
      onExport(format === "md" ? "markdown" : (format as "json" | "markdown" | "html"));
      void draftController.setText(conversationId, "");
      return;
    }
    if (parsed?.command.action === "model") {
      if (!onModel) {
        setNotice(t("composer.cmdModelNeedSession"));
        return;
      }
      const command =
        parsed.args.toLowerCase() === "--clear"
          ? { kind: "clear" as const }
          : parsed.args
            ? { kind: "set" as const, model: parsed.args }
            : { kind: "get" as const };
      void draftController.clearCommand(conversationId, message);
      void Promise.resolve(onModel(command))
        .then((accepted) => {
          if (accepted === false) void draftController.setText(conversationId, message);
        })
        .catch((error: unknown) => {
          setNotice(formatErrorSummary(error, t("composer.cmdModelError")));
        });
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
      void draftController.setText(conversationId, "");
      void Promise.resolve(onAutoSteerPrompt(command))
        .then((accepted) => {
          if (accepted === false) void draftController.setText(conversationId, message);
        })
        .catch((error: unknown) => {
          setNotice(formatErrorSummary(error, t("composer.cmdAutoSteerError")));
        });
      return;
    }
    if (parsed?.command.action === "auto-steering-prompt") {
      setNotice(t("composer.cmdAutoSteerNeedSession"));
      return;
    }
    if (parsed?.command.action === "research" && !parsed.args) {
      setNotice(t("composer.cmdResearchNeedTopic"));
      return;
    }
    const prompt = expandComposerSlashPrompt(message);
    if (!prompt) {
      setNotice(t("composer.cmdResearchNeedTopic"));
      return;
    }
    void (async () => {
      const researchMessage =
        parsed?.command.action === "research" || isDeepResearchRequest(prompt);
      const researchPrompt =
        researchMessage && !isDeepResearchRequest(prompt) ? `/research ${prompt}` : prompt;
      const preparedView = await draftController.prepareSubmission(conversationId, researchPrompt);
      const prepared = preparedView.draft;
      const context = contextPages.map(({ title, url, text }) => ({ title, url, text }));
      // A running send now carries its files, so the accepted message consumes them from the draft.
      const acceptedAttachments = active ? prepared.artifactIds : [];
      const accepted = await (liveActive
        ? onSend(prepared, context.length > 0 ? context : undefined)
        : forceSteer || steerMode
          ? onSteer?.(researchPrompt, acceptedAttachments)
          : running
            ? onQueue?.(researchPrompt, acceptedAttachments)
            : onSend(prepared, context.length > 0 ? context : undefined));
      if (accepted === false) return;
      if (context.length > 0 && !running && !forceSteer && !steerMode) setContextPages([]);
      if (liveActive || running || autoSteering) {
        if (acceptedAttachments.length === 0) await draftController.setText(conversationId, "");
        else
          await draftController
            .consume(conversationId, prepared.revision, {
              text: prepared.text,
              artifactIds: acceptedAttachments,
            })
            .catch(async () => {
              await draftController.setText(conversationId, "").catch(() => undefined);
            });
      }
      if (fileInput.current) fileInput.current.value = "";
    })().catch((error: unknown) =>
      setNotice(formatErrorSummary(error, t("composer.updateDraftError"))),
    );
  };
  const addFiles = useCallback(
    (files: readonly File[]) => {
      // Attachments are staged in the draft and only leave it with an accepted message, so they are
      // safe to add while a run is active.
      if (disabled || files.length === 0) return;
      setNotice();
      setPendingAttachments((count) => count + 1);
      void draftController
        .addFiles(conversationId, files)
        .then((view) => {
          if (view.attachmentWarnings?.length) setNotice(view.attachmentWarnings.join("；"));
        })
        .catch((error: unknown) => setNotice(formatErrorSummary(error, t("composer.attachError"))))
        .finally(() => setPendingAttachments((count) => count - 1));
    },
    [conversationId, draftController, disabled, setNotice, t],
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
      aria-label={t("chat.stopTask")}
      disabled={stopping || disabled || stop.open}
      onClick={stop.request}
    >
      {stopping ? (
        <LoaderCircle strokeWidth={1.75} size={14} aria-hidden="true" />
      ) : (
        <>
          <svg className="wa-composer-stop-ring" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="10" />
          </svg>
          <span className="wa-composer-stop-square" aria-hidden="true" />
        </>
      )}
    </button>
  ) : null;
  const sendButton =
    sendButtonVisible || reserveSidepanelSendButton ? (
      <button
        className={`wa-send-button${reserveSidepanelSendButton ? " is-reserved" : ""}`}
        type="submit"
        aria-label={sendLabel}
        data-tip={active ? t("composer.activeSendTip", { label: sendLabel }) : t("chat.send")}
        aria-hidden={reserveSidepanelSendButton || undefined}
        tabIndex={reserveSidepanelSendButton ? -1 : undefined}
        disabled={
          reserveSidepanelSendButton ||
          permissionSaving ||
          disabled ||
          pendingAttachments > 0 ||
          !canSubmit
        }
        onClick={(event) => event.currentTarget.blur()}
      >
        {steerMode ? <Zap strokeWidth={1.6} size={16} aria-hidden="true" /> : <ArrowUpIcon />}
      </button>
    ) : null;
  const steerNow = () => {
    submit(composerInput.current?.value, true);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      autocomplete.composing
    )
      return;
    if (contextOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeContextTabs();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setContextIndex((index) =>
          contextTabs.length === 0
            ? 0
            : (index + (event.key === "ArrowDown" ? 1 : -1) + contextTabs.length) %
              contextTabs.length,
        );
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        const tab = contextTabs[contextIndex];
        if (tab) selectContextTab(tab);
        return;
      }
    }
    autocomplete.onKeyDown(event);
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      if (notice) {
        event.preventDefault();
        dismissNotice();
      }
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (running && (event.ctrlKey || event.metaKey)) {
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
      {notice ? (
        <InlineNotice
          notice={notice}
          onDismiss={dismissNotice}
          onClose={() => composerInput.current?.focus()}
        />
      ) : null}
      {!contextOpen ? autocomplete.menu : null}
      {contextOpen ? (
        <>
          <span className="wa-sr-only" id={contextStatusId} role="status">
            {contextBusy
              ? t("composer.searchingPages")
              : contextTabs.length > 0
                ? contextTabs.length === 1
                  ? t("composer.foundPageSingle")
                  : t("composer.foundPages", { count: contextTabs.length })
                : t("composer.noOtherPages")}
          </span>
          <div
            ref={contextMenu}
            id={contextListId}
            className="wa-composer-context-menu"
            role="listbox"
            aria-label={t("composer.selectRelatedPage")}
          >
            {contextBusy ? (
              <span>{t("composer.searchingPagesEllipsis")}</span>
            ) : contextTabs.length === 0 ? (
              <span>{t("composer.noOtherPages")}</span>
            ) : (
              <>
                {contextTabs.map((tab, index) => (
                  <button
                    key={tab.id}
                    id={`${contextListId}-${index}`}
                    type="button"
                    role="option"
                    aria-selected={index === contextIndex}
                    onMouseEnter={() => setContextIndex(index)}
                    onClick={() => selectContextTab(tab)}
                  >
                    <strong>
                      {contextPages.some((page) => page.id === tab.id) ? "✓ " : ""}
                      {tab.title}
                    </strong>
                    <small>{tab.url}</small>
                  </button>
                ))}
                <div className="wa-composer-context-menu-hint" aria-hidden="true">
                  <span>↑ ↓ · ↵ · esc</span>
                  <span>
                    {contextTabs.length === 1
                      ? t("composer.foundPageSingle")
                      : t("composer.foundPages", { count: contextTabs.length })}
                  </span>
                </div>
              </>
            )}
          </div>
        </>
      ) : null}
      {stop.open ? (
        <StopConfirmBar
          inputRef={composerInput}
          onCancel={stop.cancel}
          onConfirm={() =>
            void stop
              .confirm()
              .catch((error: unknown) =>
                setNotice(error instanceof Error ? error.message : t("chat.stopError")),
              )
          }
        />
      ) : null}
      <label className="wa-sr-only" htmlFor="wa-agent-composer">
        {running ? t("composer.labelFollowup") : t("composer.label")}
      </label>
      <div className="wa-composer-card">
        {contextReferences.length > 0 ? (
          <fieldset
            className="wa-composer-context-selected"
            aria-label={t("composer.contextRefsLabel")}
          >
            <legend className="wa-sr-only">{t("composer.contextRefsLegend")}</legend>
            <div className="wa-composer-context-chips">
              {contextReferences.map((refItem) => {
                const Icon =
                  refItem.kind === "reply"
                    ? CornerUpLeft
                    : refItem.kind === "selection"
                      ? Quote
                      : refItem.kind === "image"
                        ? ImageIcon
                        : refItem.kind === "link"
                          ? Link2
                          : Globe;
                return (
                  <span
                    className={`wa-composer-context-chip${refItem.kind === "reply" ? " is-reply" : ""}`}
                    key={refItem.id}
                  >
                    <Icon size={12} aria-hidden="true" />
                    <span title={refItem.text ?? refItem.url ?? refItem.label}>
                      {refItem.label}
                    </span>
                    {onRemoveContextReference ? (
                      <button
                        type="button"
                        aria-label={t("composer.removeContextRef", { label: refItem.label })}
                        onClick={() => {
                          onRemoveContextReference(refItem.id);
                          composerInput.current?.focus();
                        }}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                  </span>
                );
              })}
            </div>
          </fieldset>
        ) : null}
        {contextPages.length > 0 ? (
          <fieldset
            className="wa-composer-context-selected"
            aria-label={t("composer.relatedPagesLabel")}
          >
            <legend className="wa-sr-only">{t("composer.relatedPagesLegend")}</legend>
            <div className="wa-composer-context-chips">
              {contextPages.map((page) => (
                <span className="wa-composer-context-chip" key={page.id}>
                  <Link2 size={12} aria-hidden="true" />
                  <span title={page.title}>{page.title}</span>
                  <button
                    type="button"
                    aria-label={t("composer.removeRelatedPage", { title: page.title })}
                    onClick={() => {
                      setContextPages((pages) => pages.filter((item) => item.id !== page.id));
                    }}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          </fieldset>
        ) : null}
        {pendingAttachments > 0 ? (
          <small className="wa-pdf-status" role="status">
            {t("attachments.pdf.pending")}
          </small>
        ) : null}
        <AttachmentTray
          disabled={disabled}
          onPreview={onPreviewAttachment}
          onLoad={onLoadArtifact}
          artifacts={attachments}
          onRemove={(artifactId) => {
            if (disabled) return;
            if (notice?.reason !== "attachments-pending") setNotice();
            void draftController
              .removeAttachment(conversationId, artifactId)
              .catch((error: unknown) =>
                setNotice(formatErrorSummary(error, t("composer.removeAttachError"))),
              );
          }}
        />
        <div className="wa-composer-input-wrap">
          {!contextOpen ? autocomplete.ghost : null}
          <textarea
            {...autocomplete.inputProps}
            role="combobox"
            aria-controls={contextOpen ? contextListId : autocomplete.inputProps["aria-controls"]}
            aria-expanded={contextOpen || autocomplete.inputProps["aria-expanded"]}
            aria-activedescendant={
              contextOpen
                ? !contextBusy && contextTabs[contextIndex]
                  ? `${contextListId}-${contextIndex}`
                  : undefined
                : autocomplete.inputProps["aria-activedescendant"]
            }
            aria-describedby={contextOpen ? contextStatusId : undefined}
            ref={composerInput}
            id="wa-agent-composer"
            aria-label={running ? t("composer.labelFollowup") : t("composer.label")}
            disabled={disabled || permissionSaving}
            readOnly={stop.open || compacting}
            placeholder={
              compacting
                ? t("composer.placeholderCompacting")
                : stopping || liveStopping
                  ? t("composer.placeholderStopping")
                  : liveConnecting
                    ? t("live.placeholderConnecting")
                    : liveActive
                      ? t("live.placeholderActive")
                      : startingRun
                        ? t("composer.placeholderStarting")
                        : variant === "sidepanel" && active
                          ? t("composer.placeholderSidepanelActive")
                          : taskState === "approval"
                            ? t("composer.placeholderApproval")
                            : active
                              ? steerMode
                                ? t("composer.placeholderSteer")
                                : variant === "sidepanel"
                                  ? t("composer.placeholderSidepanelActive")
                                  : t("composer.placeholderQueue")
                              : variant === "sidepanel"
                                ? pageUnavailable
                                  ? t("composer.placeholderSidepanelPureChat")
                                  : t("composer.placeholderSidepanelIdle")
                                : t("composer.placeholderPageIdle")
            }
            rows={1}
            value={draft.text}
            onChange={(event) => {
              const value = event.currentTarget.value;
              setNotice();
              if (value.endsWith("@") && !contextOpen) openContextTabs();
              else if (!value.endsWith("@") && contextOpen) closeContextTabs();
              void draftController
                .setText(conversationId, value, { debounceMs: 250 })
                .catch((error: unknown) =>
                  setNotice(formatErrorSummary(error, t("composer.saveDraftError"))),
                );
            }}
            onBlur={() => {
              draftController.flushPending(conversationId);
            }}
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
            <legend className="wa-sr-only">{t("composer.sendOptions")}</legend>
            <label
              className="wa-icon-button wa-attach-button"
              data-tip={t("composer.addAttachment")}
            >
              <Paperclip size={16} strokeWidth={1.75} aria-hidden="true" />
              <input
                ref={fileInput}
                type="file"
                multiple
                aria-label={t("composer.addAttachment")}
                disabled={disabled}
                onChange={(event) => {
                  addFiles([...(event.currentTarget.files ?? [])]);
                }}
              />
            </label>
          </fieldset>
          {modelControl ? (
            <ConversationModelControl
              {...modelControl}
              disabled={
                disabled ||
                modelControl.disabled ||
                active ||
                liveEngaged ||
                activityPhase === "compacting"
              }
              onError={(message) => setNotice(message)}
            />
          ) : null}
          {onToggleLive
            ? (() => {
                const liveNeedsConfig = !liveEngaged && liveConfigured === false;
                const liveButtonLabel =
                  liveActive || liveConnecting
                    ? t("live.buttonAriaStop")
                    : liveNeedsConfig
                      ? liveReadinessReason === "unsupported_model"
                        ? t("live.buttonAriaUnsupportedModel")
                        : liveReadinessReason === "disabled"
                          ? t("live.buttonAriaDisabled")
                          : t("live.buttonAriaNeedConfig")
                      : t("live.buttonAriaStart");
                return (
                  <button
                    type="button"
                    className={`wa-composer-live-btn${liveActive || liveConnecting ? " is-live-active" : ""}${liveNeedsConfig ? " is-unconfigured" : ""}`}
                    data-live-status={liveStatus}
                    data-live-configured={
                      liveConfigured === false
                        ? "false"
                        : liveConfigured === true
                          ? "true"
                          : "unknown"
                    }
                    title={liveButtonLabel}
                    aria-label={liveButtonLabel}
                    aria-pressed={liveNeedsConfig ? undefined : liveActive || liveConnecting}
                    disabled={disabled || liveStopping || compacting || (!liveEngaged && active)}
                    onClick={() => onToggleLive()}
                  >
                    {liveConnecting || liveStopping ? (
                      <LoaderCircle size={14} className="wa-spin" aria-hidden="true" />
                    ) : (
                      <Radio size={14} aria-hidden="true" />
                    )}
                    <span className="wa-composer-live-label">
                      {liveConnecting ? t("live.buttonConnecting") : t("live.button")}
                    </span>
                    {liveNeedsConfig ? (
                      <span className="wa-composer-live-setup-dot" aria-hidden="true" />
                    ) : null}
                  </button>
                );
              })()
            : null}
          <div className={`wa-composer-permission${active || liveEngaged ? " is-running" : ""}`}>
            <ConversationPermission
              {...activePermission}
              disabled={
                disabled ||
                activePermission.disabled ||
                active ||
                liveEngaged ||
                activityPhase === "compacting"
              }
              onSaving={setPermissionSaving}
              onError={(message) => setNotice(message)}
            />
          </div>
          <div className="wa-composer-toolbar-spacer" aria-hidden="true" />
          {variant === "sidepanel" ? (
            <>
              {sendButton}
              {intentButton}
              {stopButton}
            </>
          ) : (
            <>
              {stopButton}
              {intentButton}
              {sendButton}
            </>
          )}
        </div>
      </div>
      {/* No caption row under the card. Every state that used to print here is already answered
          by the textarea placeholder ("先处理上方确认" / "正在启动任务…" / "正在停止，可先输入下一条"),
          so an extra line duplicated it and, while a run was active, pushed the card up 22px. */}
    </form>
  );
}
