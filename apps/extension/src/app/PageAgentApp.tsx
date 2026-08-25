import {
  type AgentEnvironmentContext,
  type AgentSessionSnapshot,
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
  type PageLayoutSettings,
  type QueuedInstruction,
  type QueuedInstructionId,
  type ResearchAnchorRecord,
  type RunEventType,
  SettingsSnapshotSchema,
  type ShortcutSettings,
  type TextQuoteAnchor,
} from "@web-assist/contracts";
import { Languages, MessageSquareText, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AgentSource, chromeAgentSource } from "../features/agent/source";
import { ArtifactPreviewDialog } from "../features/artifacts/preview";
import type { ResolvedArtifact } from "../features/artifacts/service";
import { type ArtifactSource, chromeArtifactSource } from "../features/artifacts/source";
import { browserSpeech, TtsService } from "../features/audio/tts";
import { RegionCapture } from "../features/capture/RegionCapture";
import {
  chromeScreenshotCaptureSource,
  type NormalizedCaptureRegion,
  type ScreenshotCaptureSource,
  type ScreenshotFrame,
} from "../features/capture/source";
import { appendAttachments } from "../features/chat/AttachmentTray";
import { ChatShell } from "../features/chat/ChatShell";
import { projectHistoryForDisplay } from "../features/chat/history-display";
import {
  clampLauncher,
  clampPanel,
  createDefaultLauncher,
  createDefaultPanel,
  type LauncherPosition,
  moveLauncher,
  movePanel,
  type PanelGeometry,
  resizePanel,
} from "../features/chat/panel-geometry";
import { CompanionClient } from "../features/companion/client";
import {
  type PageToast,
  PageToastViewport,
  pageToastForTransition,
} from "../features/notifications/page-toasts";
import { TabStatusController } from "../features/notifications/tab-status";
import { AnnotationManager } from "../features/research/AnnotationManager";
import { AnnotationEditor } from "../features/research/annotation-editor";
import {
  createBrowserAnnotationRenderer,
  ResearchAnchorRenderer,
} from "../features/research/annotation-renderer";
import {
  positionResearchPopover,
  type ResearchPopoverPosition,
} from "../features/research/floating-position";
import { InlineAgentCard, TranslationCard } from "../features/research/inline-agent";
import { SelectionToolbar } from "../features/research/selection-toolbar";
import { chromeResearchSource, type ResearchSource } from "../features/research/source";
import { createTextQuote, resolveTextQuote } from "../features/research/text-quote";
import { chromeExtensionSource, type ExtensionSource } from "../features/shell/source";
import styles from "../styles/tokens.css?inline";

const tts = new TtsService(new CompanionClient(), browserSpeech);
const CONFIGURATION_ERROR = "请先配置活动模型服务";
const START_ERROR = "Agent 启动失败，请检查模型连接后重试";
const resumableStatuses = new Set<AgentSessionSnapshot["run"]["status"]>([
  "created",
  "completed",
  "failed",
  "aborted",
]);
const activeRunStatuses = new Set<AgentSessionSnapshot["run"]["status"]>([
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
]);
const defaultShortcuts = SettingsSnapshotSchema.parse({
  providers: { profiles: [] },
  enhancedControl: { enabled: false },
}).shortcuts;

function matchesShortcut(event: KeyboardEvent, shortcut: string): boolean {
  const parts = shortcut.toLowerCase().split("+");
  const key = parts.at(-1);
  const modifiers = new Set(parts.slice(0, -1));
  return (
    event.key.toLowerCase() === key &&
    event.ctrlKey === modifiers.has("ctrl") &&
    event.altKey === modifiers.has("alt") &&
    event.shiftKey === modifiers.has("shift") &&
    event.metaKey === modifiers.has("meta")
  );
}

function acceptsTextInput(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement &&
      (target.isContentEditable || Boolean(target.closest(".wa-root, [data-web-assist-root]"))))
  );
}

function visibleError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const message = error.message.trim();
  return /[\u3400-\u9fff]/u.test(message) && !/(api.?key|token|secret|authorization)/i.test(message)
    ? message
    : fallback;
}

type QueueActionSource = Pick<
  AgentSource,
  "steerQueued" | "updateQueued" | "removeQueued" | "reorderQueue"
>;
type QueueUpdater = (update: (current: QueuedInstruction[]) => QueuedInstruction[]) => void;

function createQueueActionHandlers(
  source: QueueActionSource,
  runId: AgentSessionSnapshot["run"]["id"],
  updateQueue: QueueUpdater,
  setError: (error: string | undefined) => void,
) {
  const run = <Result,>(
    operation: () => Promise<Result>,
    update: (current: QueuedInstruction[], result: Result) => QueuedInstruction[],
    fallback: string,
  ) => {
    setError(undefined);
    void Promise.resolve()
      .then(operation)
      .then((result) => updateQueue((current) => update(current, result)))
      .catch((error: unknown) => setError(visibleError(error, fallback)));
  };
  return {
    steer(instructionId: QueuedInstructionId) {
      run(
        () => source.steerQueued(runId, instructionId),
        (current) => current.filter(({ id }) => id !== instructionId),
        "无法立即调整方向",
      );
    },
    update(instructionId: QueuedInstructionId, content: string) {
      run(
        () => source.updateQueued(runId, instructionId, content),
        (current, updated) => current.map((item) => (item.id === updated.id ? updated : item)),
        "无法编辑队列项",
      );
    },
    remove(instructionId: QueuedInstructionId) {
      run(
        () => source.removeQueued(runId, instructionId),
        (current) => current.filter(({ id }) => id !== instructionId),
        "无法删除队列项",
      );
    },
    reorder(instructionIds: QueuedInstructionId[]) {
      run(
        () => source.reorderQueue(runId, instructionIds),
        (_current, reordered) => reordered,
        "无法调整队列顺序",
      );
    },
  };
}

interface SelectionState {
  range: Range;
  anchor: TextQuoteAnchor;
  text: string;
  position: ResearchPopoverPosition;
  toolbarPosition: ResearchPopoverPosition;
}

function environmentForSelection(selection: SelectionState): AgentEnvironmentContext {
  const ancestor = selection.range.commonAncestorContainer;
  const element = ancestor instanceof Element ? ancestor : ancestor.parentElement;
  const elementText = element?.textContent?.replace(/\s+/g, " ").trim().slice(0, 500);
  return {
    selection: {
      text: selection.text.slice(0, 20_000),
      ...(element === null || element === undefined
        ? {}
        : { elementTag: element.tagName.toLowerCase() }),
      ...(elementText ? { elementText } : {}),
    },
  };
}

interface PanelInteraction {
  kind: "move" | "resize";
  pointerX: number;
  pointerY: number;
  panel: PanelGeometry;
}

interface LauncherInteraction {
  pointerX: number;
  pointerY: number;
  launcher: LauncherPosition;
}

interface InlineAgentState {
  mode: "question" | "loading" | "answer";
  selectedText: string;
  position: ResearchPopoverPosition;
  attachments: File[];
  anchor?: TextQuoteAnchor;
  researchAnchorId?: ResearchAnchorRecord["id"];
  response?: string;
  queueError?: string;
  session?: AgentSessionSnapshot;
  queuedInstructions?: QueuedInstruction[];
  size?: { width: number; height: number };
}

interface TranslationCardState {
  mode: "loading" | "answer" | "error";
  selectedText: string;
  position: ResearchPopoverPosition;
  size?: { width: number; height: number };
  anchor?: TextQuoteAnchor;
  researchAnchorId?: ResearchAnchorRecord["id"];
  response?: string;
  error?: string;
}

function inlineStateFromSnapshot(
  current: InlineAgentState,
  snapshot: AgentSessionSnapshot,
): InlineAgentState {
  const response = [...snapshot.messages]
    .reverse()
    .find((message) => message.role === "assistant" && message.content.trim())?.content;
  const running = [
    "created",
    "running",
    "waiting_model",
    "waiting_tool",
    "waiting_document",
  ].includes(snapshot.run.status);
  return {
    ...current,
    mode: running ? "loading" : "answer",
    session: snapshot,
    ...(response === undefined ? {} : { response }),
  };
}

function withoutInlineQueueError(current: InlineAgentState): InlineAgentState {
  const next = { ...current };
  delete next.queueError;
  return next;
}

function viewportSize() {
  return { width: window.innerWidth, height: window.innerHeight };
}

function clampResearchCard<
  T extends { position: ResearchPopoverPosition; size?: { width: number; height: number } },
>(
  current: T,
  defaults: {
    width: number;
    height: number;
    minWidth: number;
    minHeight: number;
    maxWidth: number;
  },
): T {
  const viewport = viewportSize();
  const minimumWidth = Math.min(defaults.minWidth, Math.max(0, viewport.width - 16));
  const minimumHeight = Math.min(defaults.minHeight, Math.max(0, viewport.height - 16));
  const width = current.size
    ? Math.min(
        Math.max(minimumWidth, current.size.width),
        Math.min(defaults.maxWidth, Math.max(minimumWidth, viewport.width - 16)),
      )
    : defaults.width;
  const height = current.size
    ? Math.min(
        Math.max(minimumHeight, current.size.height),
        Math.max(minimumHeight, viewport.height - 16),
      )
    : defaults.height;
  const position =
    current.position.alignment === "left"
      ? {
          ...current.position,
          x: Math.min(Math.max(8, current.position.x), Math.max(8, viewport.width - width - 8)),
          y: Math.min(Math.max(8, current.position.y), Math.max(8, viewport.height - height - 8)),
        }
      : current.position;
  return {
    ...current,
    position,
    ...(current.size === undefined ? {} : { size: { width, height } }),
  };
}

function isWebAssistEvent(event: Event): boolean {
  return event
    .composedPath()
    .some(
      (target) => target instanceof Element && target.matches(".wa-root, [data-web-assist-root]"),
    );
}

function rangeForShellSelection(text: string): Range | undefined {
  const selection = document.getSelection();
  if (selection && selection.rangeCount > 0) {
    const selectedRange = selection.getRangeAt(0);
    if (selectedRange.toString() === text) return selectedRange.cloneRange();
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      return parent?.closest("script, style, textarea, select, [data-web-assist-root], .wa-root")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) continue;
    const offset = node.data.indexOf(text);
    if (offset < 0) continue;
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + text.length);
    return range;
  }
  return undefined;
}

function shellPopoverPosition(range?: Range): ResearchPopoverPosition {
  const bounds = range?.getBoundingClientRect?.() ?? {
    left: window.innerWidth / 2,
    top: window.innerHeight / 2,
    bottom: window.innerHeight / 2,
    width: 0,
  };
  return positionResearchPopover(bounds, window.innerWidth);
}

export function PageAgentApp({
  researchSource,
  agentSource,
  artifactSource,
  extensionSource,
  ttsSource,
  captureSource,
}: {
  researchSource?: ResearchSource;
  agentSource?: AgentSource;
  artifactSource?: ArtifactSource;
  extensionSource?: ExtensionSource;
  ttsSource?: Pick<TtsService, "speak">;
  captureSource?: ScreenshotCaptureSource;
}) {
  const source = researchSource ?? chromeResearchSource;
  const artifacts =
    artifactSource ?? (typeof chrome === "undefined" ? undefined : chromeArtifactSource);
  const browserAgentSource =
    agentSource ?? (typeof chrome === "undefined" ? undefined : chromeAgentSource);
  const browserExtensionSource =
    extensionSource ?? (typeof chrome === "undefined" ? undefined : chromeExtensionSource);
  const speech = ttsSource ?? tts;
  const browserCaptureSource =
    captureSource ?? (typeof chrome === "undefined" ? undefined : chromeScreenshotCaptureSource);
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pageUrl, setPageUrl] = useState(() => location.href);
  const [messages, setMessages] = useState<CanonicalMessage[]>([]);
  const [session, setSession] = useState<AgentSessionSnapshot>();
  const [conversations, setConversations] = useState<AgentSessionSnapshot[]>([]);
  const [queuedInstructions, setQueuedInstructions] = useState<QueuedInstruction[]>([]);
  const [agentError, setAgentError] = useState<string>();
  const [providerConfigured, setProviderConfigured] = useState<boolean>();
  const [recoveryPending, setRecoveryPending] = useState(false);
  const [historyDisplayMode, setHistoryDisplayMode] = useState<"context" | "full">("context");
  const [showUsageStats, setShowUsageStats] = useState(false);
  const [usageLimits, setUsageLimits] = useState({ maxTurns: 2_000, contextWindow: 1_000_000 });
  const [shortcuts, setShortcuts] = useState<ShortcutSettings>(defaultShortcuts);
  const [panel, setPanel] = useState<PanelGeometry>(() => createDefaultPanel(viewportSize()));
  const [panelInteraction, setPanelInteraction] = useState<PanelInteraction>();
  const [launcher, setLauncher] = useState<LauncherPosition>(() =>
    createDefaultLauncher(viewportSize()),
  );
  const [launcherInteraction, setLauncherInteraction] = useState<LauncherInteraction>();
  const [selection, setSelection] = useState<SelectionState>();
  const [editingAnnotation, setEditingAnnotation] = useState(false);
  const [managingAnnotations, setManagingAnnotations] = useState(false);
  const [inlineAgent, setInlineAgent] = useState<InlineAgentState>();
  const [translationCard, setTranslationCard] = useState<TranslationCardState>();
  const [previewArtifact, setPreviewArtifact] = useState<ResolvedArtifact>();
  const [pageToasts, setPageToasts] = useState<PageToast[]>([]);
  const [captureFrame, setCaptureFrame] = useState<ScreenshotFrame>();
  const [captureAttachments, setCaptureAttachments] = useState<File[]>([]);
  const [annotations, setAnnotations] = useState<
    Awaited<ReturnType<ResearchSource["listAnnotations"]>>
  >([]);
  const [researchAnchors, setResearchAnchors] = useState<ResearchAnchorRecord[]>([]);
  const [researchLayoutRevision, setResearchLayoutRevision] = useState(0);
  const selectedRunId = useRef<string | undefined>(undefined);
  const readinessRequest = useRef(0);
  const pageLayout = useRef<PageLayoutSettings>({});
  const launcherMoved = useRef(false);
  const launcherDraggedAt = useRef(0);
  const knownRuns = useRef(new Map<string, AgentSessionSnapshot["run"]>());
  const renderer = useMemo(
    () => createBrowserAnnotationRenderer(shortcuts.highlightEngine),
    [shortcuts.highlightEngine],
  );
  const researchAnchorRenderer = useMemo(() => new ResearchAnchorRenderer(), []);
  const tabStatus = useMemo(() => new TabStatusController(document), []);
  const refreshReadiness = useCallback(async () => {
    const requestId = ++readinessRequest.current;
    try {
      const readiness = await browserExtensionSource?.readiness();
      if (!readiness || requestId !== readinessRequest.current) return;
      setProviderConfigured(readiness.providerConfigured);
      setHistoryDisplayMode(readiness.historyDisplayMode);
      setShowUsageStats(readiness.showUsageStats);
      setUsageLimits({
        maxTurns: readiness.maxTurns,
        contextWindow: readiness.contextWindow,
      });
      setShortcuts(readiness.shortcuts);
      if (readiness.pageLayout) {
        const restored: PageLayoutSettings = {};
        if (readiness.pageLayout.panel) {
          const nextPanel = clampPanel(readiness.pageLayout.panel, viewportSize());
          restored.panel = nextPanel;
          setPanel(nextPanel);
        }
        if (readiness.pageLayout.launcher) {
          const nextLauncher = clampLauncher(readiness.pageLayout.launcher, viewportSize());
          restored.launcher = nextLauncher;
          setLauncher(nextLauncher);
        }
        pageLayout.current = restored;
      }
    } catch {
      // Keep the last known settings when the background is temporarily unavailable.
    }
  }, [browserExtensionSource]);
  const selectSnapshot = useCallback(
    (snapshot: AgentSessionSnapshot | undefined) => {
      selectedRunId.current = snapshot?.run.id;
      setSession(snapshot);
      setMessages(projectHistoryForDisplay(snapshot?.messages ?? [], historyDisplayMode));
    },
    [historyDisplayMode],
  );
  const upsertSnapshot = useCallback((snapshot: AgentSessionSnapshot) => {
    setConversations((current) =>
      [
        snapshot,
        ...current.filter(({ conversation }) => conversation.id !== snapshot.conversation.id),
      ].sort((left, right) => right.conversation.updatedAt - left.conversation.updatedAt),
    );
  }, []);
  const dismissPageToast = useCallback((id: string) => {
    setPageToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);
  const pushPageToast = useCallback((kind: PageToast["kind"], title: string) => {
    const toast: PageToast = { id: `local:${crypto.randomUUID()}`, kind, title };
    setPageToasts((current) => [...current, toast].slice(-4));
  }, []);
  const beginRegionCapture = useCallback(async () => {
    if (!browserCaptureSource) return;
    const rootNode = rootRef.current?.getRootNode();
    const host =
      rootNode instanceof ShadowRoot && rootNode.host instanceof HTMLElement
        ? rootNode.host
        : undefined;
    const previousVisibility = host?.style.visibility;
    if (host) host.style.visibility = "hidden";
    try {
      setCaptureFrame(await browserCaptureSource.capture(shortcuts.screenshotMode));
    } catch (error) {
      pushPageToast("error", visibleError(error, "无法开始截图，请检查页面权限后重试"));
    } finally {
      if (host) host.style.visibility = previousVisibility ?? "";
    }
  }, [browserCaptureSource, pushPageToast, shortcuts.screenshotMode]);
  const highlightRange = useCallback(
    (range: Range) => {
      try {
        const anchor = createTextQuote(range);
        void source
          .createAnnotation({
            pageUrl: location.href,
            anchor,
            color: shortcuts.highlightColor,
          })
          .then((annotation) => {
            setAnnotations((current) => [...current, annotation]);
            pushPageToast("success", "已高亮选中文本");
          })
          .catch(() => pushPageToast("error", "高亮失败，请重新选择文本后重试"));
      } catch {
        pushPageToast("error", "高亮失败，请重新选择文本后重试");
      }
    },
    [pushPageToast, shortcuts.highlightColor, source],
  );
  const speakSelection = useCallback(
    (text: string) => {
      void speech
        .speak(text)
        .then(() => pushPageToast("success", "朗读已完成"))
        .catch(() => pushPageToast("error", "朗读失败，请检查语音服务后重试"));
    },
    [pushPageToast, speech],
  );
  const observeLiveRun = useCallback(
    (run: AgentSessionSnapshot["run"], eventType?: RunEventType) => {
      const previous = knownRuns.current.get(run.id);
      knownRuns.current.set(run.id, run);
      if (!previous) return;
      const toast = pageToastForTransition(previous, run, eventType);
      if (!toast) return;
      setPageToasts((current) =>
        current.some(({ id }) => id === toast.id) ? current : [...current, toast].slice(-4),
      );
    },
    [],
  );
  useEffect(() => {
    if (!session || !browserAgentSource) {
      setQueuedInstructions([]);
      return;
    }
    let active = true;
    void browserAgentSource
      .listQueue(session.run.id)
      .then((items) => {
        if (active) setQueuedInstructions(items);
      })
      .catch(() => {
        if (active) setQueuedInstructions([]);
      });
    return () => {
      active = false;
    };
  }, [browserAgentSource, session]);
  useEffect(() => {
    const inlineRunId = inlineAgent?.session?.run.id;
    if (!inlineRunId || !browserAgentSource) return;
    let active = true;
    void browserAgentSource
      .listQueue(inlineRunId)
      .then((items) => {
        if (!active) return;
        setInlineAgent((current) =>
          current?.session?.run.id === inlineRunId
            ? { ...current, queuedInstructions: items }
            : current,
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [browserAgentSource, inlineAgent?.session?.run.id]);
  const savePageLayout = useCallback(() => {
    void browserExtensionSource?.savePageLayout?.(pageLayout.current).catch(() => undefined);
  }, [browserExtensionSource]);
  useEffect(() => {
    const handleResize = () => {
      setPanel((current) => {
        const next = clampPanel(current, viewportSize());
        if (pageLayout.current.panel) pageLayout.current = { ...pageLayout.current, panel: next };
        return next;
      });
      setLauncher((current) => {
        const next = clampLauncher(current, viewportSize());
        if (pageLayout.current.launcher) {
          pageLayout.current = { ...pageLayout.current, launcher: next };
        }
        return next;
      });
      setInlineAgent((current) =>
        current
          ? clampResearchCard(current, {
              width: 320,
              height: 280,
              minWidth: 320,
              minHeight: 280,
              maxWidth: 640,
            })
          : current,
      );
      setTranslationCard((current) =>
        current
          ? clampResearchCard(current, {
              width: 340,
              height: 240,
              minWidth: 280,
              minHeight: 200,
              maxWidth: 600,
            })
          : current,
      );
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);
  useEffect(() => {
    if (!panelInteraction) return;
    const handleMove = (event: PointerEvent) => {
      const deltaX = event.clientX - panelInteraction.pointerX;
      const deltaY = event.clientY - panelInteraction.pointerY;
      const next =
        panelInteraction.kind === "move"
          ? movePanel(panelInteraction.panel, deltaX, deltaY, viewportSize())
          : resizePanel(panelInteraction.panel, deltaX, deltaY, viewportSize());
      pageLayout.current = { ...pageLayout.current, panel: next };
      setPanel(next);
    };
    const handleEnd = () => {
      setPanelInteraction(undefined);
      savePageLayout();
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleEnd, { once: true });
    window.addEventListener("pointercancel", handleEnd, { once: true });
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
    };
  }, [panelInteraction, savePageLayout]);
  useEffect(() => {
    if (!launcherInteraction) return;
    launcherMoved.current = false;
    const handleMove = (event: PointerEvent) => {
      const deltaX = event.clientX - launcherInteraction.pointerX;
      const deltaY = event.clientY - launcherInteraction.pointerY;
      if (Math.abs(deltaX) + Math.abs(deltaY) >= 4) launcherMoved.current = true;
      const next = moveLauncher(launcherInteraction.launcher, deltaX, deltaY, viewportSize());
      pageLayout.current = { ...pageLayout.current, launcher: next };
      setLauncher(next);
    };
    const handleEnd = () => {
      setLauncherInteraction(undefined);
      if (!launcherMoved.current) return;
      launcherDraggedAt.current = Date.now();
      savePageLayout();
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleEnd, { once: true });
    window.addEventListener("pointercancel", handleEnd, { once: true });
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
    };
  }, [launcherInteraction, savePageLayout]);
  useEffect(() => {
    void refreshReadiness();
  }, [refreshReadiness]);
  useEffect(() => {
    if (open) void refreshReadiness();
  }, [open, refreshReadiness]);
  useEffect(() => {
    const refresh = () => void refreshReadiness();
    window.addEventListener("web-assist:settings-changed", refresh);
    return () => window.removeEventListener("web-assist:settings-changed", refresh);
  }, [refreshReadiness]);
  useEffect(() => {
    if (session) setMessages(projectHistoryForDisplay(session.messages, historyDisplayMode));
  }, [historyDisplayMode, session]);
  useEffect(() => {
    if (!session || !browserAgentSource) {
      setRecoveryPending(false);
      return;
    }
    let active = true;
    void browserAgentSource
      .recoveryPending(session.run.id)
      .then((pending) => {
        if (active) setRecoveryPending(pending);
      })
      .catch(() => {
        if (active) setRecoveryPending(false);
      });
    return () => {
      active = false;
    };
  }, [browserAgentSource, session]);
  useEffect(() => {
    if (!browserAgentSource) return;
    let active = true;
    let hydrated = false;
    const pendingRuns: Array<{
      run: AgentSessionSnapshot["run"];
      eventType?: RunEventType;
    }> = [];
    const processRun = (run: AgentSessionSnapshot["run"], eventType?: RunEventType) => {
      if (!hydrated) {
        pendingRuns.push({ run, ...(eventType === undefined ? {} : { eventType }) });
        return;
      }
      observeLiveRun(run, eventType);
      void browserAgentSource
        .get(run.id)
        .then((updated) => {
          if (!active || !updated) return;
          upsertSnapshot(updated);
          if (selectedRunId.current === run.id) selectSnapshot(updated);
          setInlineAgent((current) =>
            current?.session?.conversation.id === updated.conversation.id
              ? inlineStateFromSnapshot(current, updated)
              : current,
          );
          void browserAgentSource
            .listQueue(updated.run.id)
            .then((items) =>
              setInlineAgent((current) =>
                current?.session?.conversation.id === updated.conversation.id
                  ? { ...current, queuedInstructions: items }
                  : current,
              ),
            )
            .catch(() => undefined);
        })
        .catch(() => undefined);
    };
    void Promise.all([browserAgentSource.current(), browserAgentSource.list()])
      .then(([current, listed]) => {
        if (!active) return;
        knownRuns.current = new Map(listed.map(({ run }) => [run.id, run]));
        if (current) knownRuns.current.set(current.run.id, current.run);
        setConversations(
          [...listed].sort(
            (left, right) => right.conversation.updatedAt - left.conversation.updatedAt,
          ),
        );
        if (!selectedRunId.current) selectSnapshot(current ?? listed[0]);
        hydrated = true;
        for (const pending of pendingRuns.splice(0)) {
          processRun(pending.run, pending.eventType);
        }
      })
      .catch(() => undefined);
    const unsubscribe = browserAgentSource.subscribe(processRun);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [browserAgentSource, observeLiveRun, selectSnapshot, upsertSnapshot]);
  useEffect(() => {
    tabStatus.update(conversations.map(({ run }) => run));
  }, [conversations, tabStatus]);
  useEffect(() => () => tabStatus.dispose(), [tabStatus]);
  useEffect(() => {
    let previous = location.href;
    const refresh = () => {
      if (location.href === previous) return;
      previous = location.href;
      setPageUrl(previous);
      setSelection(undefined);
      setEditingAnnotation(false);
      setInlineAgent(undefined);
    };
    window.addEventListener("popstate", refresh);
    const interval = window.setInterval(refresh, 400);
    return () => {
      window.removeEventListener("popstate", refresh);
      window.clearInterval(interval);
    };
  }, []);
  useEffect(() => {
    let active = true;
    void Promise.all([source.listAnnotations(pageUrl), source.listResearchAnchors(pageUrl)])
      .then(([loadedAnnotations, loadedResearchAnchors]) => {
        if (!active) return;
        setAnnotations(loadedAnnotations);
        setResearchAnchors(loadedResearchAnchors);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [pageUrl, source]);
  useEffect(() => {
    renderer.render(annotations, document.body);
    return () => renderer.clear();
  }, [annotations, renderer]);
  useEffect(() => {
    researchAnchorRenderer.render(researchAnchors, document.body);
    return () => researchAnchorRenderer.clear();
  }, [researchAnchorRenderer, researchAnchors]);
  useEffect(() => {
    const relayout = () => setResearchLayoutRevision((current) => current + 1);
    window.addEventListener("resize", relayout);
    document.addEventListener("scroll", relayout, true);
    return () => {
      window.removeEventListener("resize", relayout);
      document.removeEventListener("scroll", relayout, true);
    };
  }, []);
  useEffect(() => {
    const captureSelection = (event: Event) => {
      if (isWebAssistEvent(event)) return;
      const current = document.getSelection();
      if (!current || current.isCollapsed || current.rangeCount === 0) {
        setSelection(undefined);
        return;
      }
      const range = current.getRangeAt(0).cloneRange();
      try {
        const anchor = createTextQuote(range);
        const bounds =
          typeof range.getBoundingClientRect === "function"
            ? range.getBoundingClientRect()
            : { left: 0, top: 0, bottom: 0, width: 0 };
        setSelection({
          range,
          anchor,
          text: anchor.exact,
          position: positionResearchPopover(bounds, window.innerWidth),
          toolbarPosition: positionResearchPopover(bounds, window.innerWidth, {
            alignment: "left",
            width: 228,
          }),
        });
      } catch {
        setSelection(undefined);
      }
    };
    document.addEventListener("pointerup", captureSelection);
    document.addEventListener("keyup", captureSelection);
    return () => {
      document.removeEventListener("pointerup", captureSelection);
      document.removeEventListener("keyup", captureSelection);
    };
  }, []);
  const addLocalUserMessage = useCallback(
    (content: string, artifactIds: CanonicalMessage["artifactIds"] = []) => {
      const now = Date.now();
      setMessages((current) => [
        ...current,
        CanonicalMessageSchema.parse({
          id: createId("message"),
          conversationId: current[0]?.conversationId ?? createId("conversation"),
          role: "user",
          content,
          artifactIds,
          createdAt: now,
          updatedAt: now,
        }),
      ]);
    },
    [],
  );
  const openSettings = useCallback(() => {
    void browserExtensionSource
      ?.openSettings()
      .catch(() => pushPageToast("error", "无法打开设置，请重新加载扩展后重试"));
  }, [browserExtensionSource, pushPageToast]);
  const visibleAgentError =
    agentError ??
    (session?.run.status === "failed" ? "Agent 运行失败，请检查模型配置和网络后重试" : undefined);
  const sendMessage = useCallback(
    (content: string, files: File[] = [], forceNew = false): boolean => {
      setAgentError(undefined);
      if (providerConfigured === false) {
        setAgentError(CONFIGURATION_ERROR);
        openSettings();
        return false;
      }
      const environment = selection ? environmentForSelection(selection) : undefined;
      void Promise.all(files.map((file) => artifacts?.create(file)))
        .then((created) => created.flatMap((artifact) => (artifact ? [artifact.id] : [])))
        .then((artifactIds) => {
          if (!browserAgentSource) {
            addLocalUserMessage(content, artifactIds);
            return undefined;
          }
          const draftRunId =
            !forceNew && session && resumableStatuses.has(session.run.status)
              ? session.run.id
              : undefined;
          if (environment !== undefined) {
            return browserAgentSource.start(content, draftRunId, artifactIds, environment);
          }
          return artifactIds.length > 0
            ? browserAgentSource.start(content, draftRunId, artifactIds)
            : browserAgentSource.start(content, draftRunId);
        })
        .then((started) => {
          if (!started || !browserAgentSource) return;
          selectSnapshot(started);
          upsertSnapshot(started);
          void browserAgentSource
            .get(started.run.id)
            .then((latest) => {
              if (!latest) return;
              selectSnapshot(latest);
              upsertSnapshot(latest);
            })
            .catch(() => undefined);
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : "";
          if (/no active provider|配置.*模型/i.test(message)) {
            setProviderConfigured(false);
            setAgentError(CONFIGURATION_ERROR);
            openSettings();
            return;
          }
          setAgentError(visibleError(error, START_ERROR));
        });
      return true;
    },
    [
      addLocalUserMessage,
      artifacts,
      browserAgentSource,
      openSettings,
      providerConfigured,
      selectSnapshot,
      selection,
      session,
      upsertSnapshot,
    ],
  );
  const completeInline = useCallback(
    (
      input: { kind: "ask"; text: string; question: string; pageUrl: string; files: File[] },
      current: InlineAgentState,
    ) => {
      if (!browserAgentSource) {
        setInlineAgent({
          ...current,
          mode: "answer",
          response: "Inline Agent 暂时无法连接浏览器后台，请稍后重试",
        });
        return false;
      }
      if (providerConfigured === false) {
        setAgentError(CONFIGURATION_ERROR);
        openSettings();
        return false;
      }
      if (current.session && activeRunStatuses.has(current.session.run.status)) {
        if (input.files.length > 0) {
          setInlineAgent({
            ...current,
            queueError: "带附件的消息请等待当前运行结束；输入与附件已保留",
          });
          return false;
        }
        const inlineRunId = current.session.run.id;
        setInlineAgent(withoutInlineQueueError({ ...current, mode: "loading" }));
        void browserAgentSource
          .enqueue(inlineRunId, input.question)
          .then((instruction) =>
            setInlineAgent((active) =>
              active && active.session?.run.id === inlineRunId
                ? {
                    ...active,
                    queuedInstructions: [...(active.queuedInstructions ?? []), instruction],
                  }
                : active,
            ),
          )
          .catch((error: unknown) =>
            setInlineAgent((active) =>
              active && active.session?.run.id === inlineRunId
                ? {
                    ...active,
                    queueError: visibleError(error, "无法加入 Inline 待运行队列"),
                  }
                : active,
            ),
          );
        return true;
      }
      if (input.files.length > 0 && !artifacts) {
        setInlineAgent({
          ...current,
          queueError: "附件服务不可用，输入与附件已保留",
        });
        return false;
      }
      const prompt = current.session
        ? input.question
        : `围绕网页选中文本完成任务。你可以使用页面工具核对证据并执行必要操作。\n\n选中文本：${input.text}\n\n任务：${input.question}`;
      const draftRunId =
        current.session && resumableStatuses.has(current.session.run.status)
          ? current.session.run.id
          : undefined;
      setInlineAgent(withoutInlineQueueError({ ...current, mode: "loading" }));
      void Promise.all(input.files.map((file) => artifacts?.create(file)))
        .then((created) => created.flatMap((artifact) => (artifact ? [artifact.id] : [])))
        .then((artifactIds) =>
          artifactIds.length > 0
            ? browserAgentSource.start(prompt, draftRunId, artifactIds)
            : browserAgentSource.start(prompt, draftRunId),
        )
        .then(async (started) => {
          const persisted =
            current.anchor && !current.researchAnchorId
              ? await source.createResearchAnchor({
                  kind: "agent",
                  pageUrl: input.pageUrl,
                  anchor: current.anchor,
                  conversationId: started.conversation.id,
                })
              : undefined;
          if (persisted) {
            setResearchAnchors((records) => [...records, persisted]);
          }
          upsertSnapshot(started);
          setInlineAgent((active) =>
            active?.selectedText === current.selectedText
              ? (() => {
                  const next = inlineStateFromSnapshot(active, started);
                  const researchAnchorId = persisted?.id ?? active.researchAnchorId;
                  const withoutAttachments = { ...next, attachments: [] };
                  return researchAnchorId === undefined
                    ? withoutAttachments
                    : { ...withoutAttachments, researchAnchorId };
                })()
              : active,
          );
        })
        .catch((error: unknown) =>
          setInlineAgent({
            ...current,
            mode: "answer",
            response: visibleError(error, "Inline Agent 启动失败，请检查模型连接后重试"),
          }),
        );
      return true;
    },
    [artifacts, browserAgentSource, openSettings, providerConfigured, source, upsertSnapshot],
  );
  const completeTranslation = useCallback(
    (
      input: { kind: "translate"; text: string; targetLanguage: string; pageUrl: string },
      current: TranslationCardState,
    ) => {
      setTranslationCard({ ...current, mode: "loading" });
      void source
        .complete(input)
        .then(async ({ text, model }) => {
          const persisted = current.anchor
            ? await source.createResearchAnchor({
                kind: "translation",
                pageUrl: input.pageUrl,
                anchor: current.anchor,
                content: text,
                model,
                targetLanguage: input.targetLanguage,
              })
            : undefined;
          if (persisted) setResearchAnchors((records) => [...records, persisted]);
          setTranslationCard((active) =>
            active?.selectedText !== current.selectedText
              ? active
              : {
                  ...current,
                  mode: "answer",
                  response: text,
                  ...(persisted === undefined ? {} : { researchAnchorId: persisted.id }),
                },
          );
        })
        .catch((error: unknown) =>
          setTranslationCard((active) =>
            active?.selectedText !== current.selectedText
              ? active
              : {
                  ...current,
                  mode: "error",
                  error: visibleError(error, "无法处理选中文本，请检查模型连接后重试"),
                },
          ),
        );
      return true;
    },
    [source],
  );
  const retryTranslation = useCallback(
    (current: TranslationCardState) => {
      const anchorId = current.researchAnchorId;
      if (!anchorId) return;
      const input = {
        kind: "translate" as const,
        text: current.selectedText,
        targetLanguage: "zh-CN",
        pageUrl: location.href,
      };
      const loading = { ...current, mode: "loading" as const };
      delete loading.error;
      setTranslationCard(loading);
      void source
        .complete(input)
        .then(async ({ text, model }) => {
          const updated = await source.updateResearchTranslation(anchorId, {
            content: text,
            model,
          });
          setResearchAnchors((records) =>
            records.map((record) => (record.id === updated.id ? updated : record)),
          );
          setTranslationCard((active) => {
            if (active?.researchAnchorId !== anchorId) return active;
            const next = { ...active, mode: "answer" as const, response: text };
            delete next.error;
            return next;
          });
        })
        .catch((error: unknown) =>
          setTranslationCard((active) =>
            active?.researchAnchorId === anchorId
              ? {
                  ...active,
                  mode: "error",
                  error: visibleError(error, "重新翻译失败，请稍后重试"),
                }
              : active,
          ),
        );
    },
    [source],
  );
  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || acceptsTextInput(event.target)) return;
      if (matchesShortcut(event, shortcuts.panel)) {
        event.preventDefault();
        setOpen((current) => !current);
        return;
      }
      if (matchesShortcut(event, shortcuts.screenshot)) {
        event.preventDefault();
        void beginRegionCapture();
        return;
      }
      if (!selection) return;
      if (matchesShortcut(event, shortcuts.translate)) {
        event.preventDefault();
        const current: TranslationCardState = {
          mode: "loading",
          selectedText: selection.text,
          position: selection.position,
          anchor: selection.anchor,
        };
        setTranslationCard(current);
        completeTranslation(
          {
            kind: "translate",
            text: selection.text,
            targetLanguage: "zh-CN",
            pageUrl: location.href,
          },
          current,
        );
        setSelection(undefined);
        return;
      }
      if (matchesShortcut(event, shortcuts.highlight)) {
        event.preventDefault();
        highlightRange(selection.range);
        setSelection(undefined);
        return;
      }
      if (matchesShortcut(event, shortcuts.note)) {
        event.preventDefault();
        setEditingAnnotation(true);
      }
    };
    document.addEventListener("keydown", handleShortcut);
    return () => document.removeEventListener("keydown", handleShortcut);
  }, [beginRegionCapture, completeTranslation, highlightRange, selection, shortcuts]);
  const downloadArtifact = (artifact: ResolvedArtifact) => {
    const url = URL.createObjectURL(artifact.blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = artifact.name ?? "web-assist-artifact";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    const handleShellCommand = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "object" || !event.detail) {
        return;
      }
      const type = "type" in event.detail ? event.detail.type : undefined;
      if (type === "web-assist.shell.open") {
        setOpen(true);
        return;
      }
      if (type === "web-assist.shell.toggle") {
        setOpen((current) => !current);
        return;
      }
      if (type === "web-assist.shell.notify") {
        const message =
          "message" in event.detail && typeof event.detail.message === "string"
            ? event.detail.message.trim()
            : "";
        const rawKind = "kind" in event.detail ? event.detail.kind : undefined;
        const kind = rawKind === "success" || rawKind === "error" ? rawKind : "info";
        if (message) pushPageToast(kind, message);
        return;
      }
      if (type === "web-assist.shell.ask-ui") {
        const question =
          "question" in event.detail && typeof event.detail.question === "string"
            ? event.detail.question.trim()
            : "";
        if (!question) return;
        setOpen(true);
        sendMessage(question);
        return;
      }
      const selectionText =
        "selectionText" in event.detail && typeof event.detail.selectionText === "string"
          ? event.detail.selectionText.trim()
          : "";
      if (!selectionText) return;
      const range = rangeForShellSelection(selectionText);
      const position = shellPopoverPosition(range);
      const anchor = range ? createTextQuote(range) : undefined;
      if (type === "web-assist.shell.ask-selection") {
        setInlineAgent({
          mode: "question",
          selectedText: selectionText,
          position,
          attachments: [],
          ...(anchor === undefined ? {} : { anchor }),
        });
        setSelection(undefined);
        return;
      }
      if (type === "web-assist.shell.translate-selection") {
        const current: TranslationCardState = {
          mode: "loading",
          selectedText: selectionText,
          position,
          ...(anchor === undefined ? {} : { anchor }),
        };
        setTranslationCard(current);
        completeTranslation(
          {
            kind: "translate",
            text: selectionText,
            targetLanguage: "zh-CN",
            pageUrl: location.href,
          },
          current,
        );
        setSelection(undefined);
        return;
      }
      if (type !== "web-assist.shell.highlight-selection" || !range) return;
      highlightRange(range);
    };
    window.addEventListener("web-assist:shell-command", handleShellCommand);
    return () => window.removeEventListener("web-assist:shell-command", handleShellCommand);
  }, [completeTranslation, highlightRange, pushPageToast, sendMessage]);

  const mainQueueActions =
    session && browserAgentSource
      ? createQueueActionHandlers(
          browserAgentSource,
          session.run.id,
          setQueuedInstructions,
          setAgentError,
        )
      : undefined;
  const inlineRunId = inlineAgent?.session?.run.id;
  const inlineQueueActions =
    inlineRunId && browserAgentSource
      ? createQueueActionHandlers(
          browserAgentSource,
          inlineRunId,
          (update) =>
            setInlineAgent((current) =>
              current?.session?.run.id === inlineRunId
                ? {
                    ...current,
                    queuedInstructions: update(current.queuedInstructions ?? []),
                  }
                : current,
            ),
          (queueError) =>
            setInlineAgent((current) => {
              if (current?.session?.run.id !== inlineRunId) return current;
              if (queueError !== undefined) return { ...current, queueError };
              const next = { ...current };
              delete next.queueError;
              return next;
            }),
        )
      : undefined;
  const positionedResearchAnchors = useMemo(() => {
    void researchLayoutRevision;
    void pageUrl;
    return researchAnchors.flatMap((record) => {
      const range = resolveTextQuote(record.anchor, document.body);
      if (!range || typeof range.getBoundingClientRect !== "function") return [];
      const bounds = range.getBoundingClientRect();
      if (!Number.isFinite(bounds.right) || !Number.isFinite(bounds.top)) return [];
      return [
        {
          record,
          x: Math.max(8, Math.min(window.innerWidth - 36, bounds.right + 6)),
          y: Math.max(8, Math.min(window.innerHeight - 36, bounds.top - 2)),
        },
      ];
    });
  }, [pageUrl, researchAnchors, researchLayoutRevision]);

  const openResearchAnchor = useCallback(
    (record: ResearchAnchorRecord, x: number, y: number) => {
      const position = { x, y, placement: "bottom" as const };
      if (record.kind === "translation") {
        setTranslationCard({
          mode: "answer",
          selectedText: record.anchor.exact,
          position,
          anchor: record.anchor,
          researchAnchorId: record.id,
          response: record.content,
        });
        return;
      }
      const anchoredSession = conversations.find(
        ({ conversation }) => conversation.id === record.conversationId,
      );
      if (!anchoredSession) {
        pushPageToast("error", "未找到这段 Inline 对话，请重新加载页面后重试");
        return;
      }
      setInlineAgent(
        inlineStateFromSnapshot(
          {
            mode: "answer",
            selectedText: record.anchor.exact,
            position,
            attachments: [],
            anchor: record.anchor,
            researchAnchorId: record.id,
          },
          anchoredSession,
        ),
      );
    },
    [conversations, pushPageToast],
  );

  useEffect(() => {
    const onResearchMarkClick = (event: MouseEvent) => {
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("mark[data-web-assist-research]")
          : null;
      if (!target) return;
      const item = positionedResearchAnchors.find(
        ({ record }) => record.id === target.dataset.webAssistResearch,
      );
      if (!item) return;
      event.preventDefault();
      openResearchAnchor(item.record, item.x, item.y);
    };
    document.addEventListener("click", onResearchMarkClick);
    return () => document.removeEventListener("click", onResearchMarkClick);
  }, [openResearchAnchor, positionedResearchAnchors]);

  const runCaptureAction = (
    region: NormalizedCaptureRegion,
    action: (file: File) => void | Promise<void>,
  ) => {
    if (!browserCaptureSource || !captureFrame) return;
    void browserCaptureSource
      .crop(captureFrame, region)
      .then(action)
      .catch((error: unknown) =>
        pushPageToast("error", visibleError(error, "截图处理失败，请重新框选后重试")),
      );
  };

  return (
    <div ref={rootRef} className="wa-root wa-page-root">
      <style>{styles}</style>
      {open ? (
        <div
          className="wa-page-panel"
          style={
            window.innerWidth > 480
              ? {
                  left: panel.x,
                  top: panel.y,
                  width: panel.width,
                  height: panel.height,
                }
              : undefined
          }
        >
          <ChatShell
            messages={messages}
            status={session?.run.status ?? "paused"}
            title={session?.conversation.title ?? "新对话"}
            conversations={conversations.map(({ run, conversation }) => ({
              runId: run.id,
              title: conversation.title,
              status: run.status,
              updatedAt: conversation.updatedAt,
            }))}
            activeRunId={session?.run.id}
            configurationRequired={providerConfigured === false}
            recoveryPending={recoveryPending}
            recoveryCanResume={session?.run.status !== "uncertain"}
            usage={showUsageStats ? session?.run.usage : undefined}
            usageLimits={usageLimits}
            onConfigure={openSettings}
            onResolveRecovery={(decision) => {
              if (!session || !browserAgentSource) return;
              setAgentError(undefined);
              void browserAgentSource
                .resolveRecovery(session.run.id, decision)
                .then((resolved) => {
                  setRecoveryPending(false);
                  selectSnapshot(resolved);
                  upsertSnapshot(resolved);
                })
                .catch((error: unknown) =>
                  setAgentError(visibleError(error, "无法恢复未完成任务")),
                );
            }}
            onSelectConversation={(runId) => {
              const selected = conversations.find(({ run }) => run.id === runId);
              if (selected) selectSnapshot(selected);
            }}
            onNewConversation={() => {
              setAgentError(undefined);
              void browserAgentSource
                ?.create()
                .then((created) => {
                  selectSnapshot(created);
                  upsertSnapshot(created);
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法新建会话")));
            }}
            onRenameConversation={(runId, title) => {
              void browserAgentSource
                ?.rename(runId, title)
                .then((renamed) => {
                  upsertSnapshot(renamed);
                  if (session?.run.id === runId) selectSnapshot(renamed);
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法重命名会话")));
            }}
            onDeleteConversation={(runId) => {
              void browserAgentSource
                ?.delete(runId)
                .then(() => {
                  setConversations((current) => {
                    const remaining = current.filter(({ run }) => run.id !== runId);
                    if (session?.run.id === runId) selectSnapshot(remaining[0]);
                    return remaining;
                  });
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法删除会话")));
            }}
            onOpenSettings={openSettings}
            onCompact={
              session && browserAgentSource
                ? () => {
                    setAgentError(undefined);
                    void browserAgentSource
                      .compact(session.run.id)
                      .then((compacted) => {
                        selectSnapshot(compacted);
                        upsertSnapshot(compacted);
                      })
                      .catch((error: unknown) =>
                        setAgentError(visibleError(error, "无法压缩当前上下文")),
                      );
                  }
                : undefined
            }
            annotationCount={annotations.length}
            onOpenAnnotations={() => setManagingAnnotations(true)}
            onPreviewArtifact={(artifactId) => {
              setAgentError(undefined);
              void artifacts
                ?.get(artifactId)
                .then(setPreviewArtifact)
                .catch((error: unknown) => setAgentError(visibleError(error, "无法预览这个附件")));
            }}
            onDownloadArtifact={(artifactId) => {
              setAgentError(undefined);
              void artifacts
                ?.get(artifactId)
                .then(downloadArtifact)
                .catch((error: unknown) => setAgentError(visibleError(error, "无法下载这个附件")));
            }}
            onClose={() => setOpen(false)}
            onHeaderPointerDown={(event) => {
              if (window.innerWidth <= 480) return;
              if (
                event.target instanceof Element &&
                event.target.closest("button, input, textarea, a")
              ) {
                return;
              }
              event.preventDefault();
              setPanelInteraction({
                kind: "move",
                pointerX: event.clientX,
                pointerY: event.clientY,
                panel,
              });
            }}
            {...(visibleAgentError === undefined ? {} : { error: visibleAgentError })}
            onSend={sendMessage}
            attachments={captureAttachments}
            onAttachmentsChange={setCaptureAttachments}
            queuedInstructions={queuedInstructions}
            onQueue={
              session && browserAgentSource
                ? (message) =>
                    void browserAgentSource
                      .enqueue(session.run.id, message)
                      .then((instruction) =>
                        setQueuedInstructions((current) => [...current, instruction]),
                      )
                      .catch((error: unknown) =>
                        setAgentError(visibleError(error, "无法加入待运行队列")),
                      )
                : undefined
            }
            onSteerQueued={
              mainQueueActions
                ? (instructionId) => mainQueueActions.steer(instructionId)
                : undefined
            }
            onUpdateQueued={
              mainQueueActions
                ? (instructionId, content) => mainQueueActions.update(instructionId, content)
                : undefined
            }
            onRemoveQueued={
              mainQueueActions
                ? (instructionId) => mainQueueActions.remove(instructionId)
                : undefined
            }
            onReorderQueue={
              mainQueueActions
                ? (instructionIds) => mainQueueActions.reorder(instructionIds)
                : undefined
            }
            onStop={
              session && browserAgentSource
                ? () =>
                    void browserAgentSource
                      .stop(session.run.id)
                      .catch((error: unknown) => setAgentError(visibleError(error, "无法停止运行")))
                : undefined
            }
            onEdit={(message, content) => {
              if (!session || !browserAgentSource) return;
              void browserAgentSource
                .restart(session.run.id, message.id, { action: "edit", prompt: content })
                .then((restarted) => {
                  selectSnapshot(restarted);
                  upsertSnapshot(restarted);
                })
                .catch((error: unknown) =>
                  setAgentError(visibleError(error, "无法编辑并重新生成")),
                );
            }}
            onRegenerate={(message) => {
              if (!session || !browserAgentSource) return;
              void browserAgentSource
                .restart(session.run.id, message.id, { action: "regenerate" })
                .then((restarted) => {
                  selectSnapshot(restarted);
                  upsertSnapshot(restarted);
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法重新生成回复")));
            }}
            onFork={(message) => {
              if (!session || !browserAgentSource) return;
              void browserAgentSource
                .fork(session.run.id, message.id)
                .then((forked) => {
                  selectSnapshot(forked);
                  upsertSnapshot(forked);
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法创建会话分支")));
            }}
            onSpeak={(message) => {
              setAgentError(undefined);
              void speech
                .speak(message.content)
                .catch((error: unknown) => setAgentError(visibleError(error, "无法朗读这条消息")));
            }}
          />
          <button
            type="button"
            className="wa-panel-resize"
            aria-label="调整面板大小"
            title="拖动调整面板大小"
            onPointerDown={(event) => {
              if (window.innerWidth <= 480) return;
              event.preventDefault();
              event.stopPropagation();
              setPanelInteraction({
                kind: "resize",
                pointerX: event.clientX,
                pointerY: event.clientY,
                panel,
              });
            }}
          />
        </div>
      ) : null}
      {positionedResearchAnchors.map(({ record, x, y }) => (
        <button
          key={record.id}
          type="button"
          className={`wa-research-anchor is-${record.kind}`}
          style={{ left: x, top: y }}
          aria-label={record.kind === "translation" ? "打开已保存翻译" : "打开已保存 Inline 对话"}
          title={record.kind === "translation" ? "打开翻译" : "打开 Inline 对话"}
          onClick={() => openResearchAnchor(record, x, y)}
        >
          {record.kind === "translation" ? (
            <Languages aria-hidden="true" size={14} />
          ) : (
            <MessageSquareText aria-hidden="true" size={14} />
          )}
        </button>
      ))}
      {selection && !editingAnnotation && !shortcuts.hostSelectionBySite[location.hostname] ? (
        <SelectionToolbar
          text={selection.text}
          position={selection.toolbarPosition}
          onHighlight={() => {
            highlightRange(selection.range);
            setSelection(undefined);
          }}
          onAnnotate={() => setEditingAnnotation(true)}
          onTranslate={() => {
            const current: TranslationCardState = {
              mode: "loading",
              selectedText: selection.text,
              position: selection.position,
              anchor: selection.anchor,
            };
            setTranslationCard(current);
            completeTranslation(
              {
                kind: "translate",
                text: selection.text,
                targetLanguage: "zh-CN",
                pageUrl: location.href,
              },
              current,
            );
            setSelection(undefined);
          }}
          onAsk={() => {
            setInlineAgent({
              mode: "question",
              selectedText: selection.text,
              position: selection.position,
              attachments: [],
              anchor: selection.anchor,
            });
            setSelection(undefined);
          }}
          onSpeak={() => {
            speakSelection(selection.text);
            setSelection(undefined);
          }}
        />
      ) : null}
      {selection && editingAnnotation ? (
        <AnnotationEditor
          text={selection.text}
          position={selection.position}
          initialColor={shortcuts.noteColor}
          onCancel={() => setEditingAnnotation(false)}
          onSave={({ color, note }) => {
            const anchor = createTextQuote(selection.range);
            void source
              .createAnnotation({
                pageUrl: location.href,
                anchor,
                color,
                ...(note === undefined ? {} : { note }),
              })
              .then((annotation) => {
                setAnnotations((current) => [...current, annotation]);
                setEditingAnnotation(false);
                setSelection(undefined);
              })
              .catch(() => pushPageToast("error", "批注保存失败，请重新选择文本后重试"));
          }}
        />
      ) : null}
      {translationCard ? (
        <TranslationCard
          selectedText={translationCard.selectedText}
          position={translationCard.position}
          {...(translationCard.size === undefined ? {} : { size: translationCard.size })}
          loading={translationCard.mode === "loading"}
          {...(translationCard.response === undefined ? {} : { result: translationCard.response })}
          {...(translationCard.error === undefined ? {} : { error: translationCard.error })}
          {...(translationCard.researchAnchorId === undefined
            ? {}
            : { onRetry: () => retryTranslation(translationCard) })}
          onPositionChange={(position) =>
            setTranslationCard((current) => (current ? { ...current, position } : current))
          }
          onSizeChange={(size) =>
            setTranslationCard((current) => (current ? { ...current, size } : current))
          }
          onPromote={(response) => {
            setOpen(true);
            sendMessage(
              `继续讨论以下选中文本和翻译结果：\n\n选中文本：${translationCard.selectedText}\n\n翻译结果：${response}`,
              [],
              true,
            );
            setTranslationCard(undefined);
          }}
          onClose={() => setTranslationCard(undefined)}
        />
      ) : null}
      {inlineAgent ? (
        <InlineAgentCard
          {...inlineAgent}
          {...(inlineAgent.session?.messages === undefined
            ? {}
            : { messages: inlineAgent.session.messages })}
          {...(inlineAgent.queueError === undefined ? {} : { error: inlineAgent.queueError })}
          queuedInstructions={inlineAgent.queuedInstructions ?? []}
          attachments={inlineAgent.attachments}
          {...(inlineAgent.size === undefined ? {} : { size: inlineAgent.size })}
          onPositionChange={(position) =>
            setInlineAgent((current) => (current ? { ...current, position } : current))
          }
          onSizeChange={(size) =>
            setInlineAgent((current) => (current ? { ...current, size } : current))
          }
          onAttachmentsChange={(attachments) =>
            setInlineAgent((current) => (current ? { ...current, attachments } : current))
          }
          onAsk={(question, files) =>
            completeInline(
              {
                kind: "ask",
                text: inlineAgent.selectedText,
                question,
                pageUrl: location.href,
                files,
              },
              inlineAgent,
            )
          }
          onPromote={(response) => {
            setOpen(true);
            if (inlineAgent.session) {
              selectSnapshot(inlineAgent.session);
              upsertSnapshot(inlineAgent.session);
              setInlineAgent(undefined);
              pushPageToast("success", "已打开同一主会话");
              return;
            }
            sendMessage(
              `继续讨论以下选中文本和研究结果：\n\n选中文本：${inlineAgent.selectedText}\n\n研究结果：${response}`,
              [],
              true,
            );
            setInlineAgent(undefined);
          }}
          onSteerQueued={
            inlineQueueActions
              ? (instructionId) => inlineQueueActions.steer(instructionId)
              : undefined
          }
          onUpdateQueued={
            inlineQueueActions
              ? (instructionId, content) => inlineQueueActions.update(instructionId, content)
              : undefined
          }
          onRemoveQueued={
            inlineQueueActions
              ? (instructionId) => inlineQueueActions.remove(instructionId)
              : undefined
          }
          onReorderQueue={
            inlineQueueActions
              ? (instructionIds) => inlineQueueActions.reorder(instructionIds)
              : undefined
          }
          onStop={
            inlineAgent.session && browserAgentSource
              ? () => {
                  const runId = inlineAgent.session?.run.id;
                  if (!runId) return;
                  void browserAgentSource.stop(runId).catch((error: unknown) =>
                    setInlineAgent((current) =>
                      current
                        ? {
                            ...current,
                            mode: "answer",
                            response: visibleError(error, "无法停止 Inline Agent"),
                          }
                        : current,
                    ),
                  );
                }
              : undefined
          }
          onClose={() => setInlineAgent(undefined)}
        />
      ) : null}
      {managingAnnotations ? (
        <AnnotationManager
          annotations={annotations}
          onUpdate={(id, input) => {
            void source
              .updateAnnotation(id, input)
              .then((updated) =>
                setAnnotations((current) =>
                  current.map((annotation) => (annotation.id === id ? updated : annotation)),
                ),
              )
              .catch((error: unknown) => setAgentError(visibleError(error, "无法更新这条批注")));
          }}
          onDelete={(id) => {
            void source
              .deleteAnnotation(id)
              .then(() =>
                setAnnotations((current) => current.filter((annotation) => annotation.id !== id)),
              )
              .catch((error: unknown) => setAgentError(visibleError(error, "无法删除这条批注")));
          }}
          onClose={() => setManagingAnnotations(false)}
        />
      ) : null}
      {previewArtifact ? (
        <ArtifactPreviewDialog
          artifact={previewArtifact}
          onClose={() => setPreviewArtifact(undefined)}
          onDownload={() => downloadArtifact(previewArtifact)}
        />
      ) : null}
      {captureFrame ? (
        <RegionCapture
          frame={captureFrame}
          onCancel={() => setCaptureFrame(undefined)}
          onCopy={(region) =>
            runCaptureAction(region, async (file) => {
              await browserCaptureSource?.copy(file);
              setCaptureFrame(undefined);
              pushPageToast("success", "截图已复制到剪贴板");
            })
          }
          onDownload={(region) =>
            runCaptureAction(region, (file) => {
              browserCaptureSource?.download(file);
              setCaptureFrame(undefined);
              pushPageToast("success", "截图已下载");
            })
          }
          onAttach={(region) =>
            runCaptureAction(region, (file) => {
              setCaptureFrame(undefined);
              if (inlineAgent) {
                const next = appendAttachments(inlineAgent.attachments, [file]);
                setInlineAgent({ ...inlineAgent, attachments: next.files });
                pushPageToast(
                  next.error ? "error" : "success",
                  next.error ?? "截图已加入 Inline 待发送附件",
                );
                return;
              }
              const next = appendAttachments(captureAttachments, [file]);
              setCaptureAttachments(next.files);
              setOpen(true);
              pushPageToast(
                next.error ? "error" : "success",
                next.error ?? "截图已加入主 Agent 待发送附件",
              );
            })
          }
        />
      ) : null}
      <PageToastViewport toasts={pageToasts} onDismiss={dismissPageToast} />
      <button
        className="wa-fab"
        type="button"
        style={{ left: launcher.x, top: launcher.y, right: "auto", bottom: "auto" }}
        aria-label={open ? "隐藏 Web Assist" : "打开 Web Assist"}
        aria-expanded={open}
        onPointerDown={(event) => {
          event.preventDefault();
          setLauncherInteraction({
            pointerX: event.clientX,
            pointerY: event.clientY,
            launcher,
          });
        }}
        onClick={() => {
          if (Date.now() - launcherDraggedAt.current < 250) return;
          setOpen((current) => !current);
        }}
      >
        <Sparkles aria-hidden="true" size={24} />
      </button>
    </div>
  );
}
