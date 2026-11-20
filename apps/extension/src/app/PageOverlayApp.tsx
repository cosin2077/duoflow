import { PRODUCT_NAME } from "@web-assist/brand";
import {
  type AnnotationRecord,
  AnnotationRecordSchema,
  type ConversationId,
  type PageAnnotationRecord,
  type ReadingAidResult,
  type ResearchAnchorRecord,
  SettingsSnapshotSchema,
  type ShortcutSettings,
  type TextQuoteAnchor,
} from "@web-assist/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ShellCommandDetail, subscribeShellCommands } from "../content/shell-command-bus";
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
import { legacyColorOf } from "../features/research/annotations";
import {
  positionResearchPopover,
  type ResearchPopoverPosition,
} from "../features/research/floating-position";
import { type HoldSelection, HoldToExplainController } from "../features/research/hold-to-explain";
import { readingAidContextFromRange } from "../features/research/reading-aid-context";
import { ResearchAnchorIcons } from "../features/research/research-anchor-icons";
import { isChineseSelection } from "../features/research/selection-language";
import { beginSelectionOperationMarker } from "../features/research/selection-operation-marker";
import { trimSelectionRange } from "../features/research/selection-range";
import { SelectionBar, SelectionToolbar } from "../features/research/selection-toolbar";
import { chromeResearchSource, type ResearchSource } from "../features/research/source";
import { TranslationCard } from "../features/research/TranslationCard";
import {
  createTextQuote,
  findExactPageAnnotationMatches,
  resolveTextQuote,
} from "../features/research/text-quote";
import { chromePublicSettingsSource, type PublicSettingsSource } from "../features/settings/public";
import { chromeExtensionSource, type ExtensionSource } from "../features/shell/source";
import { type OpenSidePanelResult, requestOpenSidePanel } from "../platform/open-side-panel";
import type { SidePanelIntent } from "../platform/side-panel-intent";
import { pageUiStateFor } from "../platform/ui/page-ui-state";
import sharedStyles from "../styles/shared.css?inline";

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
  range: Range;
  position: ResearchPopoverPosition;
  toolbarPosition: ResearchPopoverPosition;
}

interface TranslationCardState {
  kind: "translation" | "explanation";
  selectedText: string;
  anchor?: TextQuoteAnchor;
  range?: Range;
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

function launcherStateFromSummary(summary: AgentStatusSummary | undefined): PageAgentLauncherState {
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
      label: summary.approvalCount > 0 ? "等待授权" : "结果待核对",
      outcome: undefined,
      approvals: attention,
      busy: false,
    };
  }
  if (summary.activeCount > 0) {
    return {
      state: "running",
      phase: "working",
      label: summary.tabActiveCount > 0 ? "正在处理当前页" : `${summary.activeCount} 个任务运行中`,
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

function pageAnnotationToLegacy(record: PageAnnotationRecord): AnnotationRecord | undefined {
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
    color: legacyColorOf(record.presentation.color),
    ...(note ? { note } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

function flashRange(range: Range) {
  const element =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as HTMLElement)
      : range.commonAncestorContainer.parentElement;
  element?.scrollIntoView?.({ behavior: "smooth", block: "center" });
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
        setLauncher(clampLauncher(loaded.pageLayout.launcher, viewport()));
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
    const onChanged = () => void loadSettings();
    window.addEventListener("web-assist:settings-changed", onChanged);
    return () => window.removeEventListener("web-assist:settings-changed", onChanged);
  }, [loadSettings]);

  // Lightweight status summary for minimal FAB & operation pointer (no full transcripts fetched).
  const refreshStatusSummary = useCallback(() => {
    if (!agent?.getStatusSummary) return;
    void agent
      .getStatusSummary()
      .then(setStatusSummary)
      .catch(() => undefined);
  }, [agent]);

  useEffect(() => {
    if (!agent) return;
    refreshStatusSummary();
    return agent.subscribe((run) => {
      refreshStatusSummary();
      if (operationPointerSource) {
        const activity = selectOperationPointerActivity({ main: run });
        operationPointerSource.update(activity, {
          pause: () => void agent.stop(run.id).catch(() => undefined),
        });
      }
    });
  }, [agent, operationPointerSource, refreshStatusSummary]);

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
    } catch {
      // Ignore research load failures on restricted or offline contexts.
    }
  }, [extensionEnabled, research]);

  useEffect(() => {
    void refreshResearchData();
  }, [refreshResearchData]);

  // Paint persisted highlights & reading-aid anchors on the page.
  const annotationRenderer = useMemo(
    () => createBrowserAnnotationRenderer(shortcuts.highlightEngine),
    [shortcuts.highlightEngine],
  );
  const researchAnchorRenderer = useMemo(() => new ResearchAnchorRenderer(), []);

  useEffect(() => {
    if (!extensionEnabled || !document.body) {
      annotationRenderer.clear();
      researchAnchorRenderer.clear();
      return;
    }
    annotationRenderer.render(annotations, document.body);
    researchAnchorRenderer.render(
      researchAnchors.filter((item) => item.kind !== "agent"),
      document.body,
    );
    return () => {
      annotationRenderer.clear();
      researchAnchorRenderer.clear();
    };
  }, [annotationRenderer, annotations, extensionEnabled, researchAnchorRenderer, researchAnchors]);

  // Selection toolbar tracking.
  useEffect(() => {
    if (!extensionEnabled) {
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
      if (anchorElement?.closest("[data-web-assist-root], [data-web-assist-owned]")) return;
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
        const next: SelectionState = {
          text,
          anchor,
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
    const onPointerUp = (event: Event) => updateSelection(event);
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.shiftKey || event.key === "Shift") updateSelection(event);
    };
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("keyup", onKeyUp);
    return () => {
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("keyup", onKeyUp);
    };
  }, [extensionEnabled]);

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
          const created = await research.createAnnotation({
            pageUrl: location.href,
            anchor: current.anchor,
            color: shortcuts.highlightColor,
          });
          setAnnotations((list) => [...list, created]);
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
          const legacy = pageAnnotationToLegacy(updated);
          if (legacy) {
            setAnnotations((list) =>
              list.some((item) => item.id === legacy.id)
                ? list.map((item) => (item.id === legacy.id ? legacy : item))
                : [...list, legacy],
            );
          }
          return;
        }
        const candidates = matches
          .map(pageAnnotationToLegacy)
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
    }) => {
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
        position: input.position,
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
                current && current.selectedText === input.text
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
            current && current.selectedText === input.text
              ? {
                  ...current,
                  loading: false,
                  result: finished.text,
                  ...(readingAid ? { readingAid } : {}),
                }
              : current,
          );
          if (input.anchor) {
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
            void research
              .createResearchAnchor(payload)
              .then(() => refreshResearchData())
              .catch(() => undefined);
          }
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted) return;
          setTranslationCard((current) =>
            current && current.selectedText === input.text
              ? {
                  ...current,
                  loading: false,
                  error: cause instanceof Error ? cause.message : "请求失败，请重试",
                }
              : current,
          );
        });
    },
    [refreshResearchData, research],
  );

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
      if (detail.type === "web-assist.shell.notify") {
        pushPageToast(detail.kind, detail.message);
        return;
      }
      if (detail.type === "web-assist.shell.open" || detail.type === "web-assist.shell.toggle") {
        void triggerOpenSidePanel();
        return;
      }
      if (detail.type === "web-assist.shell.region-capture") {
        void beginRegionCapture({
          captureId: detail.captureId,
          ...(detail.conversationId ? { conversationId: detail.conversationId } : {}),
        });
        return;
      }
      if (detail.type === "web-assist.shell.reveal-clip") {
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
      if (detail.type === "web-assist.shell.ask-selection") {
        void triggerOpenSidePanel(
          {
            view: "chat",
            action: "compose_context",
            intentId: crypto.randomUUID(),
            createdAt: Date.now(),
            sourceUrl: location.href,
            sourceTitle: document.title,
            context: { kind: "selection", text: detail.selectionText },
          },
          `选区内容已暂存，请点击右上角 ${PRODUCT_NAME} 图标打开侧栏`,
        );
        return;
      }
      if (detail.type === "web-assist.shell.translate-selection") {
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
    researchAnchors,
    runTranslation,
    triggerOpenSidePanel,
  ]);

  // Keyboard shortcuts for region capture & selection actions.
  useEffect(() => {
    if (!extensionEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (matchesShortcut(event, shortcuts.screenshot)) {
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
    shortcuts.screenshot,
    shortcuts.translate,
  ]);

  // Keep launcher inside viewport on resize.
  useEffect(() => {
    const onResize = () => setLauncher((current) => clampLauncher(current, viewport()));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const saveLauncherPosition = useCallback(
    (position: LauncherPosition) => {
      setLauncher(position);
      void settings?.patch({ pageLayout: { launcher: position } }).catch(() => undefined);
    },
    [settings],
  );

  if (!extensionEnabled) return null;

  const launcherStatus = launcherStateFromSummary(statusSummary);

  return (
    <div ref={rootRef} className="wa-root wa-page-overlay-root" data-web-assist-owned="">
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
                context: { kind: "selection", text: current.text },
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
        <SelectionBar ariaLabel="选区朗读" position={selectionSpeech.position}>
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
              const created = await research.createAnnotation({
                pageUrl: location.href,
                anchor: target.anchor,
                color,
                ...(note ? { note } : {}),
              });
              setAnnotations((list) => [...list, created]);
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
          {...(translationCard.size !== undefined ? { size: translationCard.size } : {})}
          {...(translationCard.range !== undefined ? { anchorRange: translationCard.range } : {})}
          onClose={() => {
            translationAbortRef.current?.abort();
            setTranslationCard(undefined);
          }}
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
            });
          }}
          onPromote={(resultText) => {
            const current = translationCard;
            setTranslationCard(undefined);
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
        onOpen={(record, pos) => {
          if (record.kind === "translation" || record.kind === "explanation") {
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
            setTranslationCard({
              kind: record.kind,
              selectedText: record.anchor.exact,
              anchor: record.anchor,
              ...(textResult !== undefined ? { result: textResult } : {}),
              ...(readingAid ? { readingAid } : {}),
              loading: false,
              position: positionResearchPopover(
                { left: pos.x, top: pos.y, bottom: pos.y + 20, width: 24 },
                window.innerWidth,
              ),
            });
          }
        }}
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
