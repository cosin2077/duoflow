import type { AgentRun, AgentSessionSnapshot, ConversationId } from "@duoflow/contracts";
import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { onPortDisconnect } from "../../platform/messaging/port-disconnect";
import {
  type AgentSource,
  createChromeAgentSource,
  MANUAL_LIVE_PORT,
  MANUAL_LIVE_STATE_BROADCAST_TYPE,
} from "../agent/source";
import type { LiveHandoffCardStatus } from "../chat/LiveHandoffCard";
import type { Toast } from "../notifications/page-toasts";
import { LiveAudioPlayer, LiveMicrophoneCapture } from "../vision-stream/live-audio-io";
import type { LiveHandoffProposalPayload } from "../vision-stream/live-handoff";
import {
  classifyMicrophoneError,
  MIC_PERMISSION_GRANTED_MESSAGE,
  queryMicrophonePermissionState,
} from "../vision-stream/MicPermissionView";
import type { ManualLiveStateSnapshot } from "../vision-stream/manual-live-session";
import type { ActiveTabSource, FollowedTab } from "./active-tab";
import { errorText, unavailablePageHint } from "./sidepanel-chat-helpers";

export function isLiveUserStopAbortError(cause: unknown): boolean {
  if (cause instanceof DOMException && cause.name === "AbortError") return true;
  if (typeof cause === "object" && cause !== null) {
    if ("code" in cause && (cause as { code?: unknown }).code === "ABORTED") return true;
    if (
      "message" in cause &&
      typeof (cause as { message?: unknown }).message === "string" &&
      /^(Live session stopped|Live 会话已(关闭|取消|结束))/iu.test(
        (cause as { message: string }).message.trim(),
      )
    ) {
      return true;
    }
  }
  if (
    typeof cause === "string" &&
    /^(Live session stopped|Live 会话已(关闭|取消|结束))/iu.test(cause.trim())
  ) {
    return true;
  }
  return false;
}

export interface UseSidePanelLiveSessionOptions {
  hasChrome: boolean;
  agentSource: AgentSource | undefined;
  tabSource: ActiveTabSource | undefined;
  source: AgentSource | undefined;
  activeSource: AgentSource | undefined;
  historySource: AgentSource | undefined;
  attachCurrentPage: boolean;
  browsedTab: FollowedTab | undefined;
  conversationId: ConversationId;
  session: AgentSessionSnapshot | undefined;
  sessionRef: MutableRefObject<AgentSessionSnapshot | undefined>;
  setSession: Dispatch<SetStateAction<AgentSessionSnapshot | undefined>>;
  setError: Dispatch<SetStateAction<string | undefined>>;
  setPageNotice: (text?: string) => void;
  liveConfigured: boolean | undefined;
  liveReadinessReason: "disabled" | "missing_api_key" | "unsupported_model" | undefined;
  notifiedCrossTabCompletionRef: MutableRefObject<Set<string>>;
  toastPush: MutableRefObject<((toast: Omit<Toast, "id">) => void) | undefined>;
  applySessionReceipt: (snapshot: AgentSessionSnapshot) => void;
  rememberRun: (runId: AgentRun["id"], tabId?: number, convId?: ConversationId) => void;
  replaceHistoryEntry: (snapshot: AgentSessionSnapshot) => void;
  resolveLiveBrowsedTab: () => Promise<FollowedTab | undefined>;
}

export function useSidePanelLiveSession({
  hasChrome,
  agentSource,
  tabSource,
  source,
  activeSource,
  historySource,
  attachCurrentPage,
  browsedTab,
  conversationId,
  session,
  sessionRef,
  setSession,
  setError,
  setPageNotice,
  liveConfigured,
  liveReadinessReason,
  notifiedCrossTabCompletionRef,
  toastPush,
  applySessionReceipt,
  rememberRun,
  replaceHistoryEntry,
  resolveLiveBrowsedTab,
}: UseSidePanelLiveSessionOptions) {
  const { t } = useI18n();
  const [liveState, setLiveState] = useState<ManualLiveStateSnapshot>({
    status: "idle",
    framesSent: 0,
    turnsCompleted: 0,
    toolCallsExecuted: 0,
    duplicateToolCallsSkipped: 0,
    microphoneEnabled: false,
  });
  const liveStateRef = useRef<ManualLiveStateSnapshot>(liveState);
  liveStateRef.current = liveState;
  const [liveFramePreview, setLiveFramePreview] = useState<string | undefined>();
  const [pendingCommittedLiveReply, setPendingCommittedLiveReply] = useState<
    { messageId: string; text: string } | undefined
  >();
  const [liveMicEnabled, setLiveMicEnabled] = useState(false);
  const [liveMicBusy, setLiveMicBusy] = useState(false);
  const [liveMicLevel, setLiveMicLevel] = useState(0);
  const [liveMicError, setLiveMicError] = useState<string | undefined>();
  const [liveSpeakerMuted, setLiveSpeakerMuted] = useState(false);
  const [liveSendingText, setLiveSendingText] = useState(false);
  const [liveRetryError, setLiveRetryError] = useState<string | undefined>();
  const [liveHandoffCardStates, setLiveHandoffCardStates] = useState<
    Record<string, { status: LiveHandoffCardStatus; error?: string | undefined }>
  >({});
  const livePortRef = useRef<chrome.runtime.Port | undefined>(undefined);
  const liveAudioPlayerRef = useRef<LiveAudioPlayer | undefined>(undefined);
  const liveMicCaptureRef = useRef<LiveMicrophoneCapture | undefined>(undefined);

  const applySessionReceiptRef = useRef(applySessionReceipt);
  applySessionReceiptRef.current = applySessionReceipt;

  const stopLocalLiveAudio = useCallback((notifyBackground = false) => {
    liveMicCaptureRef.current?.stop();
    liveMicCaptureRef.current = undefined;
    setLiveMicEnabled(false);
    setLiveMicBusy(false);
    setLiveMicLevel(0);
    liveAudioPlayerRef.current?.interrupt();
    if (notifyBackground) {
      try {
        livePortRef.current?.postMessage({ type: "live.mic.state", enabled: false });
      } catch {
        // Ignore disconnected port during teardown.
      }
    }
  }, []);

  const applyIncomingLiveState = useCallback(
    (next: ManualLiveStateSnapshot) => {
      const prevStatus = liveStateRef.current.status;
      const prevTabId = liveStateRef.current.tabId;
      const prevCompletedId = liveStateRef.current.lastCompletedMessageId;
      setLiveState(next);
      if (next.status === "idle" || next.status === "error") {
        stopLocalLiveAudio(false);
        setLiveFramePreview(undefined);
        setLiveMicError(undefined);
        setPendingCommittedLiveReply(undefined);
      } else {
        setLiveRetryError(undefined);
        if (
          next.screenMode === "paused" ||
          next.screenMode === "unbound" ||
          (prevTabId !== undefined && next.tabId !== prevTabId)
        ) {
          setLiveFramePreview(undefined);
        }
        if (next.streamingText?.trim()) {
          setPendingCommittedLiveReply(undefined);
        } else if (
          next.lastCompletedMessageId &&
          next.lastCompletedText &&
          next.lastCompletedMessageId !== prevCompletedId
        ) {
          const alreadyPersisted = Boolean(
            sessionRef.current?.messages.some((m) => m.id === next.lastCompletedMessageId),
          );
          if (!alreadyPersisted) {
            setPendingCommittedLiveReply({
              messageId: next.lastCompletedMessageId,
              text: next.lastCompletedText,
            });
          }
          const liveRunId = next.runId ?? sessionRef.current?.run.id;
          const refreshSource = activeSource ?? historySource ?? source;
          if (liveRunId && refreshSource) {
            void refreshSource
              .get(liveRunId)
              .then((fresh) => {
                if (fresh) applySessionReceiptRef.current(fresh);
              })
              .catch(() => undefined);
          }
        }
      }
      if (
        (prevStatus === "active" || prevStatus === "connecting" || prevStatus === "stopping") &&
        (next.status === "idle" || next.status === "error")
      ) {
        if (next.stopReason === "user_stopped" && next.runId) {
          notifiedCrossTabCompletionRef.current.add(next.runId);
        }
        if (next.status === "error" && next.error && next.stopReason !== "user_stopped") {
          setError(next.error);
          if (liveConfigured !== false) {
            setLiveRetryError(next.error);
          }
        }
        const stoppedRunId = next.runId ?? sessionRef.current?.run.id;
        const refreshSource = activeSource ?? historySource ?? source;
        if (stoppedRunId && refreshSource) {
          void refreshSource
            .get(stoppedRunId)
            .then((fresh) => {
              if (fresh) applySessionReceiptRef.current(fresh);
            })
            .catch(() => undefined);
        }
      }
    },
    [
      activeSource,
      historySource,
      liveConfigured,
      notifiedCrossTabCompletionRef,
      sessionRef,
      setError,
      source,
      stopLocalLiveAudio,
    ],
  );
  const applyIncomingLiveStateRef = useRef(applyIncomingLiveState);
  applyIncomingLiveStateRef.current = applyIncomingLiveState;

  useEffect(() => {
    if (!pendingCommittedLiveReply) return;
    if (session?.messages.some((m) => m.id === pendingCommittedLiveReply.messageId)) {
      setPendingCommittedLiveReply(undefined);
    }
  }, [pendingCommittedLiveReply, session?.messages]);

  useEffect(() => {
    const querySource = historySource ?? source;
    if (querySource?.getLiveState) {
      void querySource
        .getLiveState()
        .then((initialLive) => {
          if (initialLive) setLiveState(initialLive);
        })
        .catch(() => undefined);
    }
    if (!hasChrome || !chrome.runtime) return;

    // Persistent Live Port for low-latency streaming deltas, 24 kHz PCM voice out, 16 kHz mic in, and previews.
    let port: chrome.runtime.Port | undefined;
    if (typeof chrome.runtime.connect === "function") {
      try {
        port = chrome.runtime.connect({ name: MANUAL_LIVE_PORT });
        livePortRef.current = port;
        port.onMessage.addListener((raw: unknown) => {
          if (!raw || typeof raw !== "object") return;
          const msg = raw as {
            type?: unknown;
            state?: ManualLiveStateSnapshot;
            dataBase64?: unknown;
            sampleRate?: unknown;
            dataUrl?: unknown;
          };
          if (msg.type === "live.state" && msg.state) {
            applyIncomingLiveStateRef.current(msg.state);
          } else if (msg.type === "live.audio.out" && typeof msg.dataBase64 === "string") {
            if (!liveAudioPlayerRef.current) {
              liveAudioPlayerRef.current = new LiveAudioPlayer();
            }
            liveAudioPlayerRef.current.enqueuePcm16(
              msg.dataBase64,
              typeof msg.sampleRate === "number" ? msg.sampleRate : 24000,
            );
          } else if (msg.type === "live.audio.interrupt") {
            liveAudioPlayerRef.current?.interrupt();
          } else if (msg.type === "live.frame.preview") {
            setLiveFramePreview(typeof msg.dataUrl === "string" ? msg.dataUrl : undefined);
          }
        });
        onPortDisconnect(port, () => {
          if (livePortRef.current === port) {
            livePortRef.current = undefined;
          }
        });
      } catch {
        // Fallback cleanly to runtime.onMessage when port connect is unavailable (e.g. unit tests).
      }
    }

    const listener = (message: unknown) => {
      if (
        !message ||
        typeof message !== "object" ||
        (message as { type?: unknown }).type !== MANUAL_LIVE_STATE_BROADCAST_TYPE
      ) {
        return;
      }
      const next = (message as { state?: ManualLiveStateSnapshot }).state;
      if (!next) return;
      applyIncomingLiveStateRef.current(next);
    };
    chrome.runtime.onMessage?.addListener(listener);
    return () => {
      if (typeof chrome !== "undefined") {
        chrome.runtime?.onMessage?.removeListener(listener);
      }
      if (port) {
        if (livePortRef.current === port) livePortRef.current = undefined;
        try {
          port.disconnect();
        } catch {
          // Ignore already-disconnected port.
        }
      }
      liveMicCaptureRef.current?.stop();
      liveMicCaptureRef.current = undefined;
      liveAudioPlayerRef.current?.dispose();
      liveAudioPlayerRef.current = undefined;
    };
  }, [hasChrome, historySource, source]);

  const handleLiveSendText = useCallback(
    async (text: string): Promise<boolean> => {
      const trimmed = text.trim();
      if (!trimmed || liveStateRef.current.status !== "active") return false;
      const liveSource = activeSource ?? source ?? historySource;
      if (!liveSource?.sendLive) return false;
      setError(undefined);
      setLiveSendingText(true);
      try {
        const result = await liveSource.sendLive({
          text: trimmed,
          conversationId: liveStateRef.current.conversationId,
          runId: liveStateRef.current.runId,
        });
        setLiveState(result.live);
        sessionRef.current = result.snapshot;
        setSession(result.snapshot);
        rememberRun(
          result.snapshot.run.id,
          result.snapshot.run.target?.tabId,
          result.snapshot.conversation.id,
        );
        replaceHistoryEntry(result.snapshot);
        return true;
      } catch (cause) {
        if (!isLiveUserStopAbortError(cause)) {
          setError(errorText(cause, t("chat.error.draftTaskCreate"), t));
        }
        if (liveSource.getLiveState) {
          void liveSource
            .getLiveState()
            .then((freshLive) => {
              if (freshLive) setLiveState(freshLive);
            })
            .catch(() => undefined);
        }
        return false;
      } finally {
        setLiveSendingText(false);
      }
    },
    [
      activeSource,
      historySource,
      rememberRun,
      replaceHistoryEntry,
      sessionRef,
      setError,
      setSession,
      source,
      t,
    ],
  );

  const openMicPermissionPopup = useCallback(() => {
    if (!hasChrome || !chrome.runtime?.getURL) return;
    const url = chrome.runtime.getURL("options.html?micPermission=1");
    // Always open in a normal browser tab (with a real address bar), NOT a frameless
    // `type: "popup"` window: Chrome anchors permission prompts to the tab omnibox and
    // users need the address bar / site settings link to unblock previously denied access.
    void (async () => {
      try {
        if (chrome.tabs?.query) {
          const existing = await chrome.tabs.query({ url });
          const reused = existing.find((tab) => typeof tab.id === "number");
          if (reused?.id !== undefined && chrome.tabs.update) {
            await chrome.tabs.update(reused.id, { active: true });
            if (typeof reused.windowId === "number" && chrome.windows?.update) {
              await chrome.windows
                .update(reused.windowId, { focused: true })
                .catch(() => undefined);
            }
            return;
          }
        }
      } catch {
        // Fall through to creating a new tab.
      }
      if (chrome.tabs?.create) {
        await chrome.tabs.create({ url, active: true }).catch(() => undefined);
      }
    })();
  }, [hasChrome]);

  const startLiveMicCapture = useCallback(async () => {
    if (liveStateRef.current.status !== "active") return;
    if (liveMicCaptureRef.current?.isActive()) return;
    setLiveMicError(undefined);
    setLiveMicBusy(true);
    try {
      const capture = new LiveMicrophoneCapture({
        onChunk: (dataBase64) => {
          try {
            livePortRef.current?.postMessage({ type: "live.audio.in", dataBase64 });
          } catch {
            // Ignore if port disconnected.
          }
        },
        onLevel: (level) => {
          setLiveMicLevel(level);
        },
      });
      await capture.start();
      if (liveStateRef.current.status !== "active") {
        capture.stop();
        return;
      }
      liveMicCaptureRef.current = capture;
      setLiveMicEnabled(true);
      try {
        livePortRef.current?.postMessage({ type: "live.mic.state", enabled: true });
      } catch {
        // Ignore if port disconnected.
      }
    } catch (cause) {
      const permState = await queryMicrophonePermissionState();
      const classified = classifyMicrophoneError(cause, permState);
      if (classified.kind === "dismissed" && hasChrome) {
        openMicPermissionPopup();
        setLiveMicError(t("live.micPermissionPromptOpened"));
      } else if (classified.kind === "blocked_system") {
        setLiveMicError(t("live.micPermissionBlockedBySystem"));
      } else if (classified.kind === "not_found") {
        setLiveMicError(t("live.micPermissionNotFound"));
      } else if (classified.kind === "device_busy") {
        setLiveMicError(t("live.micPermissionDeviceBusy"));
      } else if (classified.kind === "blocked_browser") {
        setLiveMicError(t("live.micPermissionDenied"));
      } else {
        setLiveMicError(classified.rawMessage || t("live.micPermissionDenied"));
      }
      stopLocalLiveAudio(true);
    } finally {
      setLiveMicBusy(false);
    }
  }, [hasChrome, openMicPermissionPopup, stopLocalLiveAudio, t]);

  const startLiveMicCaptureRef = useRef(startLiveMicCapture);
  startLiveMicCaptureRef.current = startLiveMicCapture;

  useEffect(() => {
    if (!hasChrome || !chrome.runtime?.onMessage) return;
    const onMicGranted = (message: unknown) => {
      if (
        !message ||
        typeof message !== "object" ||
        (message as { type?: unknown }).type !== MIC_PERMISSION_GRANTED_MESSAGE
      ) {
        return;
      }
      setLiveMicError(undefined);
      if (liveStateRef.current.status === "active" && !liveMicCaptureRef.current?.isActive()) {
        void startLiveMicCaptureRef.current();
      }
    };
    chrome.runtime.onMessage.addListener(onMicGranted);
    return () => {
      if (typeof chrome !== "undefined") {
        chrome.runtime?.onMessage?.removeListener(onMicGranted);
      }
    };
  }, [hasChrome]);

  const handleToggleLiveMic = useCallback(() => {
    void (async () => {
      if (liveStateRef.current.status !== "active") return;
      if (liveMicCaptureRef.current?.isActive()) {
        stopLocalLiveAudio(true);
        return;
      }
      // Chrome native Side Panel suppresses getUserMedia permission prompts ("Permission dismissed").
      // For both "prompt" and "denied" states, open the dedicated extension tab (with a real
      // omnibox) so Chrome can display the native prompt or provide a 1-click link to site settings.
      if (hasChrome) {
        const permState = await queryMicrophonePermissionState();
        if (permState === "prompt" || permState === "denied") {
          openMicPermissionPopup();
          setLiveMicError(
            permState === "denied"
              ? t("live.micPermissionDenied")
              : t("live.micPermissionPromptOpened"),
          );
          return;
        }
      }
      await startLiveMicCapture();
    })();
  }, [hasChrome, openMicPermissionPopup, startLiveMicCapture, stopLocalLiveAudio, t]);

  const handleToggleLiveSpeaker = useCallback(() => {
    setLiveSpeakerMuted((prev) => {
      const next = !prev;
      if (!liveAudioPlayerRef.current) {
        liveAudioPlayerRef.current = new LiveAudioPlayer();
      }
      liveAudioPlayerRef.current.setMuted(next);
      return next;
    });
  }, []);

  const liveUnconfiguredErrorMessage = useCallback(() => {
    if (liveReadinessReason === "unsupported_model") {
      return t("live.errorUnsupportedModel");
    }
    if (liveReadinessReason === "disabled") {
      return t("live.errorDisabled");
    }
    return t("live.errorMissingApiKey");
  }, [liveReadinessReason, t]);

  useEffect(() => {
    if (liveConfigured !== true) return;
    const staleSetupMessages = new Set([
      t("live.errorMissingApiKey"),
      t("live.errorUnsupportedModel"),
      t("live.errorDisabled"),
    ]);
    setError((current) => (current && staleSetupMessages.has(current) ? undefined : current));
  }, [liveConfigured, setError, t]);

  const handleToggleLive = useCallback(() => {
    void (async () => {
      const currentLive = liveStateRef.current;
      if (currentLive.status === "active" || currentLive.status === "connecting") {
        const stopSource = activeSource ?? historySource ?? source;
        if (!stopSource?.stopLive) return;
        const stoppingRunId = currentLive.runId ?? sessionRef.current?.run.id;
        if (stoppingRunId) {
          notifiedCrossTabCompletionRef.current.add(stoppingRunId);
        }
        stopLocalLiveAudio(true);
        setLiveFramePreview(undefined);
        setLiveMicError(undefined);
        setLiveState((prev) => ({ ...prev, status: "stopping" }));
        try {
          const stopped = await stopSource.stopLive("user_stopped");
          setLiveState(stopped);
          const targetRunId = stopped.runId ?? currentLive.runId ?? sessionRef.current?.run.id;
          if (targetRunId) {
            const fresh = await stopSource.get(targetRunId).catch(() => undefined);
            if (fresh) applySessionReceiptRef.current(fresh);
          }
          toastPush.current?.({ kind: "info", title: t("live.stoppedNotice") });
        } catch (cause) {
          setError(errorText(cause, t("chat.error.stop"), t));
          setLiveState((prev) => ({ ...prev, status: "idle" }));
        }
        return;
      }

      if (liveConfigured === false) {
        setPageNotice();
        const message = liveUnconfiguredErrorMessage();
        setError((current) => (current === message ? undefined : message));
        return;
      }

      setError(undefined);
      setLiveRetryError(undefined);
      setPageNotice();
      const destination = hasChrome && !tabSource ? await resolveLiveBrowsedTab() : browsedTab;
      const hasWebPage = Boolean(
        attachCurrentPage &&
          destination?.id !== undefined &&
          destination.url &&
          !unavailablePageHint(destination.url),
      );
      const liveSource =
        hasWebPage && destination?.id !== undefined
          ? !agentSource && hasChrome
            ? createChromeAgentSource(destination.id)
            : (source ?? historySource)
          : !agentSource && hasChrome
            ? createChromeAgentSource(null)
            : (historySource ?? source);
      if (!liveSource?.startLive) return;

      setLiveState({
        status: "connecting",
        conversationId,
        ...(hasWebPage && destination?.id !== undefined ? { tabId: destination.id } : {}),
        ...(hasWebPage && destination?.url ? { pageUrl: destination.url } : {}),
        screenMode: hasWebPage ? "sharing" : "unbound",
        framesSent: 0,
        turnsCompleted: 0,
        toolCallsExecuted: 0,
        duplicateToolCallsSkipped: 0,
        microphoneEnabled: false,
      });
      try {
        const existingRun = sessionRef.current;
        const canReuse =
          existingRun &&
          (existingRun.run.status === "created" ||
            ["completed", "failed", "aborted"].includes(existingRun.run.status));
        const started = await liveSource.startLive({
          conversationId,
          ...(canReuse ? { runId: existingRun.run.id } : {}),
        });
        setLiveState(started.live);
        sessionRef.current = started.snapshot;
        setSession(started.snapshot);
        rememberRun(
          started.snapshot.run.id,
          started.snapshot.run.target?.tabId,
          started.snapshot.conversation.id,
        );
        replaceHistoryEntry(started.snapshot);
      } catch (cause) {
        if (
          isLiveUserStopAbortError(cause) ||
          liveStateRef.current.status === "stopping" ||
          liveStateRef.current.status === "idle"
        ) {
          setError(undefined);
          setLiveState((prev) => ({
            ...prev,
            status: "idle",
            stopReason: "user_stopped",
            error: undefined,
          }));
          return;
        }
        const message = errorText(cause, t("chat.error.draftTaskCreate"), t);
        setError(message);
        setLiveRetryError(message);
        setLiveState({
          status: "idle",
          framesSent: 0,
          turnsCompleted: 0,
          toolCallsExecuted: 0,
          duplicateToolCallsSkipped: 0,
          microphoneEnabled: false,
          error: message,
        });
      }
    })();
  }, [
    activeSource,
    agentSource,
    attachCurrentPage,
    browsedTab,
    conversationId,
    hasChrome,
    historySource,
    liveConfigured,
    liveUnconfiguredErrorMessage,
    notifiedCrossTabCompletionRef,
    rememberRun,
    replaceHistoryEntry,
    resolveLiveBrowsedTab,
    sessionRef,
    setError,
    setPageNotice,
    setSession,
    source,
    stopLocalLiveAudio,
    t,
    tabSource,
    toastPush,
  ]);

  const handleAcceptLiveHandoff = useCallback(
    async (proposal: LiveHandoffProposalPayload) => {
      if (
        liveStateRef.current.status === "active" ||
        liveStateRef.current.status === "connecting"
      ) {
        setLiveHandoffCardStates((prev) => ({
          ...prev,
          [proposal.proposalId]: { status: "accepted" },
        }));
        return;
      }
      if (liveConfigured === false) {
        const message = liveUnconfiguredErrorMessage();
        setError(message);
        setLiveHandoffCardStates((prev) => ({
          ...prev,
          [proposal.proposalId]: { status: "pending", error: message },
        }));
        return;
      }

      setError(undefined);
      setLiveRetryError(undefined);
      setPageNotice();
      setLiveHandoffCardStates((prev) => ({
        ...prev,
        [proposal.proposalId]: { status: "starting" },
      }));

      try {
        // 1. Ensure any still-settling normal run cleanly releases its active mutex before startLive.
        const currentSession = sessionRef.current;
        const stopSource = activeSource ?? source ?? historySource;
        const activeStatuses = new Set([
          "running",
          "waiting_model",
          "waiting_tool",
          "waiting_document",
          "paused",
        ]);
        if (currentSession && activeStatuses.has(currentSession.run.status) && stopSource) {
          const deadline = Date.now() + 2_500;
          let latest = await stopSource.get(currentSession.run.id).catch(() => currentSession);
          while (latest && activeStatuses.has(latest.run.status) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 120));
            latest = await stopSource.get(currentSession.run.id).catch(() => latest);
          }
          if (latest && activeStatuses.has(latest.run.status)) {
            await stopSource.stop(currentSession.run.id).catch(() => undefined);
            const stopDeadline = Date.now() + 2_500;
            while (Date.now() < stopDeadline) {
              const polled = await stopSource.get(currentSession.run.id).catch(() => undefined);
              if (!polled || !activeStatuses.has(polled.run.status)) {
                latest = polled;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 120));
            }
          }
          if (latest) {
            sessionRef.current = latest;
            setSession(latest);
          }
        }

        // 2. Resolve destination tab and start Live via the trusted agent.live.start path.
        const destination = hasChrome && !tabSource ? await resolveLiveBrowsedTab() : browsedTab;
        if (!destination?.id || !destination.url || unavailablePageHint(destination.url)) {
          throw new Error(t("live.pageUnavailable"));
        }
        const liveSource =
          !agentSource && hasChrome
            ? createChromeAgentSource(destination.id)
            : (source ?? historySource);
        if (!liveSource?.startLive) {
          throw new Error(t("chat.error.draftTaskCreate"));
        }

        setLiveState({
          status: "connecting",
          conversationId,
          tabId: destination.id,
          pageUrl: destination.url,
          model: proposal.recommendedModel,
          isDuplex: proposal.recommendedMode === "duplex",
          supportsTextInput: proposal.recommendedMode !== "duplex",
          framesSent: 0,
          turnsCompleted: 0,
          toolCallsExecuted: 0,
          duplicateToolCallsSkipped: 0,
          microphoneEnabled: false,
        });

        const existingRun = sessionRef.current;
        const canReuse =
          existingRun &&
          (existingRun.run.status === "created" ||
            ["completed", "failed", "aborted"].includes(existingRun.run.status));
        const started = await liveSource.startLive({
          conversationId,
          ...(canReuse ? { runId: existingRun.run.id } : {}),
          recommendedMode: proposal.recommendedMode,
        });
        liveStateRef.current = started.live;
        setLiveState(started.live);
        sessionRef.current = started.snapshot;
        setSession(started.snapshot);
        rememberRun(
          started.snapshot.run.id,
          started.snapshot.run.target?.tabId,
          started.snapshot.conversation.id,
        );
        replaceHistoryEntry(started.snapshot);
        if (started.live.status !== "active") {
          setLiveHandoffCardStates((prev) => ({
            ...prev,
            [proposal.proposalId]: { status: "pending" },
          }));
          return;
        }
        setLiveHandoffCardStates((prev) => ({
          ...prev,
          [proposal.proposalId]: { status: "accepted" },
        }));

        // 3. Seamless continuation:
        // - For duplex voice mode, trigger the user-gesture mic permission / capture flow.
        // - For live text+video mode, auto-forward `initialGoal` into Live via agent.live.send.
        if (started.live.isDuplex || proposal.recommendedMode === "duplex") {
          handleToggleLiveMic();
        } else if (proposal.initialGoal?.trim() && liveSource.sendLive) {
          const sent = await liveSource
            .sendLive({
              text: proposal.initialGoal.trim(),
              conversationId: started.snapshot.conversation.id,
              runId: started.snapshot.run.id,
            })
            .catch(() => undefined);
          if (sent) {
            liveStateRef.current = sent.live;
            setLiveState(sent.live);
            sessionRef.current = sent.snapshot;
            setSession(sent.snapshot);
            replaceHistoryEntry(sent.snapshot);
          }
        }
      } catch (cause) {
        if (
          isLiveUserStopAbortError(cause) ||
          liveStateRef.current.status === "stopping" ||
          liveStateRef.current.status === "idle"
        ) {
          setError(undefined);
          setLiveHandoffCardStates((prev) => ({
            ...prev,
            [proposal.proposalId]: { status: "pending" },
          }));
          setLiveState((prev) => ({
            ...prev,
            status: "idle",
            stopReason: "user_stopped",
            error: undefined,
          }));
          return;
        }
        const message = errorText(cause, t("chat.error.draftTaskCreate"), t);
        setLiveHandoffCardStates((prev) => ({
          ...prev,
          [proposal.proposalId]: { status: "pending", error: message },
        }));
        setLiveState((prev) =>
          prev.status === "connecting"
            ? {
                status: "idle",
                framesSent: 0,
                turnsCompleted: 0,
                toolCallsExecuted: 0,
                duplicateToolCallsSkipped: 0,
                microphoneEnabled: false,
                error: message,
              }
            : prev,
        );
      }
    },
    [
      activeSource,
      agentSource,
      browsedTab,
      conversationId,
      handleToggleLiveMic,
      hasChrome,
      historySource,
      liveConfigured,
      liveUnconfiguredErrorMessage,
      rememberRun,
      replaceHistoryEntry,
      resolveLiveBrowsedTab,
      sessionRef,
      setError,
      setPageNotice,
      setSession,
      source,
      t,
      tabSource,
    ],
  );

  const handleDeclineLiveHandoff = useCallback(
    async (proposal: LiveHandoffProposalPayload) => {
      setLiveHandoffCardStates((prev) => ({
        ...prev,
        [proposal.proposalId]: { status: "declined" },
      }));
      const declineSource = activeSource ?? source ?? historySource;
      if (declineSource?.declineLiveHandoff) {
        await declineSource.declineLiveHandoff(conversationId).catch(() => undefined);
      }
    },
    [activeSource, conversationId, historySource, source],
  );

  const isManualLiveRunning =
    liveState.status === "connecting" ||
    liveState.status === "active" ||
    liveState.status === "stopping";
  const isManualLiveEngaged =
    isManualLiveRunning &&
    (!liveState.conversationId || liveState.conversationId === conversationId);
  const visiblePendingLiveReply =
    pendingCommittedLiveReply &&
    !session?.messages.some((m) => m.id === pendingCommittedLiveReply.messageId)
      ? pendingCommittedLiveReply.text
      : undefined;
  const hasManualLiveStreamFooter =
    isManualLiveEngaged &&
    Boolean(
      liveState.liveUserTranscript?.trim() ||
        liveState.streamingText?.trim() ||
        visiblePendingLiveReply ||
        liveState.turnPhase === "responding" ||
        liveState.turnPhase === "tool",
    );

  const trySendLiveDraft = useCallback(
    async (text: string): Promise<"not-live" | "sent" | "failed"> => {
      if (liveStateRef.current.status !== "active") return "not-live";
      const liveSource = activeSource ?? source ?? historySource;
      if (!liveSource?.sendLive) return "failed";
      setError(undefined);
      try {
        const result = await liveSource.sendLive({
          text,
          conversationId: liveStateRef.current.conversationId,
          runId: liveStateRef.current.runId,
        });
        setLiveState(result.live);
        sessionRef.current = result.snapshot;
        setSession(result.snapshot);
        rememberRun(
          result.snapshot.run.id,
          result.snapshot.run.target?.tabId,
          result.snapshot.conversation.id,
        );
        replaceHistoryEntry(result.snapshot);
        return "sent";
      } catch (cause) {
        if (!isLiveUserStopAbortError(cause)) {
          setError(errorText(cause, t("chat.error.draftTaskCreate"), t));
        }
        if (liveSource.getLiveState) {
          void liveSource
            .getLiveState()
            .then((freshLive) => {
              if (freshLive) setLiveState(freshLive);
            })
            .catch(() => undefined);
        }
        return "failed";
      }
    },
    [
      activeSource,
      historySource,
      rememberRun,
      replaceHistoryEntry,
      sessionRef,
      setError,
      setSession,
      source,
      t,
    ],
  );

  const clearLiveRetryError = useCallback(() => {
    setLiveRetryError(undefined);
  }, []);

  const handleRetryLive = useCallback(() => {
    setLiveRetryError(undefined);
    handleToggleLive();
  }, [handleToggleLive]);

  return {
    liveState,
    liveRetryError,
    clearLiveRetryError,
    handleRetryLive,
    liveFramePreview,
    liveMicEnabled,
    liveMicBusy,
    liveMicLevel,
    liveMicError,
    setLiveMicError,
    liveSpeakerMuted,
    liveSendingText,
    liveHandoffCardStates,
    isManualLiveRunning,
    isManualLiveEngaged,
    visiblePendingLiveReply,
    hasManualLiveStreamFooter,
    trySendLiveDraft,
    handleLiveSendText,
    handleToggleLiveMic,
    handleToggleLiveSpeaker,
    handleToggleLive,
    handleAcceptLiveHandoff,
    handleDeclineLiveHandoff,
    openMicPermissionPopup,
  };
}
