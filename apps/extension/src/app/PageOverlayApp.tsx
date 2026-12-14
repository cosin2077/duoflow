import { PRODUCT_NAME } from "@duoflow/brand";
import {
  type AgentRun,
  type AnnotationRecord,
  AnnotationRecordSchema,
  type ConversationId,
  ConversationIdSchema,
  type PageAnnotationRecord,
  type ReadingAidResult,
  type ResearchAnchorRecord,
  SettingsSnapshotSchema,
  type ShortcutSettings,
  type TextQuoteAnchor,
} from "@duoflow/contracts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type ShellCommandDetail, subscribeShellCommands } from "../content/shell-command-bus";
import {
  SKILL_RECORDING_FINISH_EVENT,
  type SkillRecordingFinishDetail,
} from "../content/skill-recording-bar";
import {
  type OperationPointerSessionSource,
  selectOperationPointerActivity,
} from "../features/agent/operation-pointer-state";
import {
  type AgentSource,
  type AgentStatusSummary,
  chromeAgentSource,
} from "../features/agent/source";
import { type ArtifactSource, chromeArtifactSource } from "../features/artifacts/source";
import { SpeechPlaybackButtons } from "../features/audio/SpeechPlaybackButtons";
import {
  type SpeechPlaybackStarter,
  useSpeechPlayback,
} from "../features/audio/use-speech-playback";
import { RegionCapture } from "../features/capture/RegionCapture";
import {
  chromeScreenshotCaptureSource,
  type NormalizedCaptureRegion,
  type ScreenshotCaptureSource,
  type ScreenshotFrame,
} from "../features/capture/source";
import {
  clampLauncher,
  createDefaultLauncher,
  type LauncherPosition,
  snapLauncher,
} from "../features/chat/panel-geometry";
import { PageAgentFab } from "../features/notifications/PageAgentFab";
import type { PageAgentLauncherState } from "../features/notifications/page-agent-launcher";
import {
  dismissToast,
  type PageToast,
  ToastViewport,
  upsertToast,
} from "../features/notifications/page-toasts";
import { forwardPageNotification } from "../features/notifications/sidepanel-notifications";
import { AnnotationManager } from "../features/research/AnnotationManager";
import { AnnotationEditor } from "../features/research/annotation-editor";
import {
  createBrowserAnnotationRenderer,
  ResearchAnchorRenderer,
} from "../features/research/annotation-renderer";
import { resolveAnnotationColor } from "../features/research/annotations";
import {
  positionResearchPopover,
  type ResearchPopoverPosition,
} from "../features/research/floating-position";
import { type HoldSelection, HoldToExplainController } from "../features/research/hold-to-explain";
import {
  type CollectOverlapDetail,
  DUOFLOW_COLLECT_OVERLAP_EVENT,
  DUOFLOW_DISMISS_V3_CARD_EVENT,
  DUOFLOW_OPEN_OVERLAP_EVENT,
  DUOFLOW_V3_CARD_OPENED_EVENT,
  isOverlapClickHandled,
  markOverlapClickHandled,
  mergeOverlapCandidates,
  type OpenOverlapDetail,
  type OverlapCandidate,
} from "../features/research/overlap-candidates";
import { readingAidContextFromRange } from "../features/research/reading-aid-context";
import { ResearchAnchorIcons } from "../features/research/research-anchor-icons";
import { flashRange, revealTextInDocument } from "../features/research/reveal-text";
import { isChineseSelection } from "../features/research/selection-language";
import { beginSelectionOperationMarker } from "../features/research/selection-operation-marker";
import { trimSelectionRange } from "../features/research/selection-range";
import { SelectionBar, SelectionToolbar } from "../features/research/selection-toolbar";
import { chromeResearchSource, type ResearchSource } from "../features/research/source";
import { TranslationCard } from "../features/research/TranslationCard";
import {
  createTextQuote,
  createTextQuoteSegments,
  findExactPageAnnotationMatches,
  resolveTextQuote,
} from "../features/research/text-quote";
import { chromePublicSettingsSource, type PublicSettingsSource } from "../features/settings/public";
import { chromeExtensionSource, type ExtensionSource } from "../features/shell/source";
import { useI18n } from "../platform/i18n/I18nContext";
import { type OpenSidePanelResult, requestOpenSidePanel } from "../platform/open-side-panel";
import { normalizeSelectionText, readHostPageSelection } from "../platform/page-selection";
import type { SidePanelIntent } from "../platform/side-panel-intent";
import { pageUiStateFor } from "../platform/ui/page-ui-state";
import sharedStyles from "../styles/overlay-shared.css?inline";

function matchesShortcut(event: KeyboardEvent, shortcut: string): boolean {
  const parts = shortcut
    .toLowerCase()
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return false;
  const key = parts.at(-1);
  const modifiers = new Set(parts.slice(0, -1));
  if (
    event.altKey !== modifiers.has("alt") ||
    event.shiftKey !== modifiers.has("shift") ||
    event.ctrlKey !== modifiers.has("ctrl") ||
    event.metaKey !== (modifiers.has("meta") || modifiers.has("cmd"))
  ) {
    return false;
  }
  return event.key.toLowerCase() === key;
}

interface SelectionState {
  text: string;
  anchor: TextQuoteAnchor;
  segments?: TextQuoteAnchor[];
  range: Range;
  position: ResearchPopoverPosition;
  toolbarPosition: ResearchPopoverPosition;
}

interface TranslationCardState {
  kind: "translation" | "explanation";
  selectedText: string;
  anchor?: TextQuoteAnchor;
  range?: Range;
  researchAnchorId?: ResearchAnchorRecord["id"];
  result?: string;
  readingAid?: ReadingAidResult;
  error?: string;
  loading: boolean;
  position: ResearchPopoverPosition;
  size?: { width: number; height: number };
}

export interface PageOverlayAppProps {
  agentSource?: AgentSource | undefined;
  researchSource?: ResearchSource | undefined;
  artifactSource?: ArtifactSource | undefined;
  captureSource?: ScreenshotCaptureSource | undefined;
  publicSettingsSource?: PublicSettingsSource | undefined;
  extensionSource?: ExtensionSource | undefined;
  operationPointerSource?: OperationPointerSessionSource | undefined;
  ttsSource?: SpeechPlaybackStarter | undefined;
  openSidePanel?: ((intent?: SidePanelIntent) => Promise<OpenSidePanelResult>) | undefined;
}

const DEFAULT_SHORTCUTS: ShortcutSettings = SettingsSnapshotSchema.parse({
  providers: { profiles: [] },
}).shortcuts;

function launcherStateFromSummary(
  summary: AgentStatusSummary | undefined,
  t: ReturnType<typeof useI18n>["t"],
): PageAgentLauncherState {
  if (!summary) {
    return {
      state: "idle",
      phase: "idle",
      label: "",
      outcome: undefined,
      approvals: 0,
      busy: false,
    };
  }
  const attention = summary.approvalCount + summary.uncertainCount;
  if (attention > 0) {
    return {
      state: "paused",
      phase: "attention",
      label: summary.approvalCount > 0 ? t("chat.waitingApproval") : t("fab.statusNeedsReview"),
      outcome: undefined,
      approvals: attention,
      busy: false,
    };
  }
  if (summary.activeCount > 0) {
    return {
      state: "running",
      phase: "working",
      label:
        summary.tabActiveCount > 0
          ? t("fab.statusWorkingPage")
          : t("fab.statusActiveCount", { count: summary.activeCount }),
      outcome: undefined,
      approvals: 0,
      busy: true,
    };
  }
  return {
    state: "idle",
    phase: "idle",
    label: "",
    outcome: undefined,
    approvals: 0,
    busy: false,
  };
}

function viewport() {
  return {
    width: typeof window === "undefined" ? 1280 : window.innerWidth,
    height: typeof window === "undefined" ? 800 : window.innerHeight,
  };
}

function toAnnotationRecord(record: PageAnnotationRecord): AnnotationRecord | undefined {
  if (record.target.kind !== "text") return undefined;
  const anchor = record.target.anchor;
  const note = record.content?.sections?.map((s) => s.markdown).join("\n\n");
  return AnnotationRecordSchema.parse({
    id: record.id,
    pageKey: record.pageKey,
    anchor: {
      exact: anchor.exact,
      prefix: anchor.prefix ?? "",
      suffix: anchor.suffix ?? "",
      start: anchor.startHint ?? 0,
      end: anchor.endHint ?? (anchor.startHint ?? 0) + anchor.exact.length,
    },
    color: resolveAnnotationColor(record.presentation.color),
    ...(note ? { note } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

/**
 * Lean in-page overlay for the Side Panel-centric architecture.
 * Hosts ONLY in-page capabilities that require live DOM access:
 * 1. Minimal status FAB (opens native Side Panel synchronously)
 * 2. Selection toolbar, Translation/Explanation card, Highlights & Annotations, Hold-to-Explain
 * 3. Region Capture overlay (saves cropped PNG artifact and sends to Side Panel)
 * 4. Operation Pointer & lightweight page toasts
 */
export function PageOverlayApp({
  agentSource,
  researchSource,
  artifactSource,
  captureSource,
  publicSettingsSource,
  extensionSource,
  operationPointerSource,
  ttsSource,
  openSidePanel = requestOpenSidePanel,
}: PageOverlayAppProps) {
  const { t } = useI18n();
  const hasChrome = typeof chrome !== "undefined";
  const agent = agentSource ?? (hasChrome ? chromeAgentSource : undefined);
  const research = researchSource ?? chromeResearchSource;
  const artifacts = artifactSource ?? (hasChrome ? chromeArtifactSource : undefined);
  const capture = captureSource ?? (hasChrome ? chromeScreenshotCaptureSource : undefined);
  const settings = publicSettingsSource ?? (hasChrome ? chromePublicSettingsSource : undefined);
  const extSource = extensionSource ?? (hasChrome ? chromeExtensionSource : undefined);

  const rootRef = useRef<HTMLDivElement>(null);
  const pageUiState = useMemo(() => pageUiStateFor(document), []);
  const [extensionEnabled, setExtensionEnabled] = useState(true);
  const [fabEnabled, setFabEnabled] = useState(true);
  const [holdToExplainEnabled, setHoldToExplainEnabled] = useState(true);
  const [shortcuts, setShortcuts] = useState<ShortcutSettings>(DEFAULT_SHORTCUTS);
  const [launcher, setLauncher] = useState<LauncherPosition>(() =>
    createDefaultLauncher(viewport()),
  );
  const launcherEdgeRef = useRef<"left" | "right">("right");
  const [pageViewportWidth, setPageViewportWidth] = useState(() => viewport().width);
  const [statusSummary, setStatusSummary] = useState<AgentStatusSummary>();
  const [toasts, setToasts] = useState<PageToast[]>([]);
  const [selection, setSelection] = useState<SelectionState>();
  const selectionRef = useRef<SelectionState | undefined>(undefined);
  const [annotations, setAnnotations] = useState<AnnotationRecord[]>([]);
  const [researchAnchors, setResearchAnchors] = useState<ResearchAnchorRecord[]>([]);
  const [editingAnnotation, setEditingAnnotation] = useState<SelectionState>();
  const [managingAnnotationId, setManagingAnnotationId] = useState<AnnotationRecord["id"]>();
  const [managingAnnotationCandidates, setManagingAnnotationCandidates] = useState<
    AnnotationRecord[]
  >([]);
  const [translationCard, setTranslationCard] = useState<TranslationCardState>();
  const [overlapCandidates, setOverlapCandidates] = useState<OverlapCandidate[]>([]);
  const translationAbortRef = useRef<AbortController | undefined>(undefined);
  const [holdArmed, setHoldArmed] = useState(false);
  const [selectionSpeech, setSelectionSpeech] = useState<{
    id: string;
    text: string;
    position: ResearchPopoverPosition;
  }>();

  const [captureFrame, setCaptureFrame] = useState<ScreenshotFrame>();
  const [captureBusy, setCaptureBusy] = useState(false);
  const pendingCaptureMeta = useRef<{ captureId?: string; conversationId?: ConversationId }>({});
  const captureActiveRef = useRef(false);

  const speechPlayback = useSpeechPlayback({
    enabled: extensionEnabled,
    scope: typeof location === "undefined" ? "page" : location.href,
    start: ttsSource,
  });

  const dismissV3AnnotationCard = useCallback(() => {
    document.dispatchEvent(new CustomEvent(DUOFLOW_DISMISS_V3_CARD_EVENT));
  }, []);

  const closeTranslationCard = useCallback(() => {
    translationAbortRef.current?.abort();
    setTranslationCard(undefined);
    setOverlapCandidates([]);
  }, []);

  const dismissOtherReadingCards = useCallback(
    (
      keep: "translation" | "annotation" | "none",
      options?: { preserveOverlap?: boolean; dismissV3?: boolean },
    ) => {
      if (options?.dismissV3 !== false) dismissV3AnnotationCard();
      if (keep !== "translation") {
        translationAbortRef.current?.abort();
        setTranslationCard(undefined);
      }
      if (keep !== "annotation") {
        setEditingAnnotation(undefined);
        setManagingAnnotationId(undefined);
        setManagingAnnotationCandidates([]);
      }
      if (!options?.preserveOverlap) setOverlapCandidates([]);
    },
    [dismissV3AnnotationCard],
  );

  // A reading card can be replaced without unmounting, including by a card with the same text.
  const translationIdentity =
    translationCard?.anchor ?? translationCard?.range ?? translationCard?.selectedText;
  const previousTranslationIdentity = useRef(translationIdentity);
  useLayoutEffect(() => {
    if (previousTranslationIdentity.current !== translationIdentity) {
      previousTranslationIdentity.current = translationIdentity;
      if (speechPlayback.state?.id === "translation-card") speechPlayback.stop();
    }
  }, [speechPlayback, translationIdentity]);

  const pushPageToast = useCallback((kind: PageToast["kind"], title: string) => {
    const toast: PageToast = {
      id: `page:${crypto.randomUUID()}`,
      kind,
      title,
    };
    void forwardPageNotification(toast).then((delivered) => {
      if (!delivered) setToasts((current) => upsertToast(current, toast));
    });
  }, []);

  const triggerOpenSidePanel = useCallback(
    async (intent?: SidePanelIntent, stagedNotice?: string) => {
      const result = await openSidePanel(intent);
      if (!result.ok) {
        pushPageToast(
          "info",
          stagedNotice ?? `无法自动展开侧边栏，请点击右上角 ${PRODUCT_NAME} 图标打开`,
        );
      }
      return result.ok;
    },
    [openSidePanel, pushPageToast],
  );

  // Load public settings & subscribe to settings changes.
  const loadSettings = useCallback(async () => {
    if (!settings) return;
    try {
      const loaded = await settings.load();
      setExtensionEnabled(loaded.agent.extensionEnabled);
      setFabEnabled(loaded.agent.fabEnabled);
      setShortcuts((current) => ({ ...current, ...loaded.shortcuts }));
      if (loaded.pageLayout.launcher) {
        const vp = viewport();
        const clamped = clampLauncher(loaded.pageLayout.launcher, vp);
        launcherEdgeRef.current = clamped.x + 32 < vp.width / 2 ? "left" : "right";
        setLauncher(clamped);
      }
      if (extSource?.readiness) {
        const readiness = await extSource.readiness().catch(() => undefined);
        if (readiness && typeof readiness.holdToExplainEnabled === "boolean") {
          setHoldToExplainEnabled(readiness.holdToExplainEnabled);
        }
      }
    } catch {
      // Preserve defaults if background settings are temporarily unavailable.
    }
  }, [extSource, settings]);

  useEffect(() => {
    void loadSettings();
    const onChanged = (event: Event) => {
      if (event instanceof CustomEvent && event.detail && typeof event.detail === "object") {
        const detail = event.detail as { extensionEnabled?: unknown; fabEnabled?: unknown };
        if (typeof detail.extensionEnabled === "boolean") {
          setExtensionEnabled(detail.extensionEnabled);
        }
        if (typeof detail.fabEnabled === "boolean") {
          setFabEnabled(detail.fabEnabled);
        }
      }
      void loadSettings();
    };
    window.addEventListener("__wa_sc", onChanged);
    return () => window.removeEventListener("__wa_sc", onChanged);
  }, [loadSettings]);

  // Lightweight status summary for minimal FAB & operation pointer (no full transcripts fetched).
  const refreshStatusSummary = useCallback(() => {
    if (!agent?.getStatusSummary) return;
    void agent
      .getStatusSummary()
      .then(setStatusSummary)
      .catch(() => undefined);
  }, [agent]);

  const hideOperationPointer = useCallback(async () => {
    if (!settings?.patch) return false;
    try {
      await settings.patch({ capabilities: { agentOperationPointerEnabled: false } });
      window.dispatchEvent(new CustomEvent("__wa_sc"));
      return true;
    } catch {
      return false;
    }
  }, [settings]);

  useEffect(() => {
    if (!agent) return;
    let cancelled = false;
    const syncPointerForRun = (run: AgentRun | undefined) => {
      if (!operationPointerSource || !run) return;
      const localDocumentId = operationPointerSource.documentId;
      if (localDocumentId !== undefined && run.target?.documentId !== localDocumentId) {
        return;
      }
      const activity = selectOperationPointerActivity({ main: run });
      operationPointerSource.update(activity, {
        pause: () => {
          void agent.stop(run.id).catch(() => undefined);
        },
        hide: hideOperationPointer,
      });
    };
    refreshStatusSummary();
    if (operationPointerSource && agent.current) {
      void agent
        .current()
        .then((snapshot) => {
          if (!cancelled && snapshot?.run) {
            syncPointerForRun(snapshot.run);
          }
        })
        .catch(() => undefined);
    }
    let summaryTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleRefreshStatusSummary = () => {
      if (summaryTimer !== undefined) return;
      summaryTimer = setTimeout(() => {
        summaryTimer = undefined;
        if (!cancelled) refreshStatusSummary();
      }, 250);
    };
    const unsubscribe = agent.subscribe(
      (run, eventType) => {
        if (eventType === "transcript_updated") return;
        scheduleRefreshStatusSummary();
        syncPointerForRun(run);
      },
      (_rawRun, eventType) => eventType !== "transcript_updated",
    );
    return () => {
      cancelled = true;
      if (summaryTimer !== undefined) clearTimeout(summaryTimer);
      unsubscribe();
    };
  }, [agent, hideOperationPointer, operationPointerSource, refreshStatusSummary]);

  useEffect(() => {
    if (!agent) return;
    const onFinish = (event: Event) => {
      const detail = (event as CustomEvent<SkillRecordingFinishDetail>).detail;
      if (!detail || typeof detail.conversationId !== "string") return;
      const parsedId = ConversationIdSchema.safeParse(detail.conversationId);
      if (!parsedId.success) return;
      const goalNote = detail.goal?.trim() ? `，目标：${detail.goal.trim()}` : "";
      const prompt = `我已完成页面操作演示（共记录 ${detail.stepCount} 步${goalNote}）。请立即调用 manage_skill_recording（action: "stop"）保存演示记录，然后整理成一个可复用的 skill。`;
      void agent
        .start(prompt, undefined, undefined, undefined, parsedId.data)
        .catch(() => undefined);
    };
    window.addEventListener(SKILL_RECORDING_FINISH_EVENT, onFinish);
    return () => window.removeEventListener(SKILL_RECORDING_FINISH_EVENT, onFinish);
  }, [agent]);

  // Load persisted annotations & reading-aid anchors for the current URL.
  const refreshResearchData = useCallback(async () => {
    if (
      !extensionEnabled ||
      typeof location === "undefined" ||
      !/^https?:\/\//iu.test(location.href)
    )
      return;
    try {
      const [loadedAnnotations, loadedAnchors] = await Promise.all([
        research.listAnnotations(location.href),
        research.listResearchAnchors(location.href),
      ]);
      setAnnotations(loadedAnnotations);
      setResearchAnchors(loadedAnchors);
      setTranslationCard((current) => {
        if (!current?.researchAnchorId || current.loading) return current;
        const latest = loadedAnchors.find((item) => item.id === current.researchAnchorId);
        if (!latest) return undefined;
        if (latest.kind !== "translation" && latest.kind !== "explanation") return current;
        const nextReadingAid: ReadingAidResult | undefined =
          latest.translation || latest.explanation
            ? {
                kind: latest.kind,
                ...(latest.translation ? { translation: latest.translation } : {}),
                ...(latest.explanation ? { explanation: latest.explanation } : {}),
                sources: latest.sources,
              }
            : undefined;
        const nextResult = latest.content ?? latest.translation ?? latest.explanation;
        return {
          ...current,
          kind: latest.kind,
          ...(nextResult !== undefined ? { result: nextResult } : {}),
          ...(nextReadingAid ? { readingAid: nextReadingAid } : {}),
        };
      });
    } catch {
      // Ignore research load failures on restricted or offline contexts.
    }
  }, [extensionEnabled, research]);

  useEffect(() => {
    void refreshResearchData();
    const onPageShow = () => void refreshResearchData();
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [refreshResearchData]);

  // Paint persisted highlights (non-Chrome test harnesses only; Chrome renders V3 annotations in executor)
  // and reading-aid anchors on the page.
  const annotationRenderer = useMemo(
    () => createBrowserAnnotationRenderer(shortcuts.highlightEngine),
    [shortcuts.highlightEngine],
  );
  const researchAnchorRenderer = useMemo(() => new ResearchAnchorRenderer(), []);

  useEffect(() => {
    // Chrome renders canonical V3 page annotations through executor.ts's PageAnnotationRenderer.
    // Rendering legacy MarkAnnotationRenderer alongside it would double-wrap host DOM nodes.
    if (!extensionEnabled || !document.body || research === chromeResearchSource) {
      annotationRenderer.clear();
      return;
    }
    annotationRenderer.render(annotations, document.body);
    return () => annotationRenderer.clear();
  }, [annotationRenderer, annotations, extensionEnabled, research]);

  useEffect(() => {
    if (!extensionEnabled || !document.body) {
      researchAnchorRenderer.clear();
      return;
    }
    researchAnchorRenderer.render(
      researchAnchors.filter((item) => item.kind !== "agent"),
      document.body,
    );
    return () => researchAnchorRenderer.clear();
  }, [extensionEnabled, researchAnchorRenderer, researchAnchors]);

  // Selection toolbar tracking (respects per-site hostSelectionBySite).
  useEffect(() => {
    const selectionBlocked =
      !extensionEnabled ||
      (typeof location !== "undefined" && Boolean(shortcuts.hostSelectionBySite[location.host]));
    if (selectionBlocked) {
      setSelection(undefined);
      selectionRef.current = undefined;
      return;
    }
    const updateSelection = (event: Event) => {
      const current = document.getSelection();
      if (!current || current.rangeCount === 0 || current.isCollapsed) {
        selectionRef.current = undefined;
        setSelection(undefined);
        return;
      }
      const rawRange = current.getRangeAt(0);
      const anchorNode = rawRange.commonAncestorContainer;
      const anchorElement =
        anchorNode.nodeType === Node.ELEMENT_NODE
          ? (anchorNode as Element)
          : anchorNode.parentElement;
      if (anchorElement?.closest("[data-duoflow-root], [data-duoflow-owned]")) return;
      const trimmed = trimSelectionRange(rawRange);
      const text = trimmed.toString().trim();
      if (!text) {
        selectionRef.current = undefined;
        setSelection(undefined);
        return;
      }
      try {
        const measuredBounds =
          typeof trimmed.getBoundingClientRect === "function"
            ? trimmed.getBoundingClientRect()
            : { left: 0, top: 0, bottom: 0, width: 0 };
        const bounds =
          measuredBounds.width > 0 || measuredBounds.bottom > measuredBounds.top
            ? measuredBounds
            : {
                left:
                  event.type === "pointerup" && "clientX" in event
                    ? Number(event.clientX)
                    : window.innerWidth / 2,
                top:
                  event.type === "pointerup" && "clientY" in event
                    ? Number(event.clientY)
                    : window.innerHeight / 2,
                bottom:
                  event.type === "pointerup" && "clientY" in event
                    ? Number(event.clientY)
                    : window.innerHeight / 2,
                width: 0,
              };
        const anchor = createTextQuote(trimmed);
        let segments: TextQuoteAnchor[] | undefined;
        try {
          segments = createTextQuoteSegments(trimmed);
        } catch {
          segments = [anchor];
        }
        const next: SelectionState = {
          text,
          anchor,
          ...(segments ? { segments } : {}),
          range: trimmed.cloneRange(),
          position: positionResearchPopover(bounds, window.innerWidth),
          toolbarPosition: positionResearchPopover(bounds, window.innerWidth, {
            alignment: "left",
            width: 320,
            preferAbove: true,
          }),
        };
        selectionRef.current = next;
        setSelection(next);
      } catch {
        // Ignore detached ranges during rapid DOM updates.
      }
    };
    const isInsideOwnUi = (event: Event): boolean => {
      const path = typeof event.composedPath === "function" ? event.composedPath() : [];
      for (const node of path) {
        if (
          node instanceof Element &&
          (node.hasAttribute("data-duoflow-owned") || node.hasAttribute("data-duoflow-root"))
        ) {
          return true;
        }
      }
      const target = event.target;
      return (
        target instanceof Element &&
        Boolean(target.closest("[data-duoflow-root], [data-duoflow-owned]"))
      );
    };
    let interactingWithOwnUi = false;
    const onPointerDown = (event: Event) => {
      interactingWithOwnUi = isInsideOwnUi(event);
    };
    const onPointerUp = (event: Event) => {
      if (isInsideOwnUi(event)) {
        window.setTimeout(() => {
          interactingWithOwnUi = false;
        }, 0);
        return;
      }
      interactingWithOwnUi = false;
      updateSelection(event);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.shiftKey || event.key === "Shift") updateSelection(event);
    };
    const onSelectionChange = () => {
      if (interactingWithOwnUi) return;
      const active = document.activeElement;
      if (
        active instanceof Element &&
        active.closest("[data-duoflow-root], [data-duoflow-owned]")
      ) {
        return;
      }
      const current = document.getSelection();
      if (!current || current.rangeCount === 0 || current.isCollapsed) {
        if (selectionRef.current) {
          selectionRef.current = undefined;
          setSelection(undefined);
        }
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [extensionEnabled, shortcuts.hostSelectionBySite]);

  const dismissSelection = useCallback(() => {
    selectionRef.current = undefined;
    setSelection(undefined);
    document.getSelection()?.removeAllRanges();
  }, []);

  const handleSelectedHighlight = useCallback(
    async (current: SelectionState) => {
      const marker = beginSelectionOperationMarker(current.range, "highlight");
      dismissSelection();
      try {
        const pageRecords =
          typeof research.listPageAnnotations === "function"
            ? await research.listPageAnnotations(location.href).catch(() => [])
            : [];
        const matches = document.body
          ? findExactPageAnnotationMatches(pageRecords, current.range, document.body)
          : [];
        if (matches.length === 0) {
          const segments = current.segments?.length ? current.segments : [current.anchor];
          if (segments.length > 1 && typeof research.createAnnotationBatch === "function") {
            const created = await research.createAnnotationBatch({
              pageUrl: location.href,
              items: segments.map((anchor) => ({ anchor, color: shortcuts.highlightColor })),
            });
            setAnnotations((list) => [...list, ...created]);
          } else {
            const created = await research.createAnnotation({
              pageUrl: location.href,
              anchor: current.anchor,
              color: shortcuts.highlightColor,
            });
            setAnnotations((list) => [...list, created]);
          }
          return;
        }
        if (matches.length === 1) {
          const record = matches[0];
          if (!record) return;
          if (record.presentation.color === shortcuts.highlightColor) {
            return;
          }
          const updated = await research.updatePageAnnotation(record, {
            presentation: {
              ...record.presentation,
              color: shortcuts.highlightColor,
            },
          });
          const mapped = toAnnotationRecord(updated);
          if (mapped) {
            setAnnotations((list) =>
              list.some((item) => item.id === mapped.id)
                ? list.map((item) => (item.id === mapped.id ? mapped : item))
                : [...list, mapped],
            );
          }
          return;
        }
        const candidates = matches
          .map(toAnnotationRecord)
          .filter((item): item is AnnotationRecord => item !== undefined);
        if (candidates.length > 0) {
          setManagingAnnotationCandidates(candidates);
          setManagingAnnotationId(candidates[0]?.id);
        }
      } catch (cause) {
        pushPageToast("error", cause instanceof Error ? cause.message : "高亮保存失败");
      } finally {
        marker?.clear();
      }
    },
    [dismissSelection, pushPageToast, research, shortcuts.highlightColor],
  );

  // Streaming translation / explanation card.
  const runTranslation = useCallback(
    (input: {
      text: string;
      position: ResearchPopoverPosition;
      anchor?: TextQuoteAnchor;
      range?: Range;
      kind?: "translation" | "explanation";
      researchAnchorId?: ResearchAnchorRecord["id"];
    }) => {
      dismissOtherReadingCards("translation");
      translationAbortRef.current?.abort();
      const controller = new AbortController();
      translationAbortRef.current = controller;
      const resolvedKind =
        input.kind ?? (isChineseSelection(input.text) ? "explanation" : "translation");
      setTranslationCard({
        kind: resolvedKind,
        selectedText: input.text,
        ...(input.anchor ? { anchor: input.anchor } : {}),
        ...(input.range ? { range: input.range } : {}),
        ...(input.researchAnchorId ? { researchAnchorId: input.researchAnchorId } : {}),
        position: { ...input.position, placement: "bottom", alignment: "left" },
        loading: true,
      });
      const context = input.range ? readingAidContextFromRange(input.range) : undefined;
      const request =
        resolvedKind === "explanation"
          ? {
              kind: "explain" as const,
              text: input.text,
              pageUrl: location.href,
              ...(context ? { context } : {}),
            }
          : {
              kind: "translate" as const,
              text: input.text,
              targetLanguage: "zh-CN",
              pageUrl: location.href,
              ...(context ? { context } : {}),
            };
      const operation = research.completeStreaming
        ? research.completeStreaming(
            request,
            (partial) => {
              setTranslationCard((current) =>
                current && !controller.signal.aborted && translationAbortRef.current === controller
                  ? { ...current, result: partial }
                  : current,
              );
            },
            controller.signal,
          )
        : research.complete(request);
      void operation
        .then((finished) => {
          if (controller.signal.aborted) return;
          const readingAid: ReadingAidResult | undefined =
            finished.translation || finished.explanation
              ? {
                  kind: finished.kind ?? resolvedKind,
                  ...(finished.translation ? { translation: finished.translation } : {}),
                  ...(finished.explanation ? { explanation: finished.explanation } : {}),
                  sources: finished.sources ?? [],
                }
              : undefined;
          setTranslationCard((current) =>
            current && !controller.signal.aborted && translationAbortRef.current === controller
              ? {
                  ...current,
                  loading: false,
                  result: finished.text,
                  ...(readingAid ? { readingAid } : {}),
                }
              : current,
          );
          if (input.researchAnchorId) {
            void Promise.resolve(
              research.updateResearchTranslation(
                input.researchAnchorId,
                {
                  content: finished.text,
                  model: finished.model,
                  readingAid: readingAid ?? null,
                },
                location.href,
              ),
            )
              .then(() => refreshResearchData())
              .catch(() => undefined);
          } else if (input.anchor) {
            const readingFields = {
              ...(finished.translation ? { translation: finished.translation } : {}),
              ...(finished.explanation ? { explanation: finished.explanation } : {}),
              ...(finished.sources ? { sources: finished.sources } : {}),
            };
            const payload =
              resolvedKind === "translation"
                ? {
                    kind: "translation" as const,
                    pageUrl: location.href,
                    anchor: input.anchor,
                    content: finished.text,
                    model: finished.model,
                    targetLanguage: "zh-CN",
                    ...readingFields,
                  }
                : {
                    kind: "explanation" as const,
                    pageUrl: location.href,
                    anchor: input.anchor,
                    content: finished.text,
                    model: finished.model,
                    ...readingFields,
                  };
            void Promise.resolve(research.createResearchAnchor(payload))
              .then((persisted) => {
                const refreshedRange =
                  input.anchor && document.body
                    ? resolveTextQuote(input.anchor, document.body)
                    : undefined;
                if (persisted?.id) {
                  setTranslationCard((current) =>
                    current &&
                    !controller.signal.aborted &&
                    translationAbortRef.current === controller
                      ? {
                          ...current,
                          researchAnchorId: persisted.id,
                          ...(refreshedRange ? { range: refreshedRange } : {}),
                        }
                      : current,
                  );
                }
                return refreshResearchData();
              })
              .catch(() => undefined);
          }
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted) return;
          setTranslationCard((current) =>
            current && !controller.signal.aborted && translationAbortRef.current === controller
              ? {
                  ...current,
                  loading: false,
                  error: cause instanceof Error ? cause.message : "请求失败，请重试",
                }
              : current,
          );
        });
    },
    [dismissOtherReadingCards, refreshResearchData, research],
  );

  // Open a saved translation/explanation anchor card (with optional overlap preservation).
  const openSavedReadingAnchor = useCallback(
    (
      record: ResearchAnchorRecord,
      x: number,
      y: number,
      options?: { preserveOverlap?: boolean },
    ) => {
      if (record.kind !== "translation" && record.kind !== "explanation") return;
      translationAbortRef.current?.abort();
      dismissOtherReadingCards("translation", {
        preserveOverlap: Boolean(options?.preserveOverlap),
      });
      const readingAid: ReadingAidResult | undefined =
        record.translation || record.explanation
          ? {
              kind: record.kind,
              ...(record.translation ? { translation: record.translation } : {}),
              ...(record.explanation ? { explanation: record.explanation } : {}),
              sources: record.sources,
            }
          : undefined;
      const textResult = record.content ?? record.translation ?? record.explanation;
      const range = document.body ? resolveTextQuote(record.anchor, document.body) : undefined;
      setTranslationCard({
        kind: record.kind,
        selectedText: record.anchor.exact,
        anchor: record.anchor,
        researchAnchorId: record.id,
        ...(range ? { range } : {}),
        ...(textResult !== undefined ? { result: textResult } : {}),
        ...(readingAid ? { readingAid } : {}),
        loading: false,
        position: { x, y, placement: "bottom", alignment: "left" },
      });
    },
    [dismissOtherReadingCards],
  );

  const revealResearchAnchorById = useCallback(
    (id: string): boolean => {
      const record = researchAnchors.find((item) => item.id === id);
      if (!record || (record.kind !== "translation" && record.kind !== "explanation")) return false;
      const range = document.body ? resolveTextQuote(record.anchor, document.body) : undefined;
      const bounds =
        range && typeof range.getBoundingClientRect === "function"
          ? range.getBoundingClientRect()
          : { left: window.innerWidth / 2 - 120, bottom: 120 };
      openSavedReadingAnchor(record, bounds.left, bounds.bottom + 8);
      return true;
    },
    [openSavedReadingAnchor, researchAnchors],
  );

  // Unified overlap arbitration between V3 annotations (executor.ts) and Research reading anchors.
  const collectResearchOverlapCandidates = useCallback(
    (target: Element | null, clientX?: number, clientY?: number): OverlapCandidate[] => {
      const byId = new Map<string, OverlapCandidate>();
      const x = Number(clientX);
      const y = Number(clientY);
      const hasPoint = Number.isFinite(x) && Number.isFinite(y);
      const marks = document.querySelectorAll<HTMLElement>("mark[data-duoflow-research]");
      for (const mark of marks) {
        const id = mark.dataset.duoflowResearch;
        if (!id || byId.has(id)) continue;
        let matched = Boolean(target && (mark === target || mark.contains(target)));
        if (!matched) {
          const rects = [...(mark.getClientRects?.() ?? [])];
          const boxes = (rects.length > 0 ? rects : [mark.getBoundingClientRect()]).filter(
            (rect) => rect.width > 0 || rect.height > 0,
          );
          if (hasPoint && boxes.length > 0) {
            matched = boxes.some(
              (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
            );
          } else if (target?.contains(mark)) {
            matched = true;
          }
        }
        if (!matched) continue;
        const record = researchAnchors.find((candidate) => candidate.id === id);
        if (!record || record.kind === "agent") continue;
        byId.set(id, {
          id: record.id,
          source: "research",
          kind: record.kind,
          exact: record.anchor.exact,
          span: record.anchor.exact.length || Number.MAX_SAFE_INTEGER,
          start: record.anchor.start ?? 0,
        });
      }
      return [...byId.values()];
    },
    [researchAnchors],
  );

  const selectOverlapCandidate = useCallback(
    (
      candidate: OverlapCandidate,
      allCandidates: readonly OverlapCandidate[],
      x: number,
      y: number,
    ) => {
      if (candidate.source === "research") {
        const record = researchAnchors.find((item) => item.id === candidate.id);
        if (!record) return;
        setOverlapCandidates(allCandidates.length > 1 ? [...allCandidates] : []);
        openSavedReadingAnchor(record, x, y, { preserveOverlap: true });
        return;
      }
      dismissOtherReadingCards("none", { dismissV3: false });
      const detail: OpenOverlapDetail = {
        active: candidate,
        candidates: allCandidates,
        x,
        y,
      };
      document.dispatchEvent(new CustomEvent(DUOFLOW_OPEN_OVERLAP_EVENT, { detail }));
    },
    [dismissOtherReadingCards, openSavedReadingAnchor, researchAnchors],
  );

  const liveOverlapCandidates = useMemo(() => {
    if (overlapCandidates.length <= 1) return [];
    const researchIds = new Set<string>(researchAnchors.map((record) => record.id));
    const filtered = overlapCandidates.filter(
      (item) => item.source === "v3" || researchIds.has(item.id),
    );
    return filtered.length > 1 ? filtered : [];
  }, [overlapCandidates, researchAnchors]);

  const openResearchAnchorIds = useMemo(() => {
    const ids = new Set<string>();
    if (translationCard?.researchAnchorId) ids.add(translationCard.researchAnchorId);
    return ids;
  }, [translationCard?.researchAnchorId]);

  useEffect(() => {
    const onCollectOverlap = (event: Event) => {
      if (!(event instanceof CustomEvent) || !event.detail) return;
      const detail = event.detail as CollectOverlapDetail;
      const matched = collectResearchOverlapCandidates(
        detail.target,
        detail.clientX,
        detail.clientY,
      );
      for (const candidate of matched) {
        if (
          !detail.researchCandidates.some(
            (existing) => existing.source === candidate.source && existing.id === candidate.id,
          )
        ) {
          detail.researchCandidates.push(candidate);
        }
      }
    };
    const onOpenOverlap = (event: Event) => {
      if (!(event instanceof CustomEvent) || !event.detail) return;
      const detail = event.detail as OpenOverlapDetail;
      if (detail.active.source === "research") {
        const record = researchAnchors.find((item) => item.id === detail.active.id);
        if (!record) return;
        setOverlapCandidates(detail.candidates.length > 1 ? [...detail.candidates] : []);
        openSavedReadingAnchor(record, detail.x, detail.y, { preserveOverlap: true });
        return;
      }
      dismissOtherReadingCards("none", { dismissV3: false });
    };
    const onV3CardOpened = () => {
      dismissOtherReadingCards("none", { dismissV3: false });
    };
    const onResearchMarkClick = (event: MouseEvent) => {
      const currentSelection = document.getSelection();
      if (currentSelection && !currentSelection.isCollapsed && currentSelection.toString().trim()) {
        return;
      }
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("mark[data-duoflow-research]")
          : null;
      if (!target) return;
      if (isOverlapClickHandled(event) || !markOverlapClickHandled(event)) return;
      const id = target.dataset.duoflowResearch;
      if (!id) return;
      const clickTarget = event.target instanceof Element ? event.target : target;
      const researchCandidates = collectResearchOverlapCandidates(
        clickTarget,
        event.clientX,
        event.clientY,
      );
      if (!researchCandidates.some((candidate) => candidate.id === id)) {
        const direct = researchAnchors.find((candidate) => candidate.id === id);
        if (direct && direct.kind !== "agent") {
          researchCandidates.push({
            id: direct.id,
            source: "research",
            kind: direct.kind,
            exact: direct.anchor.exact,
            span: direct.anchor.exact.length || Number.MAX_SAFE_INTEGER,
            start: direct.anchor.start ?? 0,
          });
        }
      }
      const detail: CollectOverlapDetail = {
        target: clickTarget,
        clientX: event.clientX,
        clientY: event.clientY,
        v3Candidates: [],
        researchCandidates,
      };
      document.dispatchEvent(new CustomEvent(DUOFLOW_COLLECT_OVERLAP_EVENT, { detail }));
      const merged = mergeOverlapCandidates(detail.v3Candidates, detail.researchCandidates);
      if (merged.length > 1 && merged[0]) {
        const bounds = target.getBoundingClientRect();
        selectOverlapCandidate(merged[0], merged, bounds.left, bounds.bottom + 8);
        event.preventDefault();
        return;
      }
      if (!revealResearchAnchorById(id)) return;
      event.preventDefault();
    };
    const onResearchAnchorReveal = (event: Event) => {
      if (!(event instanceof CustomEvent) || !event.detail) return;
      const detail = event.detail as { id?: unknown; revealed?: unknown };
      if (typeof detail.id === "string") detail.revealed = revealResearchAnchorById(detail.id);
    };
    const onReadingAidChange = (event: Event) => {
      if (!(event instanceof CustomEvent) || !event.detail) return;
      const detail = event.detail as
        | { action?: "remove"; ids?: unknown }
        | { action?: "upsert"; record?: unknown };
      if (detail.action === "remove" && Array.isArray(detail.ids)) {
        const removedIds = new Set(
          detail.ids.filter((item): item is string => typeof item === "string"),
        );
        if (removedIds.size === 0) return;
        setResearchAnchors((list) => list.filter((item) => !removedIds.has(item.id)));
        setTranslationCard((current) =>
          current?.researchAnchorId && removedIds.has(current.researchAnchorId)
            ? undefined
            : current,
        );
        return;
      }
      if (detail.action === "upsert") {
        void refreshResearchData();
      }
    };
    document.addEventListener(DUOFLOW_COLLECT_OVERLAP_EVENT, onCollectOverlap);
    document.addEventListener(DUOFLOW_OPEN_OVERLAP_EVENT, onOpenOverlap);
    document.addEventListener(DUOFLOW_V3_CARD_OPENED_EVENT, onV3CardOpened);
    document.addEventListener("click", onResearchMarkClick);
    window.addEventListener("__wa_rar", onResearchAnchorReveal);
    window.addEventListener("__wa_ra", onReadingAidChange);
    return () => {
      document.removeEventListener(DUOFLOW_COLLECT_OVERLAP_EVENT, onCollectOverlap);
      document.removeEventListener(DUOFLOW_OPEN_OVERLAP_EVENT, onOpenOverlap);
      document.removeEventListener(DUOFLOW_V3_CARD_OPENED_EVENT, onV3CardOpened);
      document.removeEventListener("click", onResearchMarkClick);
      window.removeEventListener("__wa_rar", onResearchAnchorReveal);
      window.removeEventListener("__wa_ra", onReadingAidChange);
    };
  }, [
    collectResearchOverlapCandidates,
    dismissOtherReadingCards,
    openSavedReadingAnchor,
    refreshResearchData,
    researchAnchors,
    revealResearchAnchorById,
    selectOverlapCandidate,
  ]);

  // Hold-to-Explain gesture.
  useEffect(() => {
    if (!extensionEnabled || !holdToExplainEnabled) return;
    const readSelection = (): HoldSelection | undefined => {
      const current = document.getSelection();
      if (!current || current.rangeCount === 0 || current.isCollapsed) return undefined;
      const range = trimSelectionRange(current.getRangeAt(0));
      const text = range.toString().trim();
      return text ? { text, range } : undefined;
    };
    const controller = new HoldToExplainController({
      enabled: () => extensionEnabled && holdToExplainEnabled && !captureActiveRef.current,
      hasBlockingModal: () => Boolean(editingAnnotation || managingAnnotationId || captureFrame),
      getSelection: readSelection,
      onStateChange: (state) => setHoldArmed(state !== "idle"),
      onTrigger: (hold: HoldSelection) => {
        const bounds =
          typeof hold.range.getBoundingClientRect === "function"
            ? hold.range.getBoundingClientRect()
            : {
                left: window.innerWidth / 2,
                top: window.innerHeight / 2,
                bottom: window.innerHeight / 2,
                width: 0,
              };
        let anchor: TextQuoteAnchor | undefined;
        try {
          anchor = createTextQuote(hold.range);
        } catch {
          anchor = undefined;
        }
        runTranslation({
          text: hold.text,
          position: positionResearchPopover(bounds, window.innerWidth),
          ...(anchor ? { anchor } : {}),
          range: hold.range,
        });
      },
    });
    const onKeyDown = (event: KeyboardEvent) => {
      controller.handleKeyDown(event);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      controller.handleKeyUp(event);
    };
    const onPointerDown = (event: PointerEvent) => {
      controller.handlePointerDown(event);
    };
    const onPointerUp = (event: PointerEvent) => {
      controller.handlePointerUp(event);
    };
    const onPointerCancel = (event: PointerEvent) => {
      controller.handlePointerCancel(event);
    };
    const onBlur = () => controller.handleBlur();
    const onVisibilityChange = () => controller.handleVisibilityChange(document.hidden);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keyup", onKeyUp, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerCancel, true);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("keyup", onKeyUp, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerCancel, true);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      controller.dispose();
    };
  }, [
    captureFrame,
    editingAnnotation,
    extensionEnabled,
    holdToExplainEnabled,
    managingAnnotationId,
    runTranslation,
  ]);

  // Region capture (shortcut OR Side Panel trigger).
  const beginRegionCapture = useCallback(
    async (meta?: { captureId?: string; conversationId?: ConversationId }) => {
      if (captureActiveRef.current || pageUiState.snapshot() || !capture) return;
      captureActiveRef.current = true;
      pendingCaptureMeta.current = meta ?? {};
      const rootNode = rootRef.current?.getRootNode();
      const host =
        rootNode instanceof ShadowRoot && rootNode.host instanceof HTMLElement
          ? rootNode.host
          : undefined;
      const previousVisibility = host?.style.visibility;
      if (host) host.style.visibility = "hidden";
      let opened = false;
      try {
        const frame = await capture.capture(shortcuts.screenshotMode);
        if (!pageUiState.snapshot()) {
          setCaptureFrame(frame);
          opened = true;
        }
      } catch (cause) {
        pushPageToast(
          "error",
          cause instanceof Error ? cause.message : "无法开始截图，请检查页面权限后重试",
        );
      } finally {
        if (host) host.style.visibility = previousVisibility ?? "";
        if (!opened) captureActiveRef.current = false;
      }
    },
    [capture, pageUiState, pushPageToast, shortcuts.screenshotMode],
  );

  const closeRegionCapture = useCallback(() => {
    setCaptureFrame(undefined);
    setCaptureBusy(false);
    captureActiveRef.current = false;
    pendingCaptureMeta.current = {};
  }, []);

  const runCaptureAction = useCallback(
    (region: NormalizedCaptureRegion, action: (file: File) => Promise<void> | void) => {
      if (!captureFrame || !capture || captureBusy) return;
      setCaptureBusy(true);
      void capture
        .crop(captureFrame, region)
        .then((file) => action(file))
        .catch((cause: unknown) =>
          pushPageToast("error", cause instanceof Error ? cause.message : "截图处理失败"),
        )
        .finally(() => setCaptureBusy(false));
    },
    [capture, captureBusy, captureFrame, pushPageToast],
  );

  // Shell commands from background / Side Panel.
  useEffect(() => {
    return subscribeShellCommands((detail: ShellCommandDetail) => {
      if (pageUiState.snapshot()) return;
      if (detail.type === "duoflow.shell.notify") {
        pushPageToast(detail.kind, detail.message);
        return;
      }
      if (detail.type === "duoflow.shell.open" || detail.type === "duoflow.shell.toggle") {
        void triggerOpenSidePanel();
        return;
      }
      if (detail.type === "duoflow.shell.region-capture") {
        void beginRegionCapture({
          captureId: detail.captureId,
          ...(detail.conversationId ? { conversationId: detail.conversationId } : {}),
        });
        return;
      }
      if (detail.type === "duoflow.shell.refresh-research") {
        void refreshResearchData();
        return;
      }
      if (detail.type === "duoflow.shell.reveal-text") {
        revealTextInDocument(document, {
          text: detail.text,
          ...(detail.prefix ? { prefix: detail.prefix } : {}),
          ...(detail.suffix ? { suffix: detail.suffix } : {}),
        });
        return;
      }
      if (detail.type === "duoflow.shell.reveal-clip") {
        const annotation = annotations.find((item) => item.id === detail.sourceId);
        if (annotation && document.body) {
          const range = resolveTextQuote(annotation.anchor, document.body);
          if (range) flashRange(range);
          return;
        }
        const anchorRecord = researchAnchors.find((item) => item.id === detail.sourceId);
        if (anchorRecord && document.body) {
          const range = resolveTextQuote(anchorRecord.anchor, document.body);
          if (range) flashRange(range);
        }
        return;
      }
      if (detail.type === "duoflow.shell.ask-selection") {
        const live = readHostPageSelection(document);
        const matchesLive =
          live.text &&
          normalizeSelectionText(live.text) === normalizeSelectionText(detail.selectionText);
        void triggerOpenSidePanel(
          {
            view: "chat",
            action: "compose_context",
            intentId: crypto.randomUUID(),
            createdAt: Date.now(),
            sourceUrl: location.href,
            sourceTitle: document.title,
            context: {
              kind: "selection",
              text: detail.selectionText,
              ...(matchesLive && live.prefix ? { prefix: live.prefix } : {}),
              ...(matchesLive && live.suffix ? { suffix: live.suffix } : {}),
            },
          },
          `选区内容已暂存，请点击右上角 ${PRODUCT_NAME} 图标打开侧栏`,
        );
        return;
      }
      if (detail.type === "duoflow.shell.translate-selection") {
        runTranslation({
          text: detail.selectionText,
          position: positionResearchPopover(
            { left: window.innerWidth / 2 - 120, top: 80, bottom: 100, width: 240 },
            window.innerWidth,
          ),
        });
      }
    });
  }, [
    annotations,
    beginRegionCapture,
    pageUiState,
    pushPageToast,
    refreshResearchData,
    researchAnchors,
    runTranslation,
    triggerOpenSidePanel,
  ]);

  // Keyboard shortcuts for region capture & selection actions.
  useEffect(() => {
    if (!extensionEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const isTextEntry = event
        .composedPath()
        .some(
          (target) =>
            target instanceof HTMLElement &&
            (target.isContentEditable || target.matches("input, textarea, select")),
        );
      if (!isTextEntry && matchesShortcut(event, shortcuts.panel)) {
        event.preventDefault();
        void triggerOpenSidePanel();
        return;
      }
      if (!isTextEntry && matchesShortcut(event, shortcuts.screenshot)) {
        event.preventDefault();
        void beginRegionCapture();
        return;
      }
      const current = selectionRef.current;
      if (!current) return;
      if (matchesShortcut(event, shortcuts.translate)) {
        event.preventDefault();
        dismissSelection();
        runTranslation({
          text: current.text,
          anchor: current.anchor,
          range: current.range,
          position: current.position,
        });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    beginRegionCapture,
    dismissSelection,
    extensionEnabled,
    runTranslation,
    shortcuts.panel,
    shortcuts.screenshot,
    shortcuts.translate,
    triggerOpenSidePanel,
  ]);

  // Keep launcher docked to its remembered edge & inside viewport on resize.
  useEffect(() => {
    const onResize = () => {
      const next = viewport();
      setPageViewportWidth(next.width);
      setLauncher((current) => {
        const edge = launcherEdgeRef.current;
        const dockedX = edge === "left" ? 0 : next.width;
        return clampLauncher(snapLauncher({ x: dockedX, y: current.y }, next), next);
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const saveLauncherPosition = useCallback(
    (position: LauncherPosition) => {
      const vp = viewport();
      launcherEdgeRef.current = position.x + 32 < vp.width / 2 ? "left" : "right";
      setLauncher(position);
      void settings?.patch({ pageLayout: { launcher: position } }).catch(() => undefined);
    },
    [settings],
  );

  if (!extensionEnabled) return null;

  const launcherStatus = launcherStateFromSummary(statusSummary, t);

  return (
    <div ref={rootRef} className="wa-root wa-page-overlay-root" data-duoflow-owned="">
      <style>{sharedStyles}</style>

      {selection ? (
        <SelectionToolbar
          text={selection.text}
          position={selection.toolbarPosition}
          range={selection.range}
          speakEnabled
          onHighlight={() => {
            void handleSelectedHighlight(selection);
          }}
          onAnnotate={() => {
            const current = selection;
            dismissSelection();
            dismissOtherReadingCards("annotation");
            setEditingAnnotation(current);
          }}
          onTranslate={() => {
            const current = selection;
            dismissSelection();
            runTranslation({
              text: current.text,
              anchor: current.anchor,
              range: current.range,
              position: current.position,
            });
          }}
          onAsk={() => {
            const current = selection;
            dismissSelection();
            void triggerOpenSidePanel(
              {
                view: "chat",
                action: "compose_context",
                intentId: crypto.randomUUID(),
                createdAt: Date.now(),
                sourceUrl: location.href,
                sourceTitle: document.title,
                context: {
                  kind: "selection",
                  text: current.text,
                  ...(current.anchor.prefix.trim()
                    ? { prefix: current.anchor.prefix.replace(/\s+/gu, " ").trim().slice(-48) }
                    : {}),
                  ...(current.anchor.suffix.trim()
                    ? { suffix: current.anchor.suffix.replace(/\s+/gu, " ").trim().slice(0, 48) }
                    : {}),
                },
              },
              `选区内容已暂存，请点击右上角 ${PRODUCT_NAME} 图标打开侧栏`,
            );
          }}
          onSpeak={() => {
            const next = {
              id: `selection:${Date.now()}`,
              text: selection.text,
              position: selection.toolbarPosition,
            };
            dismissSelection();
            setSelectionSpeech(next);
            speechPlayback.toggle(next.id, next.text);
          }}
          onDismiss={dismissSelection}
        />
      ) : null}

      {selectionSpeech && speechPlayback.state?.id === selectionSpeech.id ? (
        <SelectionBar
          ariaLabel="选区朗读"
          className="wa-selection-speech"
          focusPrimary
          position={selectionSpeech.position}
        >
          <span className="wa-selection-speech-text" title={selectionSpeech.text}>
            {selectionSpeech.text}
          </span>
          <SpeechPlaybackButtons
            phase={speechPlayback.state.phase}
            errorMessage={speechPlayback.state.errorMessage}
            idleLabel={speechPlayback.state.phase === "error" ? "重试朗读" : "朗读"}
            onToggle={() => speechPlayback.toggle(selectionSpeech.id, selectionSpeech.text)}
            onStop={() => {
              speechPlayback.stop();
              setSelectionSpeech(undefined);
            }}
          />
        </SelectionBar>
      ) : null}

      {editingAnnotation ? (
        <AnnotationEditor
          text={editingAnnotation.text}
          position={editingAnnotation.position}
          anchorRange={editingAnnotation.range}
          initialColor={shortcuts.noteColor}
          requireNote
          onSave={async ({ color, note }) => {
            const target = editingAnnotation;
            try {
              const segments = target.segments?.length ? target.segments : [target.anchor];
              if (segments.length > 1 && typeof research.createAnnotationBatch === "function") {
                const created = await research.createAnnotationBatch({
                  pageUrl: location.href,
                  items: segments.map((anchor) => ({
                    anchor,
                    color,
                    ...(note ? { note } : {}),
                  })),
                });
                setAnnotations((list) => [...list, ...created]);
              } else {
                const created = await research.createAnnotation({
                  pageUrl: location.href,
                  anchor: target.anchor,
                  color,
                  ...(note ? { note } : {}),
                });
                setAnnotations((list) => [...list, created]);
              }
              setEditingAnnotation(undefined);
            } catch {
              pushPageToast("error", "批注保存失败，请重新选择文本后重试");
            }
          }}
          onCancel={() => setEditingAnnotation(undefined)}
        />
      ) : null}

      {translationCard ? (
        <TranslationCard
          kind={translationCard.kind}
          selectedText={translationCard.selectedText}
          {...(translationCard.result !== undefined ? { result: translationCard.result } : {})}
          {...(translationCard.readingAid !== undefined
            ? { readingAid: translationCard.readingAid }
            : {})}
          {...(translationCard.error !== undefined ? { error: translationCard.error } : {})}
          loading={translationCard.loading}
          position={translationCard.position}
          speechPlayback={speechPlayback}
          overlapCandidates={liveOverlapCandidates}
          activeOverlapId={translationCard.researchAnchorId}
          onSelectOverlap={(candidate) =>
            selectOverlapCandidate(
              candidate,
              liveOverlapCandidates,
              translationCard.position.x,
              translationCard.position.y,
            )
          }
          {...(translationCard.size !== undefined ? { size: translationCard.size } : {})}
          {...(translationCard.range !== undefined ? { anchorRange: translationCard.range } : {})}
          onClose={closeTranslationCard}
          onCancel={() => {
            translationAbortRef.current?.abort();
            setTranslationCard((current) => (current ? { ...current, loading: false } : undefined));
          }}
          onRetry={() => {
            const current = translationCard;
            runTranslation({
              text: current.selectedText,
              kind: current.kind,
              position: current.position,
              ...(current.anchor ? { anchor: current.anchor } : {}),
              ...(current.range ? { range: current.range } : {}),
              ...(current.researchAnchorId ? { researchAnchorId: current.researchAnchorId } : {}),
            });
          }}
          {...(translationCard.researchAnchorId
            ? {
                onDelete: () => {
                  const anchorId = translationCard.researchAnchorId;
                  if (!anchorId) return;
                  void Promise.resolve(research.deleteResearchAnchor(anchorId, location.href))
                    .then(() => {
                      setResearchAnchors((list) => list.filter((item) => item.id !== anchorId));
                      setTranslationCard((current) =>
                        current?.researchAnchorId === anchorId ? undefined : current,
                      );
                    })
                    .catch(() => pushPageToast("error", "无法删除这条摘录"));
                },
              }
            : {})}
          onPromote={(resultText) => {
            const current = translationCard;
            closeTranslationCard();
            void triggerOpenSidePanel(
              {
                view: "chat",
                action: "compose_context",
                intentId: crypto.randomUUID(),
                createdAt: Date.now(),
                sourceUrl: location.href,
                sourceTitle: document.title,
                context: {
                  kind: "translation_followup",
                  selectedText: current.selectedText,
                  resultText,
                  mode: current.kind,
                },
              },
              `翻译内容已暂存，请点击右上角 ${PRODUCT_NAME} 图标打开侧栏`,
            );
          }}
          onPositionChange={(position) =>
            setTranslationCard((current) => (current ? { ...current, position } : undefined))
          }
          onSizeChange={(size) =>
            setTranslationCard((current) => (current ? { ...current, size } : undefined))
          }
        />
      ) : null}

      <ResearchAnchorIcons
        records={researchAnchors.filter((item) => item.kind !== "agent")}
        openAnchorIds={openResearchAnchorIds}
        hideIcons={
          pageViewportWidth < 520 &&
          Boolean(translationCard || editingAnnotation || managingAnnotationId)
        }
        onOpen={(record, pos) => openSavedReadingAnchor(record, pos.x, pos.y)}
        onDelete={async () => false}
      />

      {managingAnnotationId ? (
        <AnnotationManager
          annotations={
            managingAnnotationCandidates.length > 0 ? managingAnnotationCandidates : annotations
          }
          initialAnnotationId={managingAnnotationId}
          onUpdate={(id, input) => {
            void research
              .updateAnnotation(id, input, location.href)
              .then((updated) => {
                setAnnotations((list) => list.map((item) => (item.id === id ? updated : item)));
                setManagingAnnotationCandidates((list) =>
                  list.map((item) => (item.id === id ? updated : item)),
                );
              })
              .catch(() => pushPageToast("error", "无法更新这条批注"));
          }}
          onDelete={(id) => {
            void research
              .deleteAnnotation(id, location.href)
              .then(() => {
                setAnnotations((list) => list.filter((item) => item.id !== id));
                setManagingAnnotationCandidates((list) => list.filter((item) => item.id !== id));
                setManagingAnnotationId(undefined);
              })
              .catch(() => pushPageToast("error", "无法删除这条批注"));
          }}
          onClose={() => {
            setManagingAnnotationId(undefined);
            setManagingAnnotationCandidates([]);
          }}
        />
      ) : null}

      {captureFrame ? (
        <RegionCapture
          frame={captureFrame}
          actionBusy={captureBusy}
          onCancel={closeRegionCapture}
          onCopy={(region) =>
            runCaptureAction(region, async (file) => {
              await capture?.copy(file);
              closeRegionCapture();
              pushPageToast("success", "截图已复制到剪贴板");
            })
          }
          onDownload={(region) =>
            runCaptureAction(region, (file) => {
              capture?.download(file);
              closeRegionCapture();
              pushPageToast("success", "截图已下载");
            })
          }
          onAttach={(region) =>
            runCaptureAction(region, async (file) => {
              if (!artifacts) throw new Error("附件存储不可用");
              const created = await artifacts.create(file);
              closeRegionCapture();
              await triggerOpenSidePanel(
                {
                  view: "chat",
                  action: "compose_context",
                  intentId: crypto.randomUUID(),
                  createdAt: Date.now(),
                  sourceUrl: location.href,
                  sourceTitle: document.title,
                  context: { kind: "artifact", artifactId: created.id, label: file.name },
                },
                `截图已保存，请点击右上角 ${PRODUCT_NAME} 图标在侧栏查看`,
              );
            })
          }
        />
      ) : null}

      <ToastViewport
        toasts={toasts}
        placement="page"
        onDismiss={(id) => setToasts((current) => dismissToast(current, id))}
        onClear={() => setToasts([])}
      />

      {fabEnabled ? (
        <PageAgentFab
          position={launcher}
          status={launcherStatus}
          expanded={false}
          hiddenTab={false}
          holdReady={holdArmed}
          onToggle={() => {
            const intent: SidePanelIntent | undefined = statusSummary?.attentionRunId
              ? { view: "chat", action: "focus_run", runId: statusSummary.attentionRunId }
              : undefined;
            void triggerOpenSidePanel(intent);
          }}
          onTools={() => {
            void extSource?.openSettings({ focus: "custom-tools" }).catch(() => undefined);
          }}
          onPositionChange={saveLauncherPosition}
        />
      ) : null}
    </div>
  );
}
