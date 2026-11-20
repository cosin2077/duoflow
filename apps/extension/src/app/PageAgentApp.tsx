import { PRODUCT_NAME } from "@web-assist/brand";
import {
  type AgentEnvironmentContext,
  type AgentSessionSnapshot,
  type AnnotationRecord,
  type CanonicalMessage,
  CanonicalMessageSchema,
  type ConversationDraft,
  type ConversationId,
  createId,
  DEFAULT_STARTER_TEMPLATES,
  type PageAnnotationRecord,
  type PageLayoutSettings,
  type QueuedInstruction,
  type QueuedInstructionId,
  type ReadingAidResult,
  ReadingAidResultSchema,
  type ResearchAnchorRecord,
  ResearchAnchorRecordSchema,
  type RunEventType,
  type RuntimeTask,
  SettingsSnapshotSchema,
  type ShortcutSettings,
  type StarterTemplate,
  type TextQuoteAnchor,
  type ToolCall,
} from "@web-assist/contracts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { type ShellCommandDetail, subscribeShellCommands } from "../content/shell-command-bus";
import { getActiveRun, setActiveRun, subscribeActiveRun } from "../features/agent/active-run";
import {
  type OperationPointerSessionSource,
  selectOperationPointerActivity,
} from "../features/agent/operation-pointer-state";
import { isDeepResearchRequest, stripDeepResearchCommand } from "../features/agent/research-mode";
import { createRunUpdateCoalescer } from "../features/agent/run-update-coalescer";
import { type AgentSource, chromeAgentSource } from "../features/agent/source";
import { ArtifactPreviewDialog, downloadArtifactFile } from "../features/artifacts/preview";
import type { ResolvedArtifact } from "../features/artifacts/service";
import {
  type ArtifactSource,
  chromeArtifactSource,
  createMemoryArtifactSource,
} from "../features/artifacts/source";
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
import { ChatShell } from "../features/chat/ChatShell";
import { conversationFileCount } from "../features/chat/conversation-file-count";
import { ConversationDraftController } from "../features/chat/draft-controller";
import {
  type ConversationDraftSource,
  chromeConversationDraftSource,
  createMemoryConversationDraftSource,
} from "../features/chat/draft-source";
import {
  type EditorClientCallbacks,
  type EditorHandoffClient,
  openSidePanelForHandoff,
} from "../features/chat/editor-handoff-client";
import { projectHistoryForDisplay } from "../features/chat/history-display";
import {
  calculatePageMaximized,
  clampLauncher,
  clampPanel,
  clampSheetDragHeight,
  createDefaultLauncher,
  createDefaultPanel,
  followsDefaultPanelWidth,
  isLegacyDefaultPanel,
  type LauncherPosition,
  mobileKeyboardPanelViewport,
  movePanel,
  PANEL_RESIZE_DIRECTIONS,
  type PanelGeometry,
  type ResizeDirection,
  resizePanel,
  resolveSheetDrag,
  SHEET_PEEK_VH,
  withDefaultPanelWidth,
} from "../features/chat/panel-geometry";
import { PROVIDER_NOT_CONFIGURED_ERROR } from "../features/chat/provider-onboarding";
import { isOlderSnapshot, mergeSnapshotIntoList } from "../features/chat/session-snapshots";
import { DEFAULT_USAGE_LIMITS, projectSessionUsage } from "../features/chat/session-usage";
import { useConversationApprovalView } from "../features/chat/use-conversation-approval-view";
import { useConversationDraft } from "../features/chat/use-conversation-draft";
import { useEditorHandoff } from "../features/chat/use-editor-handoff";
import { anchorToPosition, miniAnswerWidth, positionToAnchor } from "../features/mini-hud/geometry";
import { MiniHud } from "../features/mini-hud/MiniHud";
import { PageAgentFab } from "../features/notifications/PageAgentFab";
import {
  derivePageAgentLauncherState,
  type PageAgentLauncherOutcome,
  updateUnseenLauncherOutcomes,
} from "../features/notifications/page-agent-launcher";
import {
  dismissToast,
  type PageToast,
  pageToastForTransition,
  resolvePageToastPlacement,
  ToastViewport,
  upsertToast,
} from "../features/notifications/page-toasts";
import { forwardPageNotification } from "../features/notifications/sidepanel-notifications";
import { needsUserInput, TabStatusController } from "../features/notifications/tab-status";
import { AnnotationManager } from "../features/research/AnnotationManager";
import { stopAnchoredConversation } from "../features/research/anchor-deletion";
import { AnnotationEditor } from "../features/research/annotation-editor";
import {
  createBrowserAnnotationRenderer,
  ResearchAnchorRenderer,
} from "../features/research/annotation-renderer";
import { buildClipEntries, type ClipEntry } from "../features/research/clips";
import {
  avoidFloatingOverlap,
  clampResearchCard,
  positionResearchPopover,
  type ResearchPopoverPosition,
} from "../features/research/floating-position";
import { type HoldSelection, HoldToExplainController } from "../features/research/hold-to-explain";
import { InlineAgentCard, TranslationCard } from "../features/research/inline-agent";
import {
  type CollectOverlapDetail,
  isOverlapClickHandled,
  markOverlapClickHandled,
  mergeOverlapCandidates,
  type OpenOverlapDetail,
  type OverlapCandidate,
  WEB_ASSIST_COLLECT_OVERLAP_EVENT,
  WEB_ASSIST_DISMISS_V3_CARD_EVENT,
  WEB_ASSIST_OPEN_OVERLAP_EVENT,
  WEB_ASSIST_V3_CARD_OPENED_EVENT,
} from "../features/research/overlap-candidates";
import { readingAidContextFromRange } from "../features/research/reading-aid-context";
import { ResearchAnchorIcons } from "../features/research/research-anchor-icons";
import { isChineseSelection } from "../features/research/selection-language";
import { beginSelectionOperationMarker } from "../features/research/selection-operation-marker";
import { trimSelectionRange } from "../features/research/selection-range";
import { SelectionBar, SelectionToolbar } from "../features/research/selection-toolbar";
import { chromeResearchSource, type ResearchSource } from "../features/research/source";
import {
  createTextQuote,
  createTextQuoteSegments,
  findExactPageAnnotationMatches,
  normalizePageKey,
  resolveTextQuote,
} from "../features/research/text-quote";
import type { RuntimeTaskSource } from "../features/runtime/RuntimeTasksView";
import { chromeRuntimeTaskSource } from "../features/runtime/source";
import { PageDismissConfirmation } from "../features/settings/PageDismissConfirmation";
import { chromePublicSettingsSource, type PublicSettingsSource } from "../features/settings/public";
import { chromeExtensionSource, type ExtensionSource } from "../features/shell/source";
import { chromeTrajectorySource, type TrajectorySource } from "../features/trajectory/source";
import { RpcClientError } from "../platform/messaging/client";
import { type PageUiState, pageUiStateFor } from "../platform/ui/page-ui-state";
import { preferredScrollBehavior } from "../platform/ui/reduced-motion";
import { deepActiveElement, lockDocumentScroll } from "../platform/ui/ui-root";
import styles from "../styles/shared.css?inline";

const CONFIGURATION_ERROR = PROVIDER_NOT_CONFIGURED_ERROR;
const START_ERROR = "Agent 启动失败，请查看错误详情后重试";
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

/**
 * Whether the keystroke belongs to a text field. Narrower than {@link acceptsTextInput}: it only
 * covers real editable controls, so a shortcut still works while any button or panel chrome has
 * focus. `acceptsTextInput` keeps its historical meaning for the panel-wide shortcuts.
 *
 * Inside a shadow tree the browser retargets `event.target` to the shadow host, so the composed
 * path is checked first and the deep active element is the fallback. Without this the composer
 * (which lives in the extension's shadow root) looked like untargeted page chrome.
 */
function isTextEntryTarget(event: KeyboardEvent): boolean {
  const composed = event.composedPath?.()[0];
  const candidates: (EventTarget | Element | null)[] = [
    composed ?? null,
    event.target,
    typeof document === "undefined" ? null : deepActiveElement(document),
  ];
  return candidates.some(
    (candidate) =>
      candidate instanceof HTMLTextAreaElement ||
      candidate instanceof HTMLInputElement ||
      (candidate instanceof HTMLElement && candidate.isContentEditable),
  );
}

/** A stop that arrives after the run has already ended is success, not a failure. */
function stopAlreadyFinished(error: unknown): boolean {
  if (!(error instanceof RpcClientError) || error.code !== "NOT_FOUND") return false;
  return /not active|not available/i.test(error.message);
}

function visibleError(error: unknown, fallback: string): string {
  const candidates =
    error instanceof Error
      ? [error.message]
      : error && typeof error === "object"
        ? [
            "message" in error && typeof error.message === "string" ? error.message : "",
            "error" in error && typeof error.error === "string" ? error.error : "",
            "detail" in error && typeof error.detail === "string" ? error.detail : "",
            "reason" in error && typeof error.reason === "string" ? error.reason : "",
          ]
        : [];
  const message = candidates.find((value) => value.trim())?.trim() ?? "";
  return /[\u3400-\u9fff]/u.test(message) && !/(api.?key|token|secret|authorization)/i.test(message)
    ? message
    : fallback;
}

function pageAnnotationForManager(record: PageAnnotationRecord): AnnotationRecord | undefined {
  if (record.target.kind !== "text") return undefined;
  const color = record.presentation.color;
  return {
    id: record.id,
    pageKey: record.pageKey,
    anchor: {
      exact: record.target.anchor.exact,
      prefix: record.target.anchor.prefix ?? "",
      suffix: record.target.anchor.suffix ?? "",
      start: record.target.anchor.startHint ?? 0,
      end:
        record.target.anchor.endHint ??
        (record.target.anchor.startHint ?? 0) + record.target.anchor.exact.length,
    },
    color: color === "auto" ? "yellow" : color,
    ...(record.content?.sections?.length
      ? { note: record.content.sections.map((section) => section.markdown).join("\n\n") }
      : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

async function createAnnotationsForSelection(
  source: ResearchSource,
  input: {
    pageUrl: string;
    range: Range;
    segments?: readonly TextQuoteAnchor[];
    color: Parameters<ResearchSource["createAnnotation"]>[0]["color"];
    note?: string;
  },
): Promise<AnnotationRecord[]> {
  const anchors = input.segments?.length ? input.segments : createTextQuoteSegments(input.range);
  const items = anchors.map((anchor) => ({
    anchor,
    color: input.color,
    ...(input.note === undefined ? {} : { note: input.note }),
  }));
  if (items.length === 1) {
    const item = items[0];
    if (!item) throw new Error("Selection annotation is missing");
    return [await source.createAnnotation({ pageUrl: input.pageUrl, ...item })];
  }
  return source.createAnnotationBatch({ pageUrl: input.pageUrl, items });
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
    update(instructionId: QueuedInstructionId, content: string, researchMode?: boolean) {
      run(
        () => source.updateQueued(runId, instructionId, content, researchMode),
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
  segments?: TextQuoteAnchor[];
  text: string;
  position: ResearchPopoverPosition;
  toolbarPosition: ResearchPopoverPosition;
}

interface InlineSelectionInput {
  text: string;
  position: ResearchPopoverPosition;
  anchor?: TextQuoteAnchor;
  range?: Range;
}

function environmentForSelection(
  selection: SelectionState | undefined,
  annotations: readonly AnnotationRecord[] = [],
): AgentEnvironmentContext {
  const ancestor = selection?.range.commonAncestorContainer;
  const element = ancestor instanceof Element ? ancestor : ancestor?.parentElement;
  const elementText = element?.textContent?.replace(/\s+/g, " ").trim().slice(0, 500);
  return {
    page: {
      host: window.location.host,
      path: window.location.pathname || "/",
      title: document.title,
    },
    ...(selection === undefined
      ? {}
      : {
          selection: {
            text: selection.text.slice(0, 20_000),
            ...(element === null || element === undefined
              ? {}
              : { elementTag: element.tagName.toLowerCase() }),
            ...(elementText ? { elementText } : {}),
            sourceHost: window.location.host,
            sourcePath: window.location.pathname || "/",
          },
        }),
    ...(annotations.length === 0
      ? {}
      : {
          annotations: annotations.slice(-20).map((annotation) => ({
            text: annotation.anchor.exact.slice(0, 240),
            color: annotation.color,
            ...(annotation.note ? { note: annotation.note.slice(0, 300) } : {}),
          })),
        }),
  };
}

interface PanelInteraction {
  kind: "move" | "resize";
  pointerX: number;
  pointerY: number;
  panel: PanelGeometry;
  direction?: ResizeDirection;
  pointerId: number;
}

interface InlineAgentState {
  mode: "question" | "loading" | "answer";
  selectedText: string;
  position: ResearchPopoverPosition;
  conversationId: ConversationId;
  anchor?: TextQuoteAnchor;
  range?: Range;
  researchAnchorId?: ResearchAnchorRecord["id"];
  response?: string;
  queueError?: string;
  session?: AgentSessionSnapshot;
  queuedInstructions?: QueuedInstruction[];
  size?: { width: number; height: number };
}

interface TranslationCardState {
  kind?: "translation" | "explanation";
  mode: "loading" | "answer" | "error";
  selectedText: string;
  position: ResearchPopoverPosition;
  size?: { width: number; height: number };
  anchor?: TextQuoteAnchor;
  range?: Range;
  researchAnchorId?: ResearchAnchorRecord["id"];
  pageKey?: string;
  response?: string;
  readingAid?: ReadingAidResult;
  error?: string;
  taskId?: number;
  cancelable?: boolean;
}

interface PageAnnotationEditorState {
  record: PageAnnotationRecord;
  text: string;
  note: string;
  position: ResearchPopoverPosition;
}

function readingAidFromRecord(
  record: Extract<ResearchAnchorRecord, { kind: "translation" | "explanation" }>,
): ReadingAidResult | undefined {
  const parsed = ReadingAidResultSchema.safeParse({
    kind: record.kind,
    ...(record.translation === undefined ? {} : { translation: record.translation }),
    ...(record.explanation === undefined ? {} : { explanation: record.explanation }),
    sources: record.sources,
  });
  return parsed.success ? parsed.data : undefined;
}

function savedReadingAidState(
  record: Extract<ResearchAnchorRecord, { kind: "translation" | "explanation" }>,
  taskId?: number,
  cancelable = false,
): Pick<
  TranslationCardState,
  | "kind"
  | "mode"
  | "researchAnchorId"
  | "pageKey"
  | "response"
  | "readingAid"
  | "error"
  | "taskId"
  | "cancelable"
> {
  const common = { kind: record.kind, researchAnchorId: record.id, pageKey: record.pageKey };
  if (taskId !== undefined) return { ...common, mode: "loading", taskId, cancelable };
  const response = record.content ?? record.explanation ?? record.translation;
  if (record.model === "pending") {
    return {
      ...common,
      mode: "error",
      error: !response || response.startsWith("正在") ? "上次处理未完成，请重试" : response,
    };
  }
  const readingAid = readingAidFromRecord(record);
  return {
    ...common,
    mode: "answer",
    ...(response === undefined ? {} : { response }),
    ...(readingAid === undefined ? {} : { readingAid }),
  };
}

function sameSelectionAnchor(left: TextQuoteAnchor, right: TextQuoteAnchor): boolean {
  return (
    left.exact === right.exact &&
    left.prefix === right.prefix &&
    left.suffix === right.suffix &&
    left.start === right.start &&
    left.end === right.end
  );
}

function readingAidTaskKey(pageUrl: string, anchor: TextQuoteAnchor): string {
  return `${normalizePageKey(pageUrl)}\0${anchor.start}\0${anchor.end}\0${anchor.exact}\0${anchor.prefix}\0${anchor.suffix}`;
}

function matchesTranslationTarget(
  active: TranslationCardState | undefined,
  requested: TranslationCardState,
  recordId = requested.researchAnchorId,
): active is TranslationCardState {
  if (!active) return false;
  if (recordId && active.researchAnchorId) return recordId === active.researchAnchorId;
  if (requested.anchor || active.anchor)
    return (
      !!requested.anchor && !!active.anchor && sameSelectionAnchor(active.anchor, requested.anchor)
    );
  return active.selectedText === requested.selectedText && active.range === requested.range;
}

function isSameOriginSnapshot(snapshot: AgentSessionSnapshot, currentOrigin: string): boolean {
  const targetUrl = snapshot.run.target?.url;
  if (!targetUrl) return true;
  try {
    return new URL(targetUrl).origin === currentOrigin;
  } catch {
    return true;
  }
}

function inlineStateFromSnapshot(
  current: InlineAgentState,
  snapshot: AgentSessionSnapshot,
  starting = false,
): InlineAgentState {
  if (isOlderSnapshot(current.session, snapshot)) return current;
  const response = [...snapshot.messages]
    .reverse()
    .find((message) => message.role === "assistant" && message.content.trim())?.content;
  const running = ["running", "waiting_model", "waiting_tool", "waiting_document"].includes(
    snapshot.run.status,
  );
  const draft = snapshot.run.status === "created" && snapshot.messages.length === 0;
  return {
    ...current,
    mode: draft && !starting ? "question" : draft || running ? "loading" : "answer",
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

const INLINE_CARD_DEFAULTS = {
  width: 320,
  height: 280,
  minWidth: 320,
  minHeight: 280,
  maxWidth: 640,
} as const;

function avoidMainPanelOverlap(current: InlineAgentState, panel: PanelGeometry): InlineAgentState {
  if (window.innerWidth <= 480) return current;
  const width = current.size?.width ?? 320;
  const height = current.size?.height ?? 280;
  const floating = {
    x: current.position.alignment === "left" ? current.position.x : current.position.x - width / 2,
    y:
      current.position.alignment === "left" || current.position.placement === "bottom"
        ? current.position.y
        : current.position.y - height,
    width,
    height,
  };
  const moved = avoidFloatingOverlap(floating, panel, viewportSize());
  if (moved.x === floating.x && moved.y === floating.y) return current;
  return {
    ...current,
    position: { x: moved.x, y: moved.y, placement: "bottom", alignment: "left" },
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
  trajectorySource,
  artifactSource,
  draftSource,
  extensionSource,
  settingsSource,
  ttsSource,
  captureSource,
  runtimeTaskSource,
  operationPointerSource,
  pageUiState: providedPageUiState,
  connectHandoff,
  handoffEnabled,
  initialDocked,
}: {
  researchSource?: ResearchSource;
  agentSource?: AgentSource;
  trajectorySource?: TrajectorySource;
  artifactSource?: ArtifactSource;
  draftSource?: ConversationDraftSource;
  extensionSource?: ExtensionSource;
  settingsSource?: PublicSettingsSource;
  ttsSource?: SpeechPlaybackStarter;
  captureSource?: ScreenshotCaptureSource;
  runtimeTaskSource?: RuntimeTaskSource;
  operationPointerSource?: OperationPointerSessionSource;
  pageUiState?: PageUiState;
  connectHandoff?: ((callbacks: EditorClientCallbacks) => EditorHandoffClient) | undefined;
  handoffEnabled?: boolean | undefined;
  initialDocked?: boolean | undefined;
}) {
  const pageUiState = providedPageUiState ?? pageUiStateFor(document);
  const dismissed = useSyncExternalStore(pageUiState.subscribe, pageUiState.snapshot);
  const source = researchSource ?? chromeResearchSource;
  const memoryArtifacts = useMemo(() => createMemoryArtifactSource(), []);
  const artifacts =
    artifactSource ?? (typeof chrome === "undefined" ? memoryArtifacts : chromeArtifactSource);
  const memoryDraftSource = useMemo(() => createMemoryConversationDraftSource(), []);
  const drafts =
    draftSource ??
    (typeof chrome === "undefined" ? memoryDraftSource : chromeConversationDraftSource);
  const draftController = useMemo(
    () => new ConversationDraftController(drafts, artifacts),
    [artifacts, drafts],
  );
  const browserAgentSource =
    agentSource ?? (typeof chrome === "undefined" ? undefined : chromeAgentSource);
  const browserTrajectorySource =
    trajectorySource ?? (typeof chrome === "undefined" ? undefined : chromeTrajectorySource);
  const browserExtensionSource =
    extensionSource ?? (typeof chrome === "undefined" ? undefined : chromeExtensionSource);
  const publicSettingsSource =
    settingsSource ?? (typeof chrome === "undefined" ? undefined : chromePublicSettingsSource);
  const browserCaptureSource =
    captureSource ?? (typeof chrome === "undefined" ? undefined : chromeScreenshotCaptureSource);
  const browserRuntimeTaskSource =
    runtimeTaskSource ?? (typeof chrome === "undefined" ? undefined : chromeRuntimeTaskSource);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelSessionKey = `wa:page-panel-open:${location.href}`;
  const [open, setOpen] = useState(() => {
    try {
      return window.sessionStorage.getItem(panelSessionKey) === "1";
    } catch {
      return false;
    }
  });
  const [uiMode, setUiMode] = useState<"full" | "mini">("full");
  const [miniPosition, setMiniPosition] = useState<{ left: number; bottom: number } | null>(null);
  const [miniAnswerExpanded, setMiniAnswerExpanded] = useState(true);
  const miniPositionSave = useRef({ sequence: 0, pending: false });
  const miniExpandedSave = useRef({ sequence: 0, pending: false });
  const miniOpenSave = useRef({ sequence: 0, pending: false });
  const saveMiniHudOpenRef = useRef<(open: boolean) => void>(() => undefined);
  const [starterTemplates, setStarterTemplates] =
    useState<readonly StarterTemplate[]>(DEFAULT_STARTER_TEMPLATES);
  const [miniHudOpen, setMiniHudOpen] = useState(false);
  const miniHudOpenRef = useRef(false);
  miniHudOpenRef.current = miniHudOpen;
  const [expandedForApproval, setExpandedForApproval] = useState(false);
  const expandedForApprovalRef = useRef(false);
  expandedForApprovalRef.current = expandedForApproval;
  const uiModeSaveSeq = useRef(0);
  /** 本页用户显式选择的界面模式；undefined 表示跟随设置。 */
  const userUiMode = useRef<"full" | "mini" | undefined>(undefined);
  // Review: closing keeps the panel mounted for the exit animation before the real unmount.
  const [closing, setClosing] = useState(false);
  const [panelRetained, setPanelRetained] = useState(false);
  const [surfaceTransition, setSurfaceTransition] = useState<"full" | "mini">();
  /** The page panel has already finished its entrance move in this mount. */
  const [surfaceMounted, setSurfaceMounted] = useState(false);
  useEffect(() => {
    if (surfaceTransition) return;
    if (open || closing) setSurfaceMounted(true);
  }, [open, closing, surfaceTransition]);
  useEffect(() => {
    if (!surfaceTransition) return;
    const timer = window.setTimeout(() => setSurfaceTransition(undefined), 160);
    return () => window.clearTimeout(timer);
  }, [surfaceTransition]);
  const panelScroll = useRef<number | undefined>(undefined);
  const windowPanelScroll = useRef<number | undefined>(undefined);
  const closePanel = useCallback(() => {
    selectionRef.current = undefined;
    setSelection(undefined);
    setPanelRetained(false);
    setOpen(false);
    setClosing(true);
    if (expandedForApprovalRef.current) {
      setExpandedForApproval(false);
      setMiniHudOpen(true);
    }
  }, []);
  useEffect(() => {
    if (!closing) return;
    if (open) {
      // Reopened while the exit animation is still playing; cancel the unmount.
      setClosing(false);
      return;
    }
    const timer = window.setTimeout(() => setClosing(false), 260);
    return () => window.clearTimeout(timer);
  }, [closing, open]);
  const panelOpenRef = useRef(false);
  panelOpenRef.current = open;
  useEffect(() => {
    try {
      window.sessionStorage.setItem(panelSessionKey, open ? "1" : "0");
    } catch {
      // Private mode can reject storage; the panel still works for this load.
    }
  }, [open, panelSessionKey]);
  const uiModeRef = useRef(uiMode);
  uiModeRef.current = uiMode;
  const togglePanel = useCallback(() => {
    // mini 模式下 FAB 与全局快捷键只切换 HUD 显隐，不打开完整面板。
    // 显隐是设置项：先落盘再应用，保存失败由保存函数回滚并提示。
    if (uiModeRef.current === "mini" && !expandedForApprovalRef.current) {
      saveMiniHudOpenRef.current(!miniHudOpenRef.current);
      return;
    }
    if (panelOpenRef.current) closePanel();
    else {
      setClosing(false);
      setOpen(true);
    }
  }, [closePanel]);
  /**
   * 单一入口：任何需要「让用户看到对话」的路径都走这里，保证 mini 与完整面板互斥，
   * 不会出现两个表面同时可见。
   */
  const openSurface = useCallback(() => {
    if (uiModeRef.current === "mini" && !expandedForApprovalRef.current) {
      saveMiniHudOpenRef.current(true);
    } else {
      setClosing(false);
      setOpen(true);
    }
  }, []);
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  const [unseenLauncherOutcomes, setUnseenLauncherOutcomes] = useState<
    ReadonlyMap<string, Exclude<PageAgentLauncherOutcome, undefined>>
  >(() => new Map());
  const [pageDismissTrigger, setPageDismissTrigger] = useState<HTMLButtonElement | null>(null);
  const [pageUrl, setPageUrl] = useState(() => location.href);
  const [miniDraft, setMiniDraft] = useState("");
  const [messages, setMessages] = useState<CanonicalMessage[]>([]);
  const [session, setSession] = useState<AgentSessionSnapshot>();
  const selectedSession = useRef<AgentSessionSnapshot | undefined>(undefined);
  useLayoutEffect(() => {
    selectedSession.current = session;
  }, [session]);
  const [pendingApproval, setPendingApproval] = useState<ToolCall>();
  const [defaultConversationMode, setDefaultConversationMode] =
    useState<import("@web-assist/contracts").RunMode>();
  const [inheritedExecutionMode, setInheritedExecutionMode] =
    useState<import("@web-assist/contracts").RunMode>();
  const [approvalError, setApprovalError] = useState<string>();
  const [inlinePendingApproval, setInlinePendingApproval] = useState<ToolCall>();
  const [inlineApprovalError, setInlineApprovalError] = useState<string>();
  const [conversations, setConversations] = useState<AgentSessionSnapshot[]>([]);
  const [queuedInstructions, setQueuedInstructions] = useState<QueuedInstruction[]>([]);
  const [queueCounts, setQueueCounts] = useState<Record<string, number>>({});
  const [recoveryRunIds, setRecoveryRunIds] = useState<Set<string>>(() => new Set());
  const [runtimeTasks, setRuntimeTasks] = useState<RuntimeTask[]>([]);
  const [agentError, setAgentError] = useState<string>();
  const [stoppingRunIds, setStoppingRunIds] = useState<Set<string>>(() => new Set());
  const [providerConfigured, setProviderConfigured] = useState<boolean>();
  const [historyDisplayMode, setHistoryDisplayMode] = useState<"context" | "full">("context");
  const [runningSendMode, setRunningSendMode] = useState<"queue" | "steer">("queue");
  const [holdToExplainEnabled, setHoldToExplainEnabled] = useState(true);
  const [spokenSelection, setSpokenSelection] = useState<string>();
  const [fabHoldReady, setFabHoldReady] = useState(false);
  const [showUsageStats, setShowUsageStats] = useState(false);
  const [usageLimits, setUsageLimits] = useState(DEFAULT_USAGE_LIMITS);
  const [shortcuts, setShortcuts] = useState<ShortcutSettings>(defaultShortcuts);
  const [panel, setPanel] = useState<PanelGeometry>(() => createDefaultPanel(viewportSize()));
  const [mobilePanelViewport, setMobilePanelViewport] = useState(() =>
    mobileKeyboardPanelViewport(window.innerHeight, window.visualViewport),
  );
  const [panelInteraction, setPanelInteraction] = useState<PanelInteraction>();
  const [panelMaximized, setPanelMaximized] = useState(false);
  const panelModeChanged = useRef(false);
  const [resizeBadgeVisible, setResizeBadgeVisible] = useState(false);
  const resizing = panelInteraction?.kind === "resize";
  useEffect(() => {
    if (resizing) {
      setResizeBadgeVisible(true);
      return;
    }
    const timer = window.setTimeout(() => setResizeBadgeVisible(false), 160);
    return () => window.clearTimeout(timer);
  }, [resizing]);
  const panelMaximizedRef = useRef(false);
  panelMaximizedRef.current = panelMaximized;
  const [panelDocked, setPanelDocked] = useState(initialDocked ?? false);
  /**
   * Mobile bottom sheet: drag the handle to resize between peek/expanded, or dismiss.
   * `height` is the live value (dvh units) so the finger never lags the sheet.
   */
  const [sheetHeight, setSheetHeight] = useState<number | undefined>(undefined);
  const [sheetDragging, setSheetDragging] = useState(false);
  const sheetDrag = useRef<
    { id: number; startY: number; startHeight: number; moved: boolean } | undefined
  >(undefined);
  const [pageViewportWidth, setPageViewportWidth] = useState(() => window.innerWidth);
  // False only after readiness says the extension is off. A user dismiss stays in pageUiState
  // and must not be undone when this flips back to true.
  const [extensionEnabled, setExtensionEnabled] = useState(true);
  const canReadSelection =
    ttsSource !== undefined ||
    (typeof window.speechSynthesis?.speak === "function" &&
      typeof window.SpeechSynthesisUtterance === "function");
  const speechPlayback = useSpeechPlayback({
    enabled: !dismissed && extensionEnabled,
    scope: `${pageUrl}:${session?.conversation.id ?? ""}`,
    start: ttsSource,
  });
  const { state: speechState, stop: stopSpeech } = speechPlayback;
  useEffect(() => {
    if (speechState?.id !== "selection") setSpokenSelection(undefined);
  }, [speechState]);
  const narrowViewport = pageViewportWidth <= 480;
  const [maximizedViewport, setMaximizedViewport] = useState(() => ({
    x: window.visualViewport?.offsetLeft ?? 0,
    y: window.visualViewport?.offsetTop ?? 0,
    width: window.visualViewport?.width ?? window.innerWidth,
    height: window.visualViewport?.height ?? window.innerHeight,
  }));
  // WA-031: The panel floats over the page by default and does not push page layout.
  // Layout space on documentElement is only reserved when the user explicitly chooses "dock"
  // and the panel is positioned at an edge.
  useEffect(() => {
    if (!panelDocked || dismissed || (!open && !closing) || panelMaximized || narrowViewport)
      return;
    // Check if the panel is docked at an edge (within 24px of edge)
    const atRight = pageViewportWidth - (panel.x + panel.width) <= 24;
    const atLeft = panel.x <= 24;
    if (!atRight && !atLeft) return;

    // Minimum host page floor raised from 280px to 480px. If remaining width < 480px, switch to overlay.
    const hostFloor = 480;
    if (pageViewportWidth - panel.width < hostFloor) return;

    const root = document.documentElement;
    const reserve = 12;
    const onRightHalf = atRight;
    const property = onRightHalf ? "padding-right" : "padding-left";
    const previous = root.style.getPropertyValue(property);
    const priority = root.style.getPropertyPriority(property);
    const existing =
      Number.parseFloat(window.getComputedStyle(root).getPropertyValue(property)) || 0;
    const overlap = onRightHalf ? pageViewportWidth - panel.x : panel.x + panel.width;
    const capped = Math.max(
      0,
      Math.min(Math.round(overlap + reserve), pageViewportWidth - hostFloor),
    );
    const reserved = `${Math.max(existing, capped)}px`;
    root.style.setProperty(property, reserved, priority);
    return () => {
      // The host may have updated its own layout while the panel was open.
      if (
        root.style.getPropertyValue(property) !== reserved ||
        root.style.getPropertyPriority(property) !== priority
      )
        return;
      if (previous) root.style.setProperty(property, previous, priority);
      else root.style.removeProperty(property);
    };
  }, [
    panelDocked,
    dismissed,
    open,
    closing,
    panelMaximized,
    panel.x,
    panel.width,
    pageViewportWidth,
    narrowViewport,
  ]);
  // Mobile counterpart of the padding reservation: the narrow drawer leaves the host page
  // exposed above it, and that exposed part must not scroll underneath. Reuse the shared
  // refcounted scroll lock (ui-root, same one the image lightbox uses) while the sheet is
  // mounted — including the data-closing exit window — and release on close/unmount.
  useEffect(() => {
    if (dismissed || (!open && !closing)) return;
    if (!narrowViewport || panelMaximized) return;
    return lockDocumentScroll(document);
  }, [dismissed, open, closing, narrowViewport, panelMaximized]);
  // Last viewport at which the panel was still a docked window (not the narrow full-bleed drawer).
  const lastDockedViewportRef = useRef(viewportSize());
  useEffect(() => {
    const refresh = () => {
      const next = viewportSize();
      setPageViewportWidth(window.innerWidth);
      setMaximizedViewport({
        x: window.visualViewport?.offsetLeft ?? 0,
        y: window.visualViewport?.offsetTop ?? 0,
        width: window.visualViewport?.width ?? window.innerWidth,
        height: window.visualViewport?.height ?? window.innerHeight,
      });
      // While the panel is the narrow drawer it renders full-bleed, so its inline geometry no
      // longer describes the docked window. Writing the drawer width back would later look like
      // a user-chosen size and strand the panel at the left clamp once the viewport widens again.
      if (next.width <= 480) return;
      const docked = lastDockedViewportRef.current;
      lastDockedViewportRef.current = next;
      setPanel((current) =>
        followsDefaultPanelWidth(current.width, docked) || isLegacyDefaultPanel(current, docked)
          ? withDefaultPanelWidth(current, next)
          : clampPanel(current, next),
      );
    };
    window.addEventListener("resize", refresh);
    window.visualViewport?.addEventListener("resize", refresh);
    window.visualViewport?.addEventListener("scroll", refresh);
    // A resize can arrive before effects subscribe during content-script startup.
    refresh();
    return () => {
      window.removeEventListener("resize", refresh);
      window.visualViewport?.removeEventListener("resize", refresh);
      window.visualViewport?.removeEventListener("scroll", refresh);
    };
  }, []);
  const [launcher, setLauncher] = useState<LauncherPosition>(() =>
    createDefaultLauncher(viewportSize()),
  );
  const [selection, setSelection] = useState<SelectionState>();
  const [editingAnnotation, setEditingAnnotation] = useState(false);
  const [editingAnnotationSelection, setEditingAnnotationSelection] = useState<SelectionState>();
  const [editingPageAnnotation, setEditingPageAnnotation] = useState<PageAnnotationEditorState>();
  const [managingAnnotationId, setManagingAnnotationId] = useState<AnnotationRecord["id"]>();
  const [managingAnnotationCandidates, setManagingAnnotationCandidates] = useState<
    AnnotationRecord[]
  >([]);
  const [inlineAgent, setInlineAgent] = useState<InlineAgentState>();
  const [overlapCandidates, setOverlapCandidates] = useState<OverlapCandidate[]>([]);
  const inlineViewVersion = useRef(0);
  const inlineStarts = useRef(new Set<ConversationId>());
  const dismissV3AnnotationCard = useCallback(() => {
    document.dispatchEvent(new CustomEvent(WEB_ASSIST_DISMISS_V3_CARD_EVENT));
  }, []);
  const closeInlineAgent = useCallback(() => {
    inlineViewVersion.current += 1;
    setInlineAgent(undefined);
    setOverlapCandidates([]);
  }, []);
  const dismissSelectionToolbar = useCallback(() => {
    selectionRef.current = undefined;
    recentSelection.current = undefined;
    setSelection(undefined);
    document.getSelection()?.removeAllRanges();
  }, []);
  const [translationCard, setTranslationCard] = useState<TranslationCardState>();
  const visibleTranslationTask = useRef<{ taskId: number; pageKey: string } | undefined>(undefined);
  const bindTranslationTask = useCallback((taskId: number | undefined) => {
    visibleTranslationTask.current =
      taskId === undefined ? undefined : { taskId, pageKey: normalizePageKey(location.href) };
  }, []);
  const isTranslationTaskVisible = useCallback((taskId: number) => {
    const active = visibleTranslationTask.current;
    return active?.taskId === taskId && active.pageKey === normalizePageKey(location.href);
  }, []);
  const closeTranslationCard = useCallback(() => {
    visibleTranslationTask.current = undefined;
    setTranslationCard(undefined);
    setOverlapCandidates([]);
  }, []);
  const dismissOtherReadingCards = useCallback(
    (
      keep: "translation" | "inline" | "annotation" | "none",
      options?: { preserveOverlap?: boolean; dismissV3?: boolean },
    ) => {
      if (options?.dismissV3 !== false) dismissV3AnnotationCard();
      if (keep !== "translation") {
        visibleTranslationTask.current = undefined;
        setTranslationCard(undefined);
      }
      if (keep !== "inline") {
        inlineViewVersion.current += 1;
        setInlineAgent(undefined);
      }
      if (keep !== "annotation") {
        annotationOperationMarker.current?.clear();
        annotationOperationMarker.current = undefined;
        setEditingAnnotation(false);
        setEditingAnnotationSelection(undefined);
        setEditingPageAnnotation(undefined);
      }
      if (!options?.preserveOverlap) setOverlapCandidates([]);
    },
    [dismissV3AnnotationCard],
  );
  useLayoutEffect(() => {
    if (!speechState || speechState.id === "selection") return;
    if (speechState.id === "translation-card") {
      if (!translationCard) stopSpeech();
      return;
    }
    const spokenByInline =
      Boolean(inlineAgent) &&
      (inlineAgent?.session?.messages?.some((message) => message.id === speechState.id) ?? false);
    if (spokenByInline) return;
    if (!open || (uiMode !== "full" && !expandedForApproval)) stopSpeech();
  }, [expandedForApproval, inlineAgent, open, speechState, stopSpeech, translationCard, uiMode]);
  const cancelTranslationTask = useCallback((taskId: number | undefined) => {
    if (taskId === undefined) return;
    translationTaskControllers.current
      .get(taskId)
      ?.abort(new DOMException("用户取消页面理解", "AbortError"));
  }, []);
  const [previewArtifact, setPreviewArtifact] = useState<ResolvedArtifact>();
  const [pageToasts, setPageToasts] = useState<PageToast[]>([]);
  const pageToastClock = useRef(new WeakMap<PageToast, number>());
  const [captureFrame, setCaptureFrame] = useState<ScreenshotFrame>();
  const captureActive = useRef(false);
  const captureDialogOpen = useRef(false);
  const captureActionActive = useRef(false);
  const [captureActionBusy, setCaptureActionBusy] = useState(false);
  const [newConversationId] = useState<ConversationId>(() => createId("conversation"));
  const miniConversationId = session?.conversation.id ?? newConversationId;
  const miniCanonicalDraft = useConversationDraft(draftController, miniConversationId);
  const miniCanonicalText = miniCanonicalDraft?.draft.text;
  // Mini HUD 不持有第二份草稿真值：canonical 草稿变化（刷新恢复、其他表面编辑）时同步回来。
  useEffect(() => {
    setMiniDraft(miniCanonicalText ?? "");
  }, [miniCanonicalText]);
  const [annotations, setAnnotations] = useState<
    Awaited<ReturnType<ResearchSource["listAnnotations"]>>
  >([]);
  const [researchAnchors, setResearchAnchors] = useState<ResearchAnchorRecord[]>([]);
  const [siteAnnotations, setSiteAnnotations] = useState<AnnotationRecord[]>([]);
  const [siteResearchAnchors, setSiteResearchAnchors] = useState<ResearchAnchorRecord[]>([]);
  const [bfcacheRevision, setBfcacheRevision] = useState(0);
  const selectedRunId = useRef<string | undefined>(undefined);
  /** R7/P3: which conversation the side panel currently shows (fed by handoff presence). */
  const peerShowsConversationRef = useRef<((conversationId: string) => boolean) | undefined>(
    undefined,
  );
  const selectionRef = useRef<SelectionState | undefined>(undefined);
  const openInlineSelectionRef = useRef<((current: InlineSelectionInput) => void) | undefined>(
    undefined,
  );
  const readinessRequest = useRef(0);
  const pageLayout = useRef<PageLayoutSettings>({});
  const notificationTab = useRef<number | undefined>(undefined);
  const knownRuns = useRef(new Map<string, AgentSessionSnapshot["run"]>());
  const translationTaskId = useRef(0);
  const readingAidTasks = useRef(new Map<string, number>());
  const translationTaskControllers = useRef(new Map<number, AbortController>());
  const publishReadingAidRecord = useCallback((record: ResearchAnchorRecord) => {
    setResearchAnchors((records) =>
      record.pageKey === normalizePageKey(location.href)
        ? [...records.filter(({ id }) => id !== record.id), record]
        : records,
    );
    setSiteResearchAnchors((records) =>
      new URL(record.pageKey).origin === location.origin
        ? [...records.filter(({ id }) => id !== record.id), record]
        : records,
    );
  }, []);
  const recentSelection = useRef<
    | {
        value: SelectionState;
        capturedAt: number;
        consumed: boolean;
        pointer?: { x: number; y: number };
      }
    | undefined
  >(undefined);
  const annotationOperationMarker =
    useRef<ReturnType<typeof beginSelectionOperationMarker>>(undefined);
  const renderer = useMemo(
    // "native" 不在渲染器接受的联合类型里，会让每次调用都退回 MarkAnnotationRenderer，
    // 使默认高亮引擎形同虚设。缺省交给 createBrowserAnnotationRenderer 自己的默认值。
    () => createBrowserAnnotationRenderer(shortcuts?.highlightEngine),
    [shortcuts?.highlightEngine],
  );
  const researchAnchorRenderer = useMemo(() => new ResearchAnchorRenderer(), []);
  const tabStatus = useMemo(() => new TabStatusController(document), []);
  const refreshReadiness = useCallback(async () => {
    const requestId = ++readinessRequest.current;
    try {
      const readiness = await browserExtensionSource?.readiness();
      if (!readiness || requestId !== readinessRequest.current) return;
      setProviderConfigured(readiness.providerConfigured);
      setInheritedExecutionMode(readiness.executionMode);
      if (readiness.starterTemplates) setStarterTemplates(readiness.starterTemplates);
      if (!miniExpandedSave.current.pending)
        setMiniAnswerExpanded(readiness.miniAnswerExpanded ?? true);
      if (!miniPositionSave.current.pending) {
        const saved = readiness.pageLayout?.miniHud ?? null;
        if (saved && typeof chrome !== "undefined" && chrome?.storage?.local) {
          chrome.storage.local.get("wa:mini-hud-anchor", (result) => {
            const anchor = result?.["wa:mini-hud-anchor"];
            if (anchor && typeof anchor.offsetX === "number") {
              const pos = anchorToPosition(
                anchor,
                window.innerWidth,
                miniAnswerWidth(window.innerWidth),
              );
              setMiniPosition(pos);
            } else {
              setMiniPosition(saved);
            }
          });
        } else {
          setMiniPosition(saved);
        }
      }
      setDefaultConversationMode(
        readiness.defaultConversationExecutionMode === "inherit"
          ? undefined
          : readiness.defaultConversationExecutionMode,
      );
      setHistoryDisplayMode(readiness.historyDisplayMode);
      setRunningSendMode(readiness.runningSendMode ?? "queue");
      // 等本页模式保存结束后继续跟随其他标签页；显隐是设置项，刷新跟随持久化值
      // （普通刷新不会重开用户隐藏的 HUD；显式切入 mini 由 changeUiMode 归一为打开）。
      if (userUiMode.current === undefined) {
        const nextMode = readiness.uiMode ?? "full";
        const changed = uiModeRef.current !== nextMode;
        if (changed) setSurfaceTransition(undefined);
        setUiMode(nextMode);
        if (nextMode === "mini" && !expandedForApprovalRef.current) {
          if (!miniOpenSave.current.pending) setMiniHudOpen(readiness.miniHudOpen ?? true);
        } else if (nextMode === "full" && changed) {
          setMiniHudOpen(false);
        }
      }
      setHoldToExplainEnabled(readiness.holdToExplainEnabled ?? true);
      if (readiness.extensionEnabled === false) {
        setExtensionEnabled(false);
        setOpen(false);
        setMiniHudOpen(false);
      } else {
        setExtensionEnabled(true);
      }
      setShowUsageStats(readiness.showUsageStats);
      setUsageLimits({
        maxTurns: readiness.maxTurns,
        contextWindow: readiness.contextWindow,
      });
      if (readiness.shortcuts) setShortcuts(readiness.shortcuts);
      if (readiness.pageLayout) {
        if (!panelModeChanged.current && readiness.pageLayout.pageAgentPanelMode) {
          setPanelMaximized(readiness.pageLayout.pageAgentPanelMode === "max");
        }
        const restored: PageLayoutSettings = {};
        if (readiness.pageLayout.panel) {
          const viewport = viewportSize();
          const clamped = clampPanel(readiness.pageLayout.panel, viewport);
          // A remembered width that is still one of the defaults (including the historic fixed
          // 420px) has to follow the responsive default instead of freezing a narrow column.
          const nextPanel =
            followsDefaultPanelWidth(clamped.width, viewport) ||
            isLegacyDefaultPanel(clamped, viewport)
              ? withDefaultPanelWidth(clamped, viewport)
              : clamped;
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
  const saveMiniPosition = (position: { left: number; bottom: number } | null) => {
    setMiniPosition(position);
    if (position) {
      const anchor = positionToAnchor(
        position,
        window.innerWidth,
        miniAnswerWidth(window.innerWidth),
      );
      try {
        chrome?.storage?.local?.set?.({ "wa:mini-hud-anchor": anchor });
      } catch {
        // storage unavailable in tests
      }
    }
    if (!publicSettingsSource) return;
    const state = miniPositionSave.current;
    const sequence = ++state.sequence;
    state.pending = true;
    readinessRequest.current += 1;
    void publicSettingsSource
      .patch({ pageLayout: { miniHud: position } })
      .then((saved) => {
        if (state.sequence !== sequence) return;
        state.pending = false;
        setMiniPosition(saved.pageLayout.miniHud ?? null);
      })
      .catch(() => {
        if (state.sequence !== sequence) return;
        state.pending = false;
        pushPageToast("error", "迷你助手位置保存失败，请重试");
        void refreshReadiness();
      });
  };
  const saveMiniExpanded = (expanded: boolean) => {
    setMiniAnswerExpanded(expanded);
    if (!publicSettingsSource) return;
    const state = miniExpandedSave.current;
    const sequence = ++state.sequence;
    state.pending = true;
    readinessRequest.current += 1;
    void publicSettingsSource
      .patch({ agent: { miniAnswerExpanded: expanded } })
      .then((saved) => {
        if (state.sequence !== sequence) return;
        state.pending = false;
        setMiniAnswerExpanded(saved.agent.miniAnswerExpanded);
      })
      .catch(() => {
        if (state.sequence !== sequence) return;
        state.pending = false;
        pushPageToast("error", "迷你助手展开状态保存失败，请重试");
        void refreshReadiness();
      });
  };
  const saveMiniHudOpen = (open: boolean) => {
    setMiniHudOpen(open);
    if (!publicSettingsSource) return;
    const state = miniOpenSave.current;
    const sequence = ++state.sequence;
    state.pending = true;
    readinessRequest.current += 1;
    void publicSettingsSource
      .patch({ agent: { miniHudOpen: open } })
      .then((saved) => {
        if (state.sequence !== sequence) return;
        state.pending = false;
        setMiniHudOpen(saved.agent.miniHudOpen);
      })
      .catch(() => {
        if (state.sequence !== sequence) return;
        state.pending = false;
        pushPageToast("error", "迷你助手开关保存失败，请重试");
        void refreshReadiness();
      });
  };
  saveMiniHudOpenRef.current = saveMiniHudOpen;
  const selectSnapshot = useCallback(
    (snapshot: AgentSessionSnapshot | undefined) => {
      if (snapshot && isOlderSnapshot(selectedSession.current, snapshot)) return;
      selectedSession.current = snapshot;
      selectedRunId.current = snapshot?.run.id;
      setSession(snapshot);
      setMessages(projectHistoryForDisplay(snapshot?.messages ?? [], historyDisplayMode));
    },
    [historyDisplayMode],
  );
  const rememberSelection = useCallback(
    (snapshot: AgentSessionSnapshot | undefined) => {
      selectSnapshot(snapshot);
      void browserAgentSource
        ?.getTabId?.()
        .then((tabId) => {
          if (tabId !== undefined) return setActiveRun(tabId, snapshot?.run.id);
        })
        .catch(() => setAgentError("无法同步当前会话"));
    },
    [browserAgentSource, selectSnapshot],
  );
  const upsertSnapshot = useCallback((snapshot: AgentSessionSnapshot) => {
    setConversations((current) => mergeSnapshotIntoList(current, snapshot));
  }, []);
  const dismissPageToast = useCallback((id: string) => {
    setPageToasts((current) => dismissToast(current, id));
  }, []);
  const deliverPageToast = useCallback((toast: PageToast, showInPage = true) => {
    void forwardPageNotification(toast).then((delivered) => {
      if (!delivered && showInPage) setPageToasts((current) => upsertToast(current, toast));
    });
  }, []);
  const pushPageToast = useCallback(
    (
      kind: PageToast["kind"],
      title: string,
      options: Omit<PageToast, "id" | "kind" | "title"> = {},
    ) => {
      const toast: PageToast = { id: `local:${crypto.randomUUID()}`, kind, title, ...options };
      deliverPageToast(toast);
    },
    [deliverPageToast],
  );
  const pushChatNotification = useCallback(
    (toast: Omit<PageToast, "id">) =>
      deliverPageToast({ ...toast, id: `local:${crypto.randomUUID()}` }),
    [deliverPageToast],
  );
  const persistPanelMode = useCallback(
    (mode: "window" | "max") => {
      panelModeChanged.current = true;
      readinessRequest.current += 1;
      const sequence = ++uiModeSaveSeq.current;
      const previous = panelMaximizedRef.current;
      void Promise.resolve(
        publicSettingsSource?.patch({
          agent: { uiMode: "full" },
          pageLayout: { pageAgentPanelMode: mode },
        }),
      )
        .then(() => {
          if (uiModeSaveSeq.current !== sequence) return;
          userUiMode.current = undefined;
          panelModeChanged.current = false;
          void refreshReadiness();
        })
        .catch(() => {
          if (uiModeSaveSeq.current !== sequence) return;
          userUiMode.current = undefined;
          panelModeChanged.current = false;
          setPanelMaximized(previous);
          pushPageToast("error", "面板形态保存失败，请重试");
          void refreshReadiness();
        });
    },
    [publicSettingsSource, pushPageToast, refreshReadiness],
  );
  const changeUiMode = useCallback(
    (next: "full" | "mini", maximized = false) => {
      const scroller = rootRef.current?.querySelector<HTMLElement>(".wa-message-scroll");
      if (uiModeRef.current === "full" && scroller) {
        panelScroll.current = scroller.scrollTop;
        if (!panelMaximizedRef.current) windowPanelScroll.current = scroller.scrollTop;
      }
      if (next === "full" && !maximized && windowPanelScroll.current !== undefined) {
        panelScroll.current = windowPanelScroll.current;
      }
      if (next === "mini") setPanelRetained(panelOpenRef.current);
      const previousMaximized = panelMaximizedRef.current;
      setPanelMaximized(maximized);
      panelModeChanged.current = true;
      setExpandedForApproval(false);
      const previous = uiModeRef.current;
      setSurfaceTransition(
        previous !== next && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
          ? next
          : undefined,
      );
      const previousOpen = panelOpenRef.current;
      const pending = ++uiModeSaveSeq.current;
      userUiMode.current = next;
      readinessRequest.current += 1;
      setUiMode(next);
      if (next === "mini") {
        // 互斥：切到 mini 必须收起已打开的完整面板。
        setOpen(false);
        setMiniHudOpen(true);
      } else {
        setMiniHudOpen(false);
        // mini 自动展开时完整面板可能从未打开过，切回必须显式打开，否则两个表面都不可见。
        setClosing(false);
        setOpen(true);
      }
      void Promise.resolve(
        // 显式切入 mini 属于打开：显示态归一为 true，避免保存后的刷新重新隐藏 HUD。
        publicSettingsSource?.patch({
          agent: next === "mini" ? { uiMode: next, miniHudOpen: true } : { uiMode: next },
          pageLayout: {
            pageAgentPanelMode: next === "mini" ? "mini" : maximized ? "max" : "window",
          },
        }),
      )
        .then(() => {
          if (uiModeSaveSeq.current !== pending) return;
          userUiMode.current = undefined;
          panelModeChanged.current = false;
          void refreshReadiness();
        })
        .catch((error: unknown) => {
          if (uiModeSaveSeq.current !== pending) return;
          // 保存失败回滚界面并恢复跟随设置，避免显示与已持久化设置不一致。
          userUiMode.current = undefined;
          panelModeChanged.current = false;
          setPanelMaximized(previousMaximized);
          setUiMode(previous);
          setMiniHudOpen(previous === "mini");
          setOpen(previous === "full" && previousOpen);
          pushPageToast("error", visibleError(error, "无法保存界面模式"));
        });
    },
    [publicSettingsSource, pushPageToast, refreshReadiness],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: restore after either surface or geometry changes.
  useLayoutEffect(() => {
    if (uiMode !== "full" || !open || panelScroll.current === undefined) return;
    const top = panelScroll.current;
    panelScroll.current = undefined;
    const frame = window.requestAnimationFrame(() => {
      let active = true;
      const restore = () => {
        const scroller = rootRef.current?.querySelector<HTMLElement>(".wa-message-scroll");
        if (active && scroller) scroller.scrollTop = top;
      };
      restore();
      const panel = rootRef.current?.querySelector<HTMLElement>(".wa-page-panel");
      void Promise.all(
        panel?.getAnimations().map((animation) => animation.finished.catch(() => undefined)) ?? [],
      ).then(restore);
      finishRestore = () => {
        active = false;
      };
    });
    let finishRestore = () => {};
    return () => {
      window.cancelAnimationFrame(frame);
      finishRestore();
    };
  }, [uiMode, open, panelMaximized]);
  const toggleMaximized = useCallback(() => {
    setPanelInteraction(undefined);
    if (uiModeRef.current === "mini") {
      changeUiMode("full", true);
      return;
    }
    const maximized = !panelMaximizedRef.current;
    if (maximized) {
      selectionRef.current = undefined;
      setSelection(undefined);
    }
    const scroller = rootRef.current?.querySelector<HTMLElement>(".wa-message-scroll");
    if (maximized && scroller) windowPanelScroll.current = scroller.scrollTop;
    if (!maximized) panelScroll.current = windowPanelScroll.current;
    setPanelMaximized(maximized);
    persistPanelMode(maximized ? "max" : "window");
  }, [changeUiMode, persistPanelMode]);
  const expandForApproval = useCallback(() => {
    setExpandedForApproval(true);
    setMiniHudOpen(false);
    setClosing(false);
    setOpen(true);
  }, []);
  const setRunStopping = useCallback((runId: string, stopping: boolean) => {
    setStoppingRunIds((current) => {
      const next = new Set(current);
      if (stopping) next.add(runId);
      else next.delete(runId);
      return next;
    });
  }, []);
  const setConversationQueueCount = useCallback((conversationId: string, count: number) => {
    setQueueCounts((current) =>
      current[conversationId] === count ? current : { ...current, [conversationId]: count },
    );
  }, []);
  const stopRun = useCallback(
    (runId: AgentSessionSnapshot["run"]["id"]) => {
      if (!browserAgentSource) return;
      setRunStopping(runId, true);
      void browserAgentSource
        .stop(runId)
        .then(() => setAgentError(undefined))
        .catch((error: unknown) => {
          if (stopAlreadyFinished(error)) setAgentError(undefined);
          else setAgentError(visibleError(error, "无法停止运行"));
        })
        .finally(() => setRunStopping(runId, false));
    },
    [browserAgentSource, setRunStopping],
  );
  const beginRegionCapture = useCallback(async () => {
    if (captureActive.current || pageUiState.snapshot() || !browserCaptureSource) return;
    captureActive.current = true;
    let captureDialogOpened = false;
    const rootNode = rootRef.current?.getRootNode();
    const host =
      rootNode instanceof ShadowRoot && rootNode.host instanceof HTMLElement
        ? rootNode.host
        : undefined;
    const previousVisibility = host?.style.visibility;
    if (host) host.style.visibility = "hidden";
    try {
      const frame = await browserCaptureSource.capture(shortcuts.screenshotMode);
      if (!pageUiState.snapshot()) {
        captureDialogOpen.current = true;
        setCaptureFrame(frame);
        captureDialogOpened = true;
      }
    } catch (error) {
      pushPageToast("error", visibleError(error, "无法开始截图，请检查页面权限后重试"));
    } finally {
      if (host) host.style.visibility = previousVisibility ?? "";
      if (!captureDialogOpened) captureActive.current = false;
    }
  }, [browserCaptureSource, pushPageToast, shortcuts.screenshotMode, pageUiState]);
  const highlightRange = useCallback(
    (
      range: Range,
      existingMarker?: ReturnType<typeof beginSelectionOperationMarker>,
      segments?: readonly TextQuoteAnchor[],
    ) => {
      const operationMarker = existingMarker ?? beginSelectionOperationMarker(range, "highlight");
      void createAnnotationsForSelection(source, {
        pageUrl: location.href,
        range,
        ...(segments?.length ? { segments } : {}),
        color: shortcuts.highlightColor,
      })
        .then((created) => {
          setAnnotations((current) => [...current, ...created]);
          setSiteAnnotations((current) => [...current, ...created]);
        })
        .catch((error: unknown) =>
          pushPageToast("error", visibleError(error, "高亮失败，请重新选择文本后重试")),
        )
        .finally(() => operationMarker?.clear());
    },
    [pushPageToast, shortcuts.highlightColor, source],
  );
  const handleSelectedAnnotation = useCallback(
    async (range: Range, action: "highlight" | "note") => {
      const pageUrl = window.location.href;
      let frozenRange: Range;
      let selectionAnchor: TextQuoteAnchor;
      let frozenSegments: TextQuoteAnchor[];
      try {
        frozenRange = range.cloneRange();
        selectionAnchor = createTextQuote(frozenRange);
        try {
          frozenSegments = createTextQuoteSegments(frozenRange);
        } catch {
          frozenSegments = [selectionAnchor];
        }
      } catch (error: unknown) {
        pushPageToast("error", visibleError(error, "无法定位选中文本"));
        return;
      }
      const previousSelection = selectionRef.current;
      const bounds =
        typeof frozenRange.getBoundingClientRect === "function"
          ? frozenRange.getBoundingClientRect()
          : { left: 0, top: 0, bottom: 0, width: 0 };
      const frozenSelection: SelectionState =
        previousSelection && sameSelectionAnchor(previousSelection.anchor, selectionAnchor)
          ? { ...previousSelection, range: frozenRange, segments: frozenSegments }
          : {
              range: frozenRange,
              anchor: selectionAnchor,
              segments: frozenSegments,
              text: selectionAnchor.exact,
              position: positionResearchPopover(bounds, window.innerWidth),
              toolbarPosition: positionResearchPopover(bounds, window.innerWidth, {
                alignment: "left",
                width: 320,
                preferAbove: true,
              }),
            };
      const clearSelectionIfCurrent = () => {
        const current = selectionRef.current;
        if (!current || !sameSelectionAnchor(current.anchor, selectionAnchor)) return;
        selectionRef.current = undefined;
        recentSelection.current = undefined;
        document.getSelection()?.removeAllRanges();
        setSelection((active) =>
          active && sameSelectionAnchor(active.anchor, selectionAnchor) ? undefined : active,
        );
      };
      const operationMarker = beginSelectionOperationMarker(frozenRange, action);
      let markerHandedOff = false;
      try {
        const pageRecords = await source.listPageAnnotations(pageUrl);
        if (pageUrl !== window.location.href) return;
        const matches = findExactPageAnnotationMatches(pageRecords, frozenRange, document.body);
        const matchedAnnotations = matches.flatMap((record) => {
          const annotation = pageAnnotationForManager(record);
          return annotation ? [annotation] : [];
        });
        if (matches.length === 0) {
          if (action === "highlight") {
            clearSelectionIfCurrent();
            markerHandedOff = true;
            highlightRange(frozenRange, operationMarker, frozenSegments);
          } else {
            clearSelectionIfCurrent();
            dismissOtherReadingCards("annotation");
            annotationOperationMarker.current?.clear();
            annotationOperationMarker.current = operationMarker;
            markerHandedOff = true;
            setEditingAnnotationSelection(frozenSelection);
            setEditingAnnotation(true);
          }
          return;
        }
        if (matchedAnnotations.length !== matches.length) {
          throw new Error("已有标注已变化，请重新选择文本后重试");
        }
        clearSelectionIfCurrent();
        if (action === "note" && matches.length === 1) {
          const record = matches[0];
          if (record?.target.kind !== "text") {
            throw new Error("已有标注不支持在当前页面编辑");
          }
          const sections = record.content?.sections ?? [];
          const note =
            sections.find((section) => /^(注释|note)$/i.test(section.title ?? ""))?.markdown ??
            (record.purpose === "note" || record.presentation.style === "note"
              ? sections.map((section) => section.markdown).join("\n\n")
              : "");
          dismissOtherReadingCards("annotation");
          setEditingPageAnnotation({
            record,
            text: record.target.anchor.exact,
            note,
            position: positionResearchPopover(bounds, window.innerWidth),
          });
          operationMarker?.clear();
          return;
        }
        if (action === "highlight" && matchedAnnotations.length === 1) {
          const current = matchedAnnotations[0];
          const currentRecord = matches.find((record) => record.id === current?.id);
          if (!current || !currentRecord) return;
          const selectedColor = shortcuts.highlightColor;
          if (currentRecord.presentation.color === selectedColor) {
            return;
          }
          operationMarker?.clear();
          const updatedPageAnnotation = await source.updatePageAnnotation(currentRecord, {
            presentation: {
              ...currentRecord.presentation,
              color: selectedColor,
            },
          });
          if (pageUrl !== window.location.href) return;
          const updated = pageAnnotationForManager(updatedPageAnnotation);
          if (!updated) throw new Error("标注目标类型不支持此操作");
          setAnnotations((records) => [
            ...records.filter((record) => record.id !== updated.id),
            updated,
          ]);
          setSiteAnnotations((records) => [
            ...records.filter((record) => record.id !== updated.id),
            updated,
          ]);
        } else {
          operationMarker?.clear();
          setManagingAnnotationCandidates(matchedAnnotations);
          setManagingAnnotationId(matchedAnnotations[0]?.id);
        }
      } catch (error: unknown) {
        operationMarker?.clear();
        if (annotationOperationMarker.current === operationMarker) {
          annotationOperationMarker.current = undefined;
        }
        setManagingAnnotationId(undefined);
        setManagingAnnotationCandidates([]);
        pushPageToast("error", visibleError(error, "标注操作失败，请刷新后重试"));
      } finally {
        if (!markerHandedOff) operationMarker?.clear();
      }
    },
    [dismissOtherReadingCards, highlightRange, pushPageToast, shortcuts.highlightColor, source],
  );
  const observeLiveRun = useCallback(
    (run: AgentSessionSnapshot["run"], eventType?: RunEventType) => {
      const previous = knownRuns.current.get(run.id);
      knownRuns.current.set(run.id, run);
      if (!previous) return;
      if (notificationTab.current !== undefined && run.target?.tabId !== notificationTab.current)
        return;
      const toast = pageToastForTransition(previous, run, eventType);
      if (!toast) return;
      // A side panel already showing this conversation renders the outcome inline.
      if (peerShowsConversationRef.current?.(run.conversationId)) return;
      // Page Chat and the expanded HUD show their own outcome. A side panel pinned to a
      // different conversation can still receive the notification.
      const pageShowsOutcome =
        (panelOpenRef.current && run.id === selectedRunId.current) ||
        miniShowsOutcomeRef.current(toast, run);
      deliverPageToast(toast, !pageShowsOutcome);
    },
    [deliverPageToast],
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
        if (!active) return;
        setQueuedInstructions(items);
        setConversationQueueCount(session.conversation.id, items.length);
      })
      .catch(() => {
        if (active) setQueuedInstructions([]);
      });
    return () => {
      active = false;
    };
  }, [browserAgentSource, session, setConversationQueueCount]);
  useEffect(() => {
    if (!session || !browserAgentSource?.getPendingApproval) {
      setPendingApproval(undefined);
      return;
    }
    let active = true;
    void browserAgentSource
      .getPendingApproval(session.run.id)
      .then((call) => {
        if (active) setPendingApproval(call);
      })
      .catch(() => {
        if (active) setPendingApproval(undefined);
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
  useEffect(() => {
    const inlineRunId = inlineAgent?.session?.run.id;
    if (!inlineRunId || !browserAgentSource?.getPendingApproval) {
      setInlinePendingApproval(undefined);
      setInlineApprovalError(undefined);
      return;
    }
    let active = true;
    void browserAgentSource
      .getPendingApproval(inlineRunId)
      .then((call) => {
        if (active) setInlinePendingApproval(call);
      })
      .catch(() => {
        if (active) setInlinePendingApproval(undefined);
      });
    return () => {
      active = false;
    };
  }, [browserAgentSource, inlineAgent?.session?.run.id]);
  const savePageLayout = useCallback(() => {
    void browserExtensionSource
      ?.savePageLayout?.(pageLayout.current)
      .catch(() => pushPageToast("error", "页面布局保存失败，刷新后可能无法恢复，请重试"));
  }, [browserExtensionSource, pushPageToast]);
  useEffect(() => {
    const visualViewport = window.visualViewport;
    if (!visualViewport) {
      setMobilePanelViewport(undefined);
      return;
    }
    const updateMobilePanelViewport = () => {
      setMobilePanelViewport(
        window.innerWidth <= 480
          ? mobileKeyboardPanelViewport(window.innerHeight, visualViewport)
          : undefined,
      );
    };
    visualViewport.addEventListener("resize", updateMobilePanelViewport, { passive: true });
    visualViewport.addEventListener("scroll", updateMobilePanelViewport, { passive: true });
    window.addEventListener("resize", updateMobilePanelViewport);
    updateMobilePanelViewport();
    return () => {
      visualViewport.removeEventListener("resize", updateMobilePanelViewport);
      visualViewport.removeEventListener("scroll", updateMobilePanelViewport);
      window.removeEventListener("resize", updateMobilePanelViewport);
    };
  }, []);
  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth <= 480 && inlineAgent) {
        setOpen(false);
        return;
      }
      if (window.innerWidth <= 480) return;
      setPanel((current) => {
        const viewport = viewportSize();
        let next = clampPanel(current, viewport);
        const wasAtRight = pageViewportWidth - (current.x + current.width) <= 48;
        if (panelDocked && wasAtRight) {
          next = {
            ...next,
            x: Math.max(8, viewport.width - next.width - 8),
          };
        }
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
        current ? clampResearchCard(current, INLINE_CARD_DEFAULTS) : current,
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
      setSelection((current) => {
        if (!current || typeof current.range.getBoundingClientRect !== "function") return current;
        const measured = current.range.getBoundingClientRect();
        const bounds =
          measured.width > 0 || measured.bottom > measured.top
            ? measured
            : {
                left: current.position.x,
                top: current.position.y,
                bottom: current.position.y,
                width: 0,
              };
        return {
          ...current,
          position: positionResearchPopover(bounds, window.innerWidth),
          toolbarPosition: positionResearchPopover(bounds, window.innerWidth, {
            alignment: "left",
            width: 320,
            preferAbove: true,
          }),
        };
      });
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [inlineAgent, pageViewportWidth, panelDocked]);
  useEffect(() => {
    let frame: number | undefined;
    const relayoutSelection = () => {
      if (pageUiState.snapshot()) return;
      const current = selectionRef.current;
      if (!current) return;
      const dismissSelection = () => {
        if (selectionRef.current?.range === current.range) selectionRef.current = undefined;
        setSelection((active) => (active?.range === current.range ? undefined : active));
      };
      try {
        if (!current.range.startContainer.isConnected) {
          dismissSelection();
          return;
        }
        const bounds = current.range.getBoundingClientRect();
        const hasBounds = bounds.width > 0 || bounds.bottom > bounds.top;
        const isVisible =
          hasBounds &&
          bounds.right > 0 &&
          bounds.left < window.innerWidth &&
          bounds.bottom > 0 &&
          bounds.top < window.innerHeight;
        if (!isVisible) {
          dismissSelection();
          return;
        }
        if (selectionRef.current?.range !== current.range) return;
        const next: SelectionState = {
          ...current,
          position: positionResearchPopover(bounds, window.innerWidth),
          toolbarPosition: positionResearchPopover(bounds, window.innerWidth, {
            alignment: "left",
            width: 320,
            preferAbove: true,
          }),
        };
        selectionRef.current = next;
        setSelection((active) => (active?.range === current.range ? next : active));
      } catch {
        dismissSelection();
      }
    };
    const scheduleRelayout = () => {
      if (frame !== undefined) return;
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        relayoutSelection();
      });
    };
    document.addEventListener("scroll", scheduleRelayout, true);
    window.visualViewport?.addEventListener("scroll", scheduleRelayout, { passive: true });
    return () => {
      document.removeEventListener("scroll", scheduleRelayout, true);
      window.visualViewport?.removeEventListener("scroll", scheduleRelayout);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [pageUiState.snapshot]);
  useEffect(() => {
    if (inlineAgent && window.innerWidth <= 480) setOpen(false);
  }, [inlineAgent]);
  // Mobile bottom sheet: the handle drives height live, then snaps to peek/expanded or dismisses.
  useEffect(() => {
    if (!sheetDragging) return;
    const move = (event: PointerEvent) => {
      const active = sheetDrag.current;
      if (!active || event.pointerId !== active.id) return;
      const deltaY = event.clientY - active.startY;
      if (!active.moved && Math.abs(deltaY) < 4) return;
      active.moved = true;
      setSheetHeight(
        clampSheetDragHeight(
          active.startHeight,
          deltaY,
          window.visualViewport?.height ?? window.innerHeight,
        ),
      );
    };
    const end = (event: PointerEvent) => {
      const active = sheetDrag.current;
      if (!active || event.pointerId !== active.id) return;
      const deltaY = event.clientY - active.startY;
      sheetDrag.current = undefined;
      setSheetDragging(false);
      if (!active.moved) return;
      const resolved = resolveSheetDrag(
        active.startHeight,
        deltaY,
        window.visualViewport?.height ?? window.innerHeight,
      );
      if (resolved.dismiss) {
        setSheetHeight(undefined);
        closePanel();
        return;
      }
      setSheetHeight(resolved.height);
    };
    const cancel = () => {
      const active = sheetDrag.current;
      sheetDrag.current = undefined;
      setSheetDragging(false);
      if (active?.moved) setSheetHeight(active.startHeight);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [sheetDragging, closePanel]);
  useEffect(() => {
    if (!panelInteraction) return;
    const handleMove = (event: PointerEvent) => {
      if (event.pointerId !== panelInteraction.pointerId) return;
      const deltaX = event.clientX - panelInteraction.pointerX;
      const deltaY = event.clientY - panelInteraction.pointerY;
      const next =
        panelInteraction.kind === "move"
          ? movePanel(panelInteraction.panel, deltaX, deltaY, viewportSize())
          : resizePanel(
              panelInteraction.panel,
              deltaX,
              deltaY,
              viewportSize(),
              panelInteraction.direction,
            );
      pageLayout.current = { ...pageLayout.current, panel: next };
      setPanel(next);
    };
    const handleEnd = (event: PointerEvent) => {
      if (event.pointerId !== panelInteraction.pointerId) return;
      setPanelInteraction(undefined);
      savePageLayout();
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleEnd);
    window.addEventListener("pointercancel", handleEnd);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
    };
  }, [panelInteraction, savePageLayout]);
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setBfcacheRevision((revision) => revision + 1);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);
  useEffect(() => {
    void bfcacheRevision;
    void refreshReadiness();
  }, [bfcacheRevision, refreshReadiness]);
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
    if (!browserAgentSource) {
      setRecoveryRunIds(new Set());
      return;
    }
    let active = true;
    void Promise.all(
      conversations.map(
        async ({ run }) => [run.id, await browserAgentSource.recoveryPending(run.id)] as const,
      ),
    )
      .then((results) => {
        if (!active) return;
        setRecoveryRunIds(
          new Set(results.filter(([, pending]) => pending).map(([runId]) => runId)),
        );
      })
      .catch(() => {
        if (active) setRecoveryRunIds(new Set());
      });
    return () => {
      active = false;
    };
  }, [browserAgentSource, conversations]);
  useEffect(() => {
    if (!browserRuntimeTaskSource) {
      setRuntimeTasks([]);
      return;
    }
    let active = true;
    void browserRuntimeTaskSource
      .list()
      .then((listed) => {
        if (active) setRuntimeTasks(listed);
      })
      .catch(() => {
        if (active) setRuntimeTasks([]);
      });
    const timer = window.setInterval(() => {
      if (!document.hidden)
        void browserRuntimeTaskSource
          .list()
          .then((listed) => {
            if (active) setRuntimeTasks(listed);
          })
          .catch(() => undefined);
    }, 15000);
    return () => {
      window.clearInterval(timer);
      active = false;
    };
  }, [browserRuntimeTaskSource]);
  useEffect(() => {
    void bfcacheRevision;
    if (!browserAgentSource) return;
    let active = true;
    let hydrated = false;
    const pendingRuns: Array<{
      run: AgentSessionSnapshot["run"];
      eventType?: RunEventType;
    }> = [];
    const fetchRunSnapshot = (runId: AgentSessionSnapshot["run"]["id"]) => {
      void browserAgentSource
        .get(runId)
        .then((updated) => {
          if (!active || !updated) return;
          upsertSnapshot(updated);
          // Follow the same conversation even when another surface (side panel)
          // started a new run in it, so both views stay live.
          const selected = selectedSession.current;
          if (
            selectedRunId.current === runId ||
            selected?.conversation.id === updated.conversation.id
          )
            selectSnapshot(updated);
          setInlineAgent((current) =>
            current?.conversationId === updated.conversation.id
              ? inlineStateFromSnapshot(current, updated)
              : current,
          );
          void browserAgentSource
            .listQueue(updated.run.id)
            .then((items) => {
              setConversationQueueCount(updated.conversation.id, items.length);
              setInlineAgent((current) =>
                current?.conversationId === updated.conversation.id
                  ? { ...current, queuedInstructions: items }
                  : current,
              );
            })
            .catch(() => undefined);
        })
        .catch(() => undefined);
    };
    // Streaming emits one run event per checkpoint; without coalescing each one triggers a
    // full snapshot refetch plus a full conversation re-render and saturates this renderer.
    const runUpdateCoalescer = createRunUpdateCoalescer(120, (updates) => {
      for (const { run } of updates) fetchRunSnapshot(run.id);
    });
    const processRun = (run: AgentSessionSnapshot["run"], eventType?: RunEventType) => {
      if (!hydrated) {
        pendingRuns.push({ run, ...(eventType === undefined ? {} : { eventType }) });
        return;
      }
      observeLiveRun(run, eventType);
      runUpdateCoalescer.push(run, eventType);
    };
    void Promise.all([
      (async () => {
        const tabId = await browserAgentSource.getTabId?.();
        if (active) notificationTab.current = tabId;
        const runId = tabId === undefined ? undefined : await getActiveRun(tabId);
        return runId
          ? browserAgentSource.get(runId as AgentSessionSnapshot["run"]["id"])
          : browserAgentSource.current();
      })(),
      browserAgentSource.list(),
    ])
      .then(async ([current, listed]) => {
        const loadedQueueCounts = await Promise.all(
          listed.map(async ({ run, conversation }) => {
            const count = await browserAgentSource
              .listQueue(run.id)
              .then((items) => items.length)
              .catch(() => 0);
            return [conversation.id, count] as const;
          }),
        );
        if (!active) return;
        setQueueCounts(Object.fromEntries(loadedQueueCounts));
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
      runUpdateCoalescer.dispose();
      unsubscribe();
    };
  }, [
    bfcacheRevision,
    browserAgentSource,
    observeLiveRun,
    selectSnapshot,
    setConversationQueueCount,
    upsertSnapshot,
  ]);
  useEffect(() => {
    if (!browserAgentSource?.getTabId) return;
    let active = true;
    let version = 0;
    let unsubscribe: (() => void) | undefined;
    void browserAgentSource
      .getTabId()
      .then((tabId) => {
        if (!active || tabId === undefined) return;
        unsubscribe = subscribeActiveRun(tabId, (runId) => {
          const request = ++version;
          if (!runId) {
            selectSnapshot(undefined);
            return;
          }
          void browserAgentSource
            .get(runId as AgentSessionSnapshot["run"]["id"])
            .then((snapshot) => {
              if (active && request === version && snapshot) selectSnapshot(snapshot);
            })
            .catch(() => {
              if (active) setAgentError("无法打开当前会话");
            });
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [browserAgentSource, selectSnapshot]);
  useEffect(() => {
    tabStatus.update(
      inlineAgent?.session &&
        !conversations.some(({ run }) => run.id === inlineAgent.session?.run.id)
        ? [...conversations, inlineAgent.session]
        : conversations,
    );
  }, [conversations, inlineAgent?.session, tabStatus]);
  useEffect(() => () => tabStatus.dispose(), [tabStatus]);
  useEffect(() => {
    let previous = location.href;
    const refresh = () => {
      if (location.href === previous) return;
      const pageChanged = normalizePageKey(location.href) !== normalizePageKey(previous);
      previous = location.href;
      setPageUrl(previous);
      // A start failure belongs to the page that produced it. SPA navigations reuse
      // this content script, so the banner must not follow the user onto the next URL.
      if (pageChanged) setAgentError(undefined);
      selectionRef.current = undefined;
      setSelection(undefined);
      setEditingAnnotation(false);
      setEditingAnnotationSelection(undefined);
      setEditingPageAnnotation(undefined);
      setManagingAnnotationId(undefined);
      setManagingAnnotationCandidates([]);
      annotationOperationMarker.current?.clear();
      annotationOperationMarker.current = undefined;
      closeInlineAgent();
      if (pageChanged) closeTranslationCard();
    };
    window.addEventListener("popstate", refresh);
    window.addEventListener("hashchange", refresh);
    window.addEventListener("pageshow", refresh);
    // pushState/replaceState emit no event of their own, so SPA navigation was
    // previously only detected by polling. Wrapping history here makes it
    // event-driven; the timer stays as a coarse fallback for changes made
    // before this effect ran.
    const history = window.history;
    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;
    history.pushState = function pushState(...args) {
      const result = originalPushState.apply(this, args);
      refresh();
      return result;
    };
    history.replaceState = function replaceState(...args) {
      const result = originalReplaceState.apply(this, args);
      refresh();
      return result;
    };
    const interval = window.setInterval(refresh, 2_000);
    return () => {
      window.removeEventListener("popstate", refresh);
      window.removeEventListener("hashchange", refresh);
      window.removeEventListener("pageshow", refresh);
      history.pushState = originalPushState;
      history.replaceState = originalReplaceState;
      window.clearInterval(interval);
    };
  }, [closeInlineAgent, closeTranslationCard]);
  useEffect(() => {
    void bfcacheRevision;
    let active = true;
    void Promise.all([
      source.listAnnotations(pageUrl),
      source.listResearchAnchors(pageUrl),
      source.listLibrary(pageUrl),
    ])
      .then(([loadedAnnotations, loadedResearchAnchors, library]) => {
        if (!active) return;
        setAnnotations(loadedAnnotations);
        setResearchAnchors(loadedResearchAnchors);
        setSiteAnnotations(library.annotations);
        setSiteResearchAnchors(library.researchAnchors);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [bfcacheRevision, pageUrl, source]);
  useEffect(() => {
    const handleReadingAidChange = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "object" || !event.detail) {
        return;
      }
      const detail = event.detail as { action?: unknown; record?: unknown; ids?: unknown };
      if (detail.action === "upsert" && detail.record !== undefined) {
        const record = ResearchAnchorRecordSchema.safeParse(detail.record);
        if (!record.success || record.data.pageKey !== normalizePageKey(pageUrl)) return;
        setResearchAnchors((current) => [
          ...current.filter(({ id }) => id !== record.data.id),
          record.data,
        ]);
        setSiteResearchAnchors((current) => [
          ...current.filter(({ id }) => id !== record.data.id),
          record.data,
        ]);
        return;
      }
      if (detail.action === "remove" && Array.isArray(detail.ids)) {
        const ids = new Set(detail.ids.filter((id): id is string => typeof id === "string"));
        setResearchAnchors((current) => current.filter(({ id }) => !ids.has(id)));
        setSiteResearchAnchors((current) => current.filter(({ id }) => !ids.has(id)));
      }
    };
    window.addEventListener("web-assist:reading-aid-changed", handleReadingAidChange);
    return () =>
      window.removeEventListener("web-assist:reading-aid-changed", handleReadingAidChange);
  }, [pageUrl]);
  useEffect(() => {
    // Chrome renders canonical page annotations through the content runtime.
    if (source === chromeResearchSource) return;
    renderer.render(annotations, document.body);
    return () => renderer.clear();
  }, [annotations, renderer, source]);
  useEffect(() => {
    researchAnchorRenderer.render(researchAnchors, document.body);
    return () => researchAnchorRenderer.clear();
  }, [researchAnchorRenderer, researchAnchors]);

  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);

  const completeWithTranslationPreview = useCallback(
    (
      input: import("../features/research/completion").ResearchCompletionInput,
      current: TranslationCardState,
      taskId: number,
      signal?: AbortSignal,
    ) => {
      if (input.kind === "ask" || !source.completeStreaming) return source.complete(input);
      let frame = 0;
      let latest = "";
      return source
        .completeStreaming(
          input,
          (text) => {
            if (/^\s*(?:[{[]|```)/u.test(text)) return;
            latest = text;
            if (frame) return;
            frame = requestAnimationFrame(() => {
              frame = 0;
              if (!isTranslationTaskVisible(taskId)) return;
              setTranslationCard((active) => {
                if (
                  !isTranslationTaskVisible(taskId) ||
                  active?.mode !== "loading" ||
                  !matchesTranslationTarget(active, current)
                )
                  return active;
                const next = { ...active, response: latest };
                delete next.readingAid;
                return next;
              });
            });
          },
          signal,
        )
        .finally(() => {
          if (frame) cancelAnimationFrame(frame);
        });
    },
    [source, isTranslationTaskVisible],
  );

  const completeTranslation = useCallback(
    (
      input:
        | { kind: "translate"; text: string; targetLanguage: string; pageUrl: string }
        | { kind: "explain"; text: string; pageUrl: string },
      current: TranslationCardState,
    ) => {
      const recordKind: "translation" | "explanation" =
        input.kind === "explain" ? "explanation" : "translation";
      const anchor = current.anchor;
      const taskKey = anchor ? readingAidTaskKey(input.pageUrl, anchor) : undefined;
      const pendingTask = taskKey ? readingAidTasks.current.get(taskKey) : undefined;
      bindTranslationTask(pendingTask);
      if (pendingTask !== undefined) {
        setTranslationCard({
          ...current,
          pageKey: normalizePageKey(input.pageUrl),
          mode: "loading",
          taskId: pendingTask,
          cancelable:
            !!source.completeStreaming && translationTaskControllers.current.has(pendingTask),
        });
        return;
      }
      const existing = anchor
        ? [...researchAnchors, ...siteResearchAnchors].find(
            (
              record,
            ): record is Extract<ResearchAnchorRecord, { kind: "translation" | "explanation" }> =>
              (record.kind === "translation" || record.kind === "explanation") &&
              record.pageKey === normalizePageKey(input.pageUrl) &&
              sameSelectionAnchor(record.anchor, anchor),
          )
        : undefined;
      if (existing) {
        setTranslationCard({ ...current, ...savedReadingAidState(existing) });
        return;
      }
      const taskId = ++translationTaskId.current;
      const controller = new AbortController();
      translationTaskControllers.current.set(taskId, controller);
      bindTranslationTask(taskId);
      if (taskKey) readingAidTasks.current.set(taskKey, taskId);
      const isLatest = () => !taskKey || readingAidTasks.current.get(taskKey) === taskId;
      const isVisible = () => isTranslationTaskVisible(taskId);
      const selectionMarker = beginSelectionOperationMarker(
        current.range,
        input.kind === "explain" ? "explanation" : "translation",
      );
      const context = current.range ? readingAidContextFromRange(current.range) : undefined;
      const completionInput = context ? { ...input, context } : input;
      setTranslationCard({
        ...current,
        pageKey: normalizePageKey(input.pageUrl),
        kind: recordKind,
        mode: "loading",
        taskId,
      });
      void (async () => {
        let persisted: ResearchAnchorRecord | undefined;
        const markCancelled = async () => {
          const message = "已取消，可重新打开页面标记重试。";
          if (persisted) {
            try {
              persisted = await source.updateResearchTranslation(
                persisted.id,
                {
                  content: `${recordKind === "explanation" ? "解释" : "翻译"}${message}`,
                  model: "pending",
                  readingAid: null,
                },
                persisted.pageKey,
              );
              publishReadingAidRecord(persisted);
            } catch {
              // Keep the pending marker when the cancellation status cannot be stored.
            }
          }
          if (!isLatest() || !isVisible()) return;
          setTranslationCard((active) => {
            if (!matchesTranslationTarget(active, current, persisted?.id)) return active;
            const next = {
              ...active,
              mode: "error" as const,
              error: message,
              cancelable: false,
            };
            delete next.taskId;
            return next;
          });
        };
        if (current.anchor) {
          try {
            persisted = await source.createResearchAnchor(
              input.kind === "explain"
                ? {
                    kind: "explanation",
                    pageUrl: input.pageUrl,
                    anchor: current.anchor,
                    content: "正在理解…关闭卡片后仍会继续。",
                    model: "pending",
                  }
                : {
                    kind: "translation",
                    pageUrl: input.pageUrl,
                    anchor: current.anchor,
                    content: "正在翻译…关闭卡片后仍会继续。",
                    model: "pending",
                    targetLanguage: input.targetLanguage,
                  },
            );
            const pendingRecord = persisted;
            publishReadingAidRecord(pendingRecord);
            if (isVisible()) {
              const refreshedRange = current.anchor
                ? resolveTextQuote(current.anchor, document.body)
                : undefined;
              setTranslationCard((active) =>
                isVisible() && matchesTranslationTarget(active, current, pendingRecord.id)
                  ? {
                      ...active,
                      researchAnchorId: pendingRecord.id,
                      ...(refreshedRange ? { range: refreshedRange } : {}),
                    }
                  : active,
              );
            }
          } catch {
            // Continue with an in-memory preview if storage is temporarily unavailable.
          }
        }
        if (controller.signal.aborted) {
          await markCancelled();
          return;
        }
        try {
          const requested = persisted ? { ...current, researchAnchorId: persisted.id } : current;
          const result = await completeWithTranslationPreview(
            completionInput,
            requested,
            taskId,
            controller.signal,
          );
          if (controller.signal.aborted) {
            await markCancelled();
            return;
          }
          if (!isLatest()) return;
          if (current.cancelable && isVisible()) {
            setTranslationCard((active) =>
              matchesTranslationTarget(active, current) ? { ...active, cancelable: false } : active,
            );
          }
          const { text, model } = result;
          const parsedReadingAid = ReadingAidResultSchema.safeParse({
            kind: result.kind ?? recordKind,
            ...(result.translation === undefined ? {} : { translation: result.translation }),
            ...(result.explanation === undefined ? {} : { explanation: result.explanation }),
            ...(result.sources === undefined ? {} : { sources: result.sources }),
          });
          const readingAid = parsedReadingAid.success ? parsedReadingAid.data : undefined;
          const completedKind = readingAid?.kind ?? recordKind;
          let persistenceFailed = false;
          let persistenceError: unknown;
          try {
            if (persisted) {
              persisted = await source.updateResearchTranslation(
                persisted.id,
                {
                  content: text,
                  model,
                  readingAid: readingAid ?? null,
                },
                persisted.pageKey,
              );
            } else if (current.anchor) {
              const fields = {
                pageUrl: input.pageUrl,
                anchor: current.anchor,
                content: text,
                model,
                ...(readingAid?.translation === undefined
                  ? {}
                  : { translation: readingAid.translation }),
                ...(readingAid?.explanation === undefined
                  ? {}
                  : { explanation: readingAid.explanation }),
                ...(readingAid === undefined ? {} : { sources: readingAid.sources }),
              };
              persisted = await source.createResearchAnchor(
                completedKind === "explanation"
                  ? { kind: "explanation", ...fields }
                  : {
                      kind: "translation",
                      ...fields,
                      targetLanguage: input.kind === "translate" ? input.targetLanguage : "zh-CN",
                    },
              );
            }
          } catch (error: unknown) {
            persistenceFailed = true;
            persistenceError = error;
          }
          if (!isLatest()) return;
          const completedRecord = persisted;
          if (completedRecord) publishReadingAidRecord(completedRecord);
          if (isVisible()) {
            const refreshedRange = current.anchor
              ? resolveTextQuote(current.anchor, document.body)
              : undefined;
            setTranslationCard((active) => {
              if (!isVisible() || !matchesTranslationTarget(active, current, persisted?.id))
                return active;
              const next = {
                ...active,
                kind: completedKind,
                mode: "answer" as const,
                response: text,
                ...(refreshedRange ? { range: refreshedRange } : {}),
                ...(readingAid === undefined ? {} : { readingAid }),
                ...(persisted === undefined ? {} : { researchAnchorId: persisted.id }),
              };
              delete next.taskId;
              delete next.cancelable;
              if (persistenceFailed)
                next.error = visibleError(persistenceError, "翻译已生成，但保存失败；请重试");
              else delete next.error;
              return next;
            });
          }
        } catch (error: unknown) {
          if (!isLatest()) return;
          if (controller.signal.aborted) {
            await markCancelled();
            return;
          }
          const message = visibleError(
            error,
            input.kind === "explain"
              ? "无法解释选中文本，请检查模型连接后重试"
              : "无法处理选中文本，请检查模型连接后重试",
          );
          if (persisted) {
            try {
              persisted = await source.updateResearchTranslation(
                persisted.id,
                {
                  content: `${input.kind === "explain" ? "解释" : "翻译"}失败：${message}`,
                  model: "pending",
                  readingAid: null,
                },
                persisted.pageKey,
              );
              const failedRecord = persisted;
              if (isLatest()) publishReadingAidRecord(failedRecord);
            } catch {
              // Preserve the pending marker when the failure result cannot be stored.
            }
          }
          if (isVisible()) {
            setTranslationCard((active) => {
              if (!isVisible() || !matchesTranslationTarget(active, current, persisted?.id))
                return active;
              const next = {
                ...active,
                kind: recordKind,
                mode: "error" as const,
                ...(persisted === undefined ? {} : { researchAnchorId: persisted.id }),
                error: message,
                cancelable: false,
              };
              delete next.taskId;
              return next;
            });
          }
        }
      })().finally(() => {
        selectionMarker?.clear();
        translationTaskControllers.current.delete(taskId);
        if (taskKey && readingAidTasks.current.get(taskKey) === taskId)
          readingAidTasks.current.delete(taskKey);
      });
    },
    [
      researchAnchors,
      siteResearchAnchors,
      source,
      completeWithTranslationPreview,
      publishReadingAidRecord,
      bindTranslationTask,
      isTranslationTaskVisible,
    ],
  );

  const openExplanationForHoldSelection = useCallback(
    (holdSelection: HoldSelection) => {
      const anchor = createTextQuote(holdSelection.range);
      const bounds = holdSelection.range.getBoundingClientRect?.() ?? {
        left: window.innerWidth / 2,
        top: window.innerHeight / 2,
        bottom: window.innerHeight / 2,
        width: 0,
      };
      const current: TranslationCardState = {
        kind: "explanation",
        mode: "loading",
        cancelable: source.completeStreaming !== undefined,
        selectedText: anchor.exact,
        position: positionResearchPopover(bounds, window.innerWidth),
        anchor,
        range: holdSelection.range,
      };
      dismissOtherReadingCards("translation");
      setTranslationCard(current);
      completeTranslation({ kind: "explain", text: anchor.exact, pageUrl: location.href }, current);
      setSelection(undefined);
    },
    [completeTranslation, dismissOtherReadingCards, source.completeStreaming],
  );

  useEffect(() => {
    const readSelection = (): HoldSelection | undefined => {
      const current = document.getSelection();
      if (!current || current.isCollapsed || current.rangeCount === 0) {
        return selectionRef.current
          ? {
              text: selectionRef.current.text,
              range: selectionRef.current.range,
            }
          : undefined;
      }
      const range = trimSelectionRange(current.getRangeAt(0).cloneRange());
      try {
        const anchor = createTextQuote(range);
        return { text: anchor.exact, range };
      } catch {
        return undefined;
      }
    };
    const controller = new HoldToExplainController({
      enabled: () =>
        !pageUiState.snapshot() &&
        holdToExplainEnabled &&
        !shortcuts.hostSelectionBySite[location.hostname],
      hasBlockingModal: () =>
        Boolean(
          pageDismissTrigger ||
            editingAnnotation ||
            editingPageAnnotation ||
            translationCard ||
            inlineAgent,
        ),
      getSelection: readSelection,
      onTrigger: openExplanationForHoldSelection,
      onStateChange: (state) => setFabHoldReady(state === "armed" || state === "selecting"),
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
    editingAnnotation,
    editingPageAnnotation,
    holdToExplainEnabled,
    inlineAgent,
    openExplanationForHoldSelection,
    pageDismissTrigger,
    shortcuts.hostSelectionBySite,
    translationCard,
    pageUiState,
  ]);
  useEffect(() => {
    if (dismissed) return;
    const captureSelection = (event: Event) => {
      if (
        isWebAssistEvent(event) ||
        (event instanceof KeyboardEvent && (event.key === "Tab" || event.key === "Escape"))
      )
        return;
      const current = document.getSelection();
      if (!current || current.isCollapsed || current.rangeCount === 0) {
        const saved = recentSelection.current;
        if (
          event.type === "selectionchange" &&
          saved?.consumed &&
          Date.now() - saved.capturedAt < 1_500
        ) {
          return;
        }
        if (
          (event.type === "pointerup" || event.type === "selectionchange") &&
          saved &&
          !saved.consumed &&
          Date.now() - saved.capturedAt < 1_500
        ) {
          try {
            const attached = saved.value.range.commonAncestorContainer.isConnected;
            const textMatches = saved.value.range.toString() === saved.value.anchor.exact;
            if (event.type === "selectionchange" && attached && textMatches) {
              saved.consumed = true;
              selectionRef.current = saved.value;
              setSelection(saved.value);
              return;
            }
            if (event.type === "pointerup") {
              const bounds = saved.value.range.getBoundingClientRect?.();
              const pointer = event as MouseEvent;
              const near =
                attached &&
                textMatches &&
                bounds !== undefined &&
                (bounds.width > 0 || bounds.height > 0) &&
                Number.isFinite(pointer.clientX) &&
                Number.isFinite(pointer.clientY) &&
                pointer.clientX >= bounds.left - 60 &&
                pointer.clientX <= bounds.right + 60 &&
                pointer.clientY >= bounds.top - 60 &&
                pointer.clientY <= bounds.bottom + 60;
              if (near) {
                saved.consumed = true;
                selectionRef.current = saved.value;
                setSelection(saved.value);
                return;
              }
            }
          } catch {
            // A detached selection cannot be restored.
          }
        }
        recentSelection.current = undefined;
        selectionRef.current = undefined;
        setSelection(undefined);
        return;
      }
      const range = current.getRangeAt(0).cloneRange();
      try {
        const anchor = createTextQuote(range);
        const measuredBounds =
          typeof range.getBoundingClientRect === "function"
            ? range.getBoundingClientRect()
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
        const nextSelection = {
          range,
          anchor,
          text: anchor.exact,
          position: positionResearchPopover(bounds, window.innerWidth),
          toolbarPosition: positionResearchPopover(bounds, window.innerWidth, {
            alignment: "left",
            width: 320,
            preferAbove: true,
          }),
        };
        const pointerEvent = event.type === "pointerup" ? (event as MouseEvent) : undefined;
        recentSelection.current = {
          value: nextSelection,
          capturedAt: Date.now(),
          consumed: false,
          ...(pointerEvent === undefined
            ? {}
            : { pointer: { x: pointerEvent.clientX, y: pointerEvent.clientY } }),
        };
        if (event.type === "selectionchange") return;
        selectionRef.current = nextSelection;
        setSelection(nextSelection);
      } catch {
        selectionRef.current = undefined;
        setSelection(undefined);
      }
    };
    document.addEventListener("selectionchange", captureSelection);
    document.addEventListener("pointerup", captureSelection, true);
    document.addEventListener("keyup", captureSelection);
    return () => {
      document.removeEventListener("selectionchange", captureSelection);
      document.removeEventListener("pointerup", captureSelection, true);
      document.removeEventListener("keyup", captureSelection);
    };
  }, [dismissed]);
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
  const openOptions = useCallback(
    (focus?: "model" | "custom-tools", suppressFailureToast = false) => {
      if (pageUiState.snapshot()) return;
      const reportFailure = () => {
        if (!suppressFailureToast) pushPageToast("error", "无法打开设置，请重新加载扩展后重试");
      };
      const operation = focus
        ? browserExtensionSource?.openSettings({ focus })
        : browserExtensionSource?.openSettings();
      if (operation) void operation.catch(reportFailure);
      else reportFailure();
    },
    [browserExtensionSource, pushPageToast, pageUiState],
  );
  const openSettings = useCallback(() => openOptions(), [openOptions]);
  const openModelSettings = useCallback(() => openOptions("model"), [openOptions]);
  const openCustomTools = useCallback(() => {
    const operation = browserExtensionSource?.openCustomTools?.();
    if (operation === undefined) {
      openSettings();
      return;
    }
    void operation.catch(() => pushPageToast("error", "无法打开自定义工具设置"));
  }, [browserExtensionSource, openSettings, pushPageToast]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a readiness update signals provider configuration changes and invalidates the displayed context estimate.
  useEffect(() => {
    const runId = session?.run.id;
    if (!showUsageStats || !runId || !browserAgentSource) return;
    let obsolete = false;
    void browserAgentSource
      .get(runId)
      .then((next) => {
        if (!obsolete && next && selectedRunId.current === runId) {
          setSession((current) => {
            if (!current || current.run.id !== runId) return current;
            const { usageContext: previousContext, ...rest } = current;
            void previousContext;
            return next.usageContext ? { ...rest, usageContext: next.usageContext } : rest;
          });
        }
      })
      .catch(() => {});
    return () => {
      obsolete = true;
    };
  }, [browserAgentSource, showUsageStats, usageLimits, session?.run.id]);

  // A failed run is reported once: inline by its error notice when present (ChatShell
  // then hides this footer); otherwise this generic guidance is the only surface.
  const visibleAgentError =
    agentError ??
    (session?.run.status === "failed" ? "Agent 运行失败，请检查模型配置和网络后重试" : undefined);
  const sendDraft = useCallback(
    async (
      draft: ConversationDraft,
      relatedPages?: Array<{ title: string; url: string; text: string }>,
      forceNew = false,
    ): Promise<boolean> => {
      const content = draft.text;
      setAgentError(undefined);
      if (providerConfigured === false) {
        setAgentError(CONFIGURATION_ERROR);
        openOptions("model", true);
        return false;
      }
      const environment = {
        ...environmentForSelection(selection, siteAnnotations),
        ...(relatedPages?.length ? { relatedPages } : {}),
      };
      try {
        if (!browserAgentSource) {
          addLocalUserMessage(content, draft.artifactIds);
          await draftController.consume(draft.conversationId, draft.revision, {
            text: content,
            artifactIds: draft.artifactIds,
          });
          return true;
        }
        const draftRunId =
          !forceNew && session && resumableStatuses.has(session.run.status)
            ? session.run.id
            : undefined;
        const started = await browserAgentSource.start(
          content,
          draftRunId,
          draft.artifactIds,
          environment,
          draft.conversationId,
        );
        rememberSelection(started);
        upsertSnapshot(started);
        try {
          await draftController.consume(draft.conversationId, draft.revision, {
            text: content,
            artifactIds: draft.artifactIds,
          });
        } catch {
          await draftController.load(draft.conversationId).catch(() => undefined);
          pushPageToast("error", "Agent 已启动，但草稿已在其他页面更新，已保留最新内容");
        }
        const latest = await browserAgentSource.get(started.run.id);
        if (latest) {
          selectSnapshot(latest);
          upsertSnapshot(latest);
        }
        return true;
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "";
        if (/no active provider|配置.*模型/i.test(message)) {
          setProviderConfigured(false);
          setAgentError(CONFIGURATION_ERROR);
          openOptions("model", true);
        } else {
          setAgentError(visibleError(error, START_ERROR));
        }
        return false;
      }
    },
    [
      addLocalUserMessage,
      browserAgentSource,
      draftController,
      openOptions,
      providerConfigured,
      pushPageToast,
      selectSnapshot,
      rememberSelection,
      selection,
      session,
      siteAnnotations,
      upsertSnapshot,
    ],
  );
  const sendMessage = useCallback(
    (content: string, forceNew = false, targetConversationId?: ConversationId) => {
      const conversationId = targetConversationId ?? session?.conversation.id ?? newConversationId;
      void draftController
        .load(conversationId)
        .then((current) =>
          current.draft.text === content
            ? current.draft
            : draftController.setText(conversationId, content).then(({ draft }) => draft),
        )
        .then((draft) => sendDraft(draft, undefined, forceNew));
      return true;
    },
    [draftController, newConversationId, sendDraft, session?.conversation.id],
  );
  const sendPageUiQuestion = useCallback(
    (
      content: string,
      conversationId?: ConversationId,
      ownerRunId?: AgentSessionSnapshot["run"]["id"],
    ) => {
      if (conversationId === undefined || !browserAgentSource) {
        if (conversationId === undefined) {
          sendMessage(content);
        } else {
          addLocalUserMessage(content, []);
        }
        return;
      }

      setAgentError(undefined);
      void (async () => {
        let owner = ownerRunId ? await browserAgentSource.get(ownerRunId) : undefined;
        if (owner && owner.conversation.id !== conversationId) {
          throw new Error("页面问题的所属会话与运行记录不匹配");
        }
        owner ??= (await browserAgentSource.list()).find(
          (candidate) => candidate.conversation.id === conversationId,
        );
        if (!owner) throw new Error("页面问题所属会话已失效，请刷新页面后重试");

        if (activeRunStatuses.has(owner.run.status)) {
          try {
            await browserAgentSource.enqueue(owner.run.id, content);
          } catch (error) {
            const latest = await browserAgentSource.get(owner.run.id);
            if (!latest || !resumableStatuses.has(latest.run.status)) throw error;
            owner = latest;
          }
        }

        if (!activeRunStatuses.has(owner.run.status)) {
          if (!resumableStatuses.has(owner.run.status)) {
            throw new Error("所属会话正在结束，请稍后重试");
          }
          const started = await browserAgentSource.start(
            content,
            owner.run.id,
            [],
            undefined,
            conversationId,
          );
          rememberSelection(started);
          upsertSnapshot(started);
          const queued = await browserAgentSource.listQueue(started.run.id).catch(() => []);
          setQueuedInstructions(queued);
          setConversationQueueCount(started.conversation.id, queued.length);
          return;
        }

        const latest =
          (await browserAgentSource.list().catch(() => [])).find(
            (candidate) => candidate.conversation.id === conversationId,
          ) ??
          (await browserAgentSource.get(owner.run.id)) ??
          owner;
        const queued = await browserAgentSource.listQueue(latest.run.id).catch(() => []);
        rememberSelection(latest);
        upsertSnapshot(latest);
        setQueuedInstructions(queued);
        setConversationQueueCount(conversationId, queued.length);
      })().catch((error: unknown) => {
        setAgentError(visibleError(error, "无法向原会话提问"));
      });
    },
    [
      addLocalUserMessage,
      browserAgentSource,
      rememberSelection,
      sendMessage,
      setConversationQueueCount,
      upsertSnapshot,
    ],
  );
  const changeConversationPermission = async (
    runId: import("@web-assist/contracts").AgentRun["id"],
    mode: import("@web-assist/contracts").RunMode | undefined,
  ) => {
    if (!browserAgentSource?.setConversationPermission) throw new Error("会话权限服务未启动");
    const publish = (updated: AgentSessionSnapshot) => {
      upsertSnapshot(updated);
      if (selectedRunId.current === updated.run.id) selectSnapshot(updated);
      setInlineAgent((current) =>
        current?.session?.conversation.id === updated.conversation.id
          ? inlineStateFromSnapshot(current, updated)
          : current,
      );
    };
    try {
      publish(await browserAgentSource.setConversationPermission(runId, mode));
      setDefaultConversationMode(mode);
    } catch (error) {
      const committed = await browserAgentSource.get(runId).catch(() => undefined);
      if (committed) publish(committed);
      throw error;
    }
  };
  const permissionFor = (snapshot: AgentSessionSnapshot | undefined) =>
    snapshot && browserAgentSource?.setConversationPermission
      ? {
          mode: snapshot.conversation.executionMode,
          effectiveMode: snapshot.run.mode,
          disabled:
            snapshot.run.activity?.phase === "steering" ||
            snapshot.run.activity?.phase === "compacting",
          onChange: async (mode: import("@web-assist/contracts").RunMode | undefined) => {
            await changeConversationPermission(snapshot.run.id, mode);
          },
        }
      : undefined;

  const applyConversationCommand = useCallback(
    (runId: string, snapshot: AgentSessionSnapshot) => {
      upsertSnapshot(snapshot);
      if (selectedRunId.current === runId) selectSnapshot(snapshot);
      setInlineAgent((current) =>
        current?.session?.run.id === runId ? inlineStateFromSnapshot(current, snapshot) : current,
      );
    },
    [selectSnapshot, upsertSnapshot],
  );
  const handleModel = useCallback(
    async (
      command: { kind: "get" | "clear" | "set"; model?: string },
      targetRunId = session?.run.id,
    ) => {
      if (
        !targetRunId ||
        !browserAgentSource?.getConversationModel ||
        !browserAgentSource.setConversationModel
      ) {
        pushPageToast("error", "请先打开一个 Agent 会话");
        return false;
      }
      try {
        if (command.kind === "get") {
          const result = await browserAgentSource.getConversationModel(targetRunId);
          pushPageToast(
            "info",
            `当前会话模型：${result.model}（${result.source === "session" ? "会话覆盖" : "默认"}；默认：${result.defaultModel}）`,
          );
          return true;
        }
        const updated = await browserAgentSource.setConversationModel(
          targetRunId,
          command.kind === "clear" ? undefined : command.model,
        );
        applyConversationCommand(targetRunId, updated);
        pushPageToast(
          "success",
          command.kind === "clear"
            ? "后续任务已恢复默认模型；当前运行保持原模型"
            : "已设置后续任务模型；当前运行保持原模型",
        );
        return true;
      } catch (error: unknown) {
        pushPageToast("error", visibleError(error, "无法更新会话模型"));
        return false;
      }
    },
    [applyConversationCommand, browserAgentSource, pushPageToast, session?.run.id],
  );
  const handleAutoSteerPrompt = useCallback(
    async (
      command: { kind: "get" | "clear" | "set"; prompt?: string },
      targetRunId = session?.run.id,
    ) => {
      if (!targetRunId || !browserAgentSource) {
        pushPageToast("error", "请先打开一个 Agent 会话");
        return false;
      }
      try {
        if (command.kind === "get") {
          const result = await browserAgentSource.getAutoSteeringPrompt(targetRunId);
          pushPageToast(
            "info",
            result.source === "builtin"
              ? "当前未设置 Auto Steering 规则，使用内置规则"
              : `当前使用${result.source === "session" ? "本会话临时" : "全局默认"} Auto Steering 规则：${result.text}`,
          );
          return true;
        }
        const updated = await browserAgentSource.setAutoSteeringPrompt(
          targetRunId,
          command.kind === "clear" ? undefined : command.prompt,
        );
        applyConversationCommand(targetRunId, updated);
        pushPageToast(
          "success",
          command.kind === "clear"
            ? "已清除本会话 Auto Steering 规则"
            : "已设置本会话 Auto Steering 规则",
        );
        return true;
      } catch (error: unknown) {
        pushPageToast("error", visibleError(error, "无法更新 Auto Steering 规则"));
        return false;
      }
    },
    [applyConversationCommand, browserAgentSource, pushPageToast, session?.run.id],
  );
  const completeInline = useCallback(
    (
      input: {
        kind: "ask";
        text: string;
        draft: ConversationDraft;
        pageUrl: string;
      },
      current: InlineAgentState,
    ) => {
      const viewVersion = inlineViewVersion.current;
      if (inlineStarts.current.has(current.conversationId)) return false;
      const operationMarker = beginSelectionOperationMarker(current.range, "conversation");
      if (!browserAgentSource) {
        operationMarker?.clear();
        setInlineAgent({
          ...current,
          mode: "answer",
          response: "Inline Agent 暂时无法连接浏览器后台，请稍后重试",
        });
        return false;
      }
      if (providerConfigured === false) {
        operationMarker?.clear();
        setAgentError(CONFIGURATION_ERROR);
        openOptions("model", true);
        return false;
      }
      if (current.session && activeRunStatuses.has(current.session.run.status)) {
        const inlineRunId = current.session.run.id;
        setInlineAgent(withoutInlineQueueError({ ...current, mode: "loading" }));
        void browserAgentSource
          .enqueue(inlineRunId, input.draft.text, undefined, input.draft.artifactIds)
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
        operationMarker?.clear();
        return true;
      }
      const prompt = current.session?.messages.length
        ? input.draft.text
        : isDeepResearchRequest(input.draft.text)
          ? `/research ${stripDeepResearchCommand(input.draft.text)}\n\n把网页选中文本作为背景资料：\n${input.text}`
          : `围绕网页选中文本完成任务。你可以使用页面工具核对证据并执行必要操作。\n\n选中文本：${input.text}\n\n任务：${input.draft.text}`;
      const draftRunId =
        current.session && resumableStatuses.has(current.session.run.status)
          ? current.session.run.id
          : undefined;
      const selectionContext =
        current.range && current.anchor
          ? {
              range: current.range,
              anchor: current.anchor,
              text: current.selectedText,
              position: current.position,
              toolbarPosition: current.position,
            }
          : undefined;
      const environment = selectionContext ? environmentForSelection(selectionContext) : undefined;
      setInlineAgent(withoutInlineQueueError({ ...current, mode: "loading" }));
      inlineStarts.current.add(current.conversationId);
      void browserAgentSource
        .start(prompt, draftRunId, input.draft.artifactIds, environment, input.draft.conversationId)
        .then(async (started) => {
          upsertSnapshot(started);
          setInlineAgent((active) =>
            inlineViewVersion.current === viewVersion &&
            active?.conversationId === current.conversationId
              ? inlineStateFromSnapshot(active, started, true)
              : active,
          );
          let draftCleanupFailed = false;
          try {
            await draftController.consume(input.draft.conversationId, input.draft.revision, {
              text: input.draft.text,
              artifactIds: input.draft.artifactIds,
            });
          } catch {
            draftCleanupFailed = true;
            await draftController.load(input.draft.conversationId).catch(() => undefined);
          }
          const persisted =
            current.anchor && !current.researchAnchorId
              ? await source
                  .createResearchAnchor({
                    kind: "agent",
                    pageUrl: input.pageUrl,
                    anchor: current.anchor,
                    conversationId: started.conversation.id,
                  })
                  .catch(() => {
                    pushPageToast("error", "对话已启动，但无法保存网页选区标记");
                    return undefined;
                  })
              : undefined;
          if (persisted && normalizePageKey(input.pageUrl) === normalizePageKey(location.href)) {
            setResearchAnchors((records) => [...records, persisted]);
            setSiteResearchAnchors((records) => [...records, persisted]);
          }
          setInlineAgent((active) =>
            inlineViewVersion.current === viewVersion &&
            active?.conversationId === current.conversationId
              ? (() => {
                  const next = inlineStateFromSnapshot(active, started, true);
                  const researchAnchorId = persisted?.id ?? active.researchAnchorId;
                  return {
                    ...next,
                    ...(researchAnchorId === undefined ? {} : { researchAnchorId }),
                    ...(draftCleanupFailed
                      ? { queueError: "Agent 已启动，但草稿已在其他页面更新，已保留最新内容" }
                      : {}),
                  };
                })()
              : active,
          );
          operationMarker?.clear();
        })
        .catch((error: unknown) =>
          setInlineAgent((active) =>
            inlineViewVersion.current === viewVersion &&
            active?.conversationId === current.conversationId
              ? {
                  ...active,
                  mode: "answer",
                  response: visibleError(error, "Inline Agent 启动失败，请检查模型连接后重试"),
                }
              : active,
          ),
        )
        .finally(() => {
          inlineStarts.current.delete(current.conversationId);
          operationMarker?.clear();
        });
      return true;
    },
    [
      browserAgentSource,
      draftController,
      openOptions,
      providerConfigured,
      pushPageToast,
      source,
      upsertSnapshot,
    ],
  );
  const saveInlineDraft = useCallback(
    async (current: InlineAgentState) => {
      if (
        !browserAgentSource ||
        !current.anchor ||
        current.researchAnchorId ||
        (current.session && current.session.run.status !== "created")
      )
        return;
      const id = current.conversationId;
      if (inlineStarts.current.has(id)) return;
      const pageUrl = location.href;
      inlineStarts.current.add(id);
      let draft: AgentSessionSnapshot | undefined;
      try {
        const { draft: contents } = await draftController.flush(id);
        if (!contents.text.trim() && contents.artifactIds.length === 0) return;
        draft = current.session ?? (await browserAgentSource.create(id));
        const anchor = await source.createResearchAnchor({
          kind: "agent",
          pageUrl,
          anchor: current.anchor,
          conversationId: draft.conversation.id,
        });
        const saved = draft;
        upsertSnapshot(saved);
        if (normalizePageKey(pageUrl) === normalizePageKey(location.href)) {
          setResearchAnchors((records) => [...records, anchor]);
          setSiteResearchAnchors((records) => [...records, anchor]);
        }
        setInlineAgent((active) =>
          active?.conversationId === id
            ? inlineStateFromSnapshot({ ...active, researchAnchorId: anchor.id }, saved)
            : active,
        );
        pushPageToast("success", "选区草稿已保存");
      } catch (error: unknown) {
        setInlineAgent((active) =>
          active?.conversationId === id
            ? { ...active, queueError: visibleError(error, "无法保存选区草稿，请重试") }
            : active,
        );
        if (draft) {
          // Keep the user's draft in the created conversation if the page marker failed.
          upsertSnapshot(draft);
          const saved = draft;
          setInlineAgent((active) =>
            active?.conversationId === id ? { ...active, session: saved } : active,
          );
        }
      } finally {
        inlineStarts.current.delete(id);
      }
    },
    [browserAgentSource, draftController, pushPageToast, source, upsertSnapshot],
  );
  const retryTranslation = useCallback(
    (current: TranslationCardState) => {
      const anchorId = current.researchAnchorId;
      if (!anchorId) return;
      const taskId = ++translationTaskId.current;
      const controller = new AbortController();
      translationTaskControllers.current.set(taskId, controller);
      bindTranslationTask(taskId);
      const pageUrl = current.pageKey ?? location.href;
      const taskKey = current.anchor ? readingAidTaskKey(pageUrl, current.anchor) : undefined;
      if (taskKey) readingAidTasks.current.set(taskKey, taskId);
      const selectionMarker = beginSelectionOperationMarker(
        current.range,
        current.kind === "explanation" ? "explanation" : "translation",
      );
      const input =
        current.kind === "explanation"
          ? ({ kind: "explain", text: current.selectedText, pageUrl } as const)
          : ({
              kind: "translate",
              text: current.selectedText,
              targetLanguage: "zh-CN",
              pageUrl,
            } as const);
      const context = current.range ? readingAidContextFromRange(current.range) : undefined;
      const completionInput = context ? { ...input, context } : input;
      const isLatest = () => !taskKey || readingAidTasks.current.get(taskKey) === taskId;
      const isVisible = () => isTranslationTaskVisible(taskId);
      const loading = {
        ...current,
        mode: "loading" as const,
        taskId,
        cancelable: source.completeStreaming !== undefined,
      };
      delete loading.error;
      setTranslationCard(loading);
      void completeWithTranslationPreview(completionInput, current, taskId, controller.signal)
        .then(async (result) => {
          if (!isLatest()) return;
          if (controller.signal.aborted) throw controller.signal.reason;
          setTranslationCard((active) =>
            isVisible() && active?.researchAnchorId === anchorId
              ? { ...active, cancelable: false }
              : active,
          );
          const { text, model } = result;
          const parsedReadingAid = ReadingAidResultSchema.safeParse({
            kind: result.kind ?? current.kind ?? "translation",
            ...(result.translation === undefined ? {} : { translation: result.translation }),
            ...(result.explanation === undefined ? {} : { explanation: result.explanation }),
            ...(result.sources === undefined ? {} : { sources: result.sources }),
          });
          const readingAid = parsedReadingAid.success ? parsedReadingAid.data : undefined;
          const updated = await source.updateResearchTranslation(
            anchorId,
            {
              content: text,
              model,
              readingAid: readingAid ?? null,
            },
            pageUrl,
          );
          if (!isLatest()) return;
          publishReadingAidRecord(updated);
          setTranslationCard((active) => {
            if (!isVisible() || active?.researchAnchorId !== anchorId) return active;
            const next = {
              ...active,
              kind: readingAid?.kind ?? active.kind ?? current.kind ?? "translation",
              mode: "answer" as const,
              response: text,
              ...(readingAid === undefined ? {} : { readingAid }),
            };
            if (readingAid === undefined) delete next.readingAid;
            delete next.error;
            delete next.taskId;
            delete next.cancelable;
            return next;
          });
        })
        .catch(async (error: unknown) => {
          if (!isLatest()) return;
          if (controller.signal.aborted) {
            if (isVisible()) {
              const next = { ...current, error: "已取消重新生成" };
              delete next.taskId;
              delete next.cancelable;
              setTranslationCard(next);
            }
            return;
          }
          const label =
            current.kind === "explanation" || isChineseSelection(current.selectedText)
              ? "解释"
              : "翻译";
          const message = visibleError(error, `重新${label}失败，请稍后重试`);
          if (!isVisible()) return;
          setTranslationCard((active) =>
            isVisible() && active?.researchAnchorId === anchorId
              ? { ...active, mode: "error" as const, error: message, cancelable: false }
              : active,
          );
        })
        .finally(() => {
          selectionMarker?.clear();
          translationTaskControllers.current.delete(taskId);
          if (taskKey && readingAidTasks.current.get(taskKey) === taskId)
            readingAidTasks.current.delete(taskKey);
        });
    },
    [
      source,
      completeWithTranslationPreview,
      publishReadingAidRecord,
      bindTranslationTask,
      isTranslationTaskVisible,
    ],
  );
  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (pageUiState.snapshot() || event.defaultPrevented || event.repeat) return;
      // Read the target before any shortcut: a focused text entry owns its keystrokes, so
      // maximize must not steal typing input. The panel-wide shortcuts below stay on the wider
      // `acceptsTextInput` guard, which also covers clicks anywhere inside the extension UI.
      if (isTextEntryTarget(event)) return;
      if (matchesShortcut(event, shortcuts.maximizePanel)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        toggleMaximized();
        setOpen(true);
        return;
      }
      if (acceptsTextInput(event.target)) return;
      if (matchesShortcut(event, shortcuts.panel)) {
        event.preventDefault();
        event.stopImmediatePropagation(); // round 2: beat site accesskeys/handlers
        togglePanel();
        return;
      }
      if (matchesShortcut(event, shortcuts.screenshot)) {
        event.preventDefault();
        event.stopImmediatePropagation(); // round 2: beat site accesskeys/handlers
        void beginRegionCapture();
        return;
      }
      if (!selection) return;
      if (matchesShortcut(event, shortcuts.translate)) {
        event.preventDefault();
        event.stopImmediatePropagation(); // round 2: beat site accesskeys/handlers
        const explain = isChineseSelection(selection.text);
        const current: TranslationCardState = {
          kind: explain ? "explanation" : "translation",
          mode: "loading",
          cancelable: source.completeStreaming !== undefined,
          selectedText: selection.text,
          position: selection.position,
          anchor: selection.anchor,
          range: selection.range,
        };
        dismissOtherReadingCards("translation");
        setTranslationCard(current);
        completeTranslation(
          explain
            ? {
                kind: "explain",
                text: selection.text,
                pageUrl: location.href,
              }
            : {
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
        event.stopImmediatePropagation(); // round 2: beat site accesskeys/handlers
        void handleSelectedAnnotation(selection.range, "highlight");
        return;
      }
      if (matchesShortcut(event, shortcuts.note)) {
        event.preventDefault();
        event.stopImmediatePropagation(); // round 2: beat site accesskeys/handlers
        void handleSelectedAnnotation(selection.range, "note");
      }
    };
    // Capture on window so site accesskeys (alt+T etc.) and page handlers never see our shortcut.
    window.addEventListener("keydown", handleShortcut, true);
    return () => window.removeEventListener("keydown", handleShortcut, true);
  }, [
    beginRegionCapture,
    completeTranslation,
    dismissOtherReadingCards,
    source.completeStreaming,
    handleSelectedAnnotation,
    selection,
    shortcuts,
    pageUiState,
    togglePanel,
    toggleMaximized,
  ]);
  const downloadArtifact = downloadArtifactFile;

  useEffect(() => {
    // 只订阅模块私有总线，不再监听 window 上的同名公开事件：页面脚本无法伪造。
    const handleShellCommand = (detail: ShellCommandDetail) => {
      if (pageUiState.snapshot()) return;
      const type = detail.type;
      if (type === "web-assist.shell.open") {
        openSurface();
        return;
      }
      if (type === "web-assist.shell.toggle") {
        togglePanel();
        return;
      }
      if (type === "web-assist.shell.notify") {
        if (detail.message) pushPageToast(detail.kind, detail.message);
        return;
      }
      if (type === "web-assist.shell.ask-ui") {
        if (!detail.question) return;
        openSurface();
        sendPageUiQuestion(detail.question, detail.conversationId, detail.ownerRunId);
        return;
      }
      const selectionText = detail.selectionText;
      if (!selectionText) return;
      const captured = selectionRef.current;
      const range =
        captured && captured.text === selectionText
          ? captured.range.cloneRange()
          : rangeForShellSelection(selectionText);
      const position = shellPopoverPosition(range);
      const anchor = range ? createTextQuote(range) : undefined;
      if (type === "web-assist.shell.ask-selection") {
        openInlineSelectionRef.current?.({
          text: selectionText,
          position,
          ...(anchor === undefined ? {} : { anchor }),
          ...(range === undefined ? {} : { range }),
        });
        return;
      }
      if (type === "web-assist.shell.translate-selection") {
        const explain = isChineseSelection(selectionText);
        const current: TranslationCardState = {
          kind: explain ? "explanation" : "translation",
          mode: "loading",
          selectedText: selectionText,
          position,
          ...(anchor === undefined ? {} : { anchor }),
          ...(range === undefined ? {} : { range }),
        };
        dismissOtherReadingCards("translation");
        setTranslationCard(current);
        completeTranslation(
          explain
            ? {
                kind: "explain",
                text: selectionText,
                pageUrl: location.href,
              }
            : {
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
      void handleSelectedAnnotation(range, "highlight");
    };
    return subscribeShellCommands(handleShellCommand);
  }, [
    completeTranslation,
    dismissOtherReadingCards,
    handleSelectedAnnotation,
    openSurface,
    pushPageToast,
    sendPageUiQuestion,
    pageUiState,
    togglePanel,
  ]);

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
  const openResearchAnchor = useCallback(
    (
      record: ResearchAnchorRecord,
      x: number,
      y: number,
      options?: { preserveOverlap?: boolean },
    ) => {
      const position = { x, y, placement: "bottom" as const, alignment: "left" as const };
      if (record.kind === "translation" || record.kind === "explanation") {
        dismissOtherReadingCards("translation", {
          preserveOverlap: Boolean(options?.preserveOverlap),
        });
        const taskId = readingAidTasks.current.get(
          readingAidTaskKey(record.pageKey, record.anchor),
        );
        bindTranslationTask(taskId);
        const range = resolveTextQuote(record.anchor, document.body);
        setTranslationCard({
          ...savedReadingAidState(
            record,
            taskId,
            !!source.completeStreaming &&
              taskId !== undefined &&
              translationTaskControllers.current.has(taskId),
          ),
          selectedText: record.anchor.exact,
          position,
          anchor: record.anchor,
          ...(range === undefined ? {} : { range }),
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
      dismissOtherReadingCards("inline", {
        preserveOverlap: Boolean(options?.preserveOverlap),
      });
      inlineViewVersion.current += 1;
      const range = resolveTextQuote(record.anchor, document.body);
      setInlineAgent(
        inlineStateFromSnapshot(
          {
            mode: "answer",
            selectedText: record.anchor.exact,
            position,
            conversationId: anchoredSession.conversation.id,
            anchor: record.anchor,
            ...(range === undefined ? {} : { range }),
            researchAnchorId: record.id,
          },
          anchoredSession,
        ),
      );
    },
    [
      conversations,
      dismissOtherReadingCards,
      pushPageToast,
      bindTranslationTask,
      source.completeStreaming,
    ],
  );
  const revealResearchAnchorById = useCallback(
    (id: string): boolean => {
      if (pageUiState.snapshot()) return false;
      const record = researchAnchors.find((candidate) => candidate.id === id);
      const mark = [
        ...document.querySelectorAll<HTMLElement>("mark[data-web-assist-research]"),
      ].find((candidate) => candidate.dataset.webAssistResearch === id);
      if (!record || !mark) return false;
      mark.scrollIntoView?.({ block: "center", behavior: "smooth" });
      const bounds = mark.getBoundingClientRect();
      openResearchAnchor(record, bounds.left, bounds.bottom + 8);
      return true;
    },
    [openResearchAnchor, researchAnchors, pageUiState],
  );
  const openInlineSelection = useCallback(
    (current: InlineSelectionInput) => {
      if (pageUiState.snapshot()) return;
      const pageUrl = window.location.href;
      const viewVersion = ++inlineViewVersion.current;
      const isCurrent = () =>
        inlineViewVersion.current === viewVersion &&
        window.location.href === pageUrl &&
        !pageUiState.snapshot();
      const selectionAnchor = current.anchor;
      const existingAnchor = selectionAnchor
        ? researchAnchors.find(
            (record): record is Extract<ResearchAnchorRecord, { kind: "agent" }> =>
              record.kind === "agent" &&
              record.pageKey === normalizePageKey(pageUrl) &&
              sameSelectionAnchor(record.anchor, selectionAnchor),
          )
        : undefined;
      const openQuestion = () => {
        dismissOtherReadingCards("inline");
        setInlineAgent({
          mode: "question",
          selectedText: current.text,
          position: current.position,
          conversationId: createId("conversation"),
          ...(selectionAnchor === undefined ? {} : { anchor: selectionAnchor }),
          ...(current.range === undefined ? {} : { range: current.range }),
        });
        dismissSelectionToolbar();
      };
      if (existingAnchor) {
        void (async () => {
          let anchoredSession = conversations.find(
            ({ conversation }) => conversation.id === existingAnchor.conversationId,
          );
          if (!anchoredSession && browserAgentSource) {
            try {
              const listed = await browserAgentSource.list();
              if (!isCurrent()) return;
              setConversations(
                [...listed].sort(
                  (left, right) => right.conversation.updatedAt - left.conversation.updatedAt,
                ),
              );
              anchoredSession = listed.find(
                ({ conversation }) => conversation.id === existingAnchor.conversationId,
              );
            } catch {
              // Fall through to the stale-anchor cleanup below.
            }
          }
          if (!isCurrent()) return;
          if (!anchoredSession) {
            // The anchor outlived its Inline conversation (deleted elsewhere, archive restored…).
            // Refusing here used to block the same text forever; drop the stale record instead
            // and start a fresh conversation on this selection.
            try {
              await source.deleteResearchAnchor(existingAnchor.id, existingAnchor.pageKey);
            } catch (error: unknown) {
              if (isCurrent())
                pushPageToast("error", visibleError(error, "无法清理失效的 Inline 摘录，请重试"));
              return;
            }
            if (!isCurrent()) return;
            setResearchAnchors((records) =>
              records.filter((record) => record.id !== existingAnchor.id),
            );
            setSiteResearchAnchors((records) =>
              records.filter((record) => record.id !== existingAnchor.id),
            );
            pushPageToast("info", "已清理失效的 Inline 摘录，正在创建新对话");
            openQuestion();
            return;
          }
          dismissSelectionToolbar();
          dismissOtherReadingCards("inline");
          setInlineAgent(
            inlineStateFromSnapshot(
              {
                mode: "answer",
                selectedText: existingAnchor.anchor.exact,
                position: current.position,
                conversationId: anchoredSession.conversation.id,
                anchor: existingAnchor.anchor,
                ...(current.range === undefined ? {} : { range: current.range }),
                researchAnchorId: existingAnchor.id,
              },
              anchoredSession,
            ),
          );
        })();
        return;
      }
      openQuestion();
    },
    [
      browserAgentSource,
      conversations,
      dismissOtherReadingCards,
      dismissSelectionToolbar,
      pushPageToast,
      researchAnchors,
      source,
      pageUiState,
    ],
  );
  useEffect(() => {
    openInlineSelectionRef.current = openInlineSelection;
  }, [openInlineSelection]);

  const clipEntries = useMemo(
    () =>
      buildClipEntries({
        annotations: siteAnnotations,
        researchAnchors: siteResearchAnchors,
        currentPageUrl: pageUrl,
        conversationTitles: new Map(
          conversations.map(({ conversation }) => [conversation.id, conversation.title]),
        ),
        isLocatable: (anchor) => resolveTextQuote(anchor, document.body) !== undefined,
      }),
    [conversations, pageUrl, siteAnnotations, siteResearchAnchors],
  );

  const annotationForClip = (entry: ClipEntry) =>
    entry.kind === "highlight" || entry.kind === "note"
      ? siteAnnotations.find(({ id }) => id === entry.sourceId)
      : undefined;
  const researchAnchorForClip = (entry: ClipEntry) =>
    entry.kind === "translation" || entry.kind === "explanation" || entry.kind === "conversation"
      ? siteResearchAnchors.find(({ id }) => id === entry.sourceId)
      : undefined;
  const deleteResearchAnchor = useCallback(
    async (record: ResearchAnchorRecord): Promise<boolean> => {
      let deletedConversationId: string | undefined;
      try {
        if (record.kind === "agent") {
          const boundConversation = conversations.find(
            ({ conversation }) => conversation.id === record.conversationId,
          );
          if (boundConversation) {
            if (!browserAgentSource) throw new Error("Agent 会话删除服务不可用");
            await stopAnchoredConversation(browserAgentSource, boundConversation.run.id);
            await browserAgentSource.delete(boundConversation.run.id);
            deletedConversationId = boundConversation.conversation.id;
          } else {
            await source.deleteResearchAnchor(record.id, record.pageKey);
          }
        } else {
          await source.deleteResearchAnchor(record.id, record.pageKey);
        }

        if (deletedConversationId) {
          setConversations((current) =>
            current.filter(({ conversation }) => conversation.id !== deletedConversationId),
          );
          if (session?.conversation.id === deletedConversationId) selectSnapshot(undefined);
          if (inlineAgent?.conversationId === deletedConversationId) closeInlineAgent();
        }
        const keepAnchor = (candidate: ResearchAnchorRecord) =>
          candidate.id !== record.id &&
          !(
            deletedConversationId !== undefined &&
            candidate.kind === "agent" &&
            candidate.conversationId === deletedConversationId
          );
        setResearchAnchors((current) => current.filter(keepAnchor));
        setSiteResearchAnchors((current) => current.filter(keepAnchor));
        return true;
      } catch (error: unknown) {
        pushPageToast(
          "error",
          visibleError(
            error,
            record.kind === "agent" ? "无法删除对话；记录仍保留" : "无法删除这条摘录",
          ),
        );
        return false;
      }
    },
    [
      browserAgentSource,
      closeInlineAgent,
      conversations,
      inlineAgent?.conversationId,
      pushPageToast,
      selectSnapshot,
      session?.conversation.id,
      source,
    ],
  );
  const visibleInlineAgent = useMemo(
    () => (inlineAgent && open ? avoidMainPanelOverlap(inlineAgent, panel) : inlineAgent),
    [inlineAgent, open, panel],
  );
  const activeConversationId = session?.conversation.id;
  const inlineConversationId = visibleInlineAgent?.session?.conversation.id;
  const visibleConversationIds = useMemo(() => {
    if (dismissed) return [];
    const ids = new Set<string>();
    if (open && activeConversationId) ids.add(activeConversationId);
    if (inlineConversationId) ids.add(inlineConversationId);
    return [...ids];
  }, [open, activeConversationId, inlineConversationId, dismissed]);
  const viewedConversationIds = useMemo(
    () => new Set(pageVisible ? visibleConversationIds : []),
    [pageVisible, visibleConversationIds],
  );
  const activeRun = session?.run;
  const inlineRun = visibleInlineAgent?.session?.run;
  const pointerOwnerId = useRef<AgentSessionSnapshot["run"]["id"] | undefined>(undefined);
  useLayoutEffect(() => {
    if (!operationPointerSource) return;
    if (dismissed) {
      operationPointerSource.clear();
      return;
    }
    const presentation = selectOperationPointerActivity({
      ...(activeRun ? { main: activeRun } : {}),
      ...(inlineRun ? { inline: inlineRun } : {}),
      ...(pointerOwnerId.current ? { currentOwnerId: pointerOwnerId.current } : {}),
      stopping: stoppingRunIds,
      pauseAvailable: browserAgentSource !== undefined,
    });
    pointerOwnerId.current = presentation.active ? presentation.runId : undefined;
    const runId = presentation.runId;
    operationPointerSource.update(presentation, {
      ...(runId && presentation.canPause ? { pause: () => stopRun(runId) } : {}),
      ...(publicSettingsSource
        ? {
            hide: async () => {
              try {
                await publicSettingsSource.patch({
                  capabilities: { agentOperationPointerEnabled: false },
                });
                return true;
              } catch (error) {
                pushPageToast("error", visibleError(error, "无法保存操作指针设置"));
                return false;
              }
            },
          }
        : {}),
    });
  }, [
    operationPointerSource,
    activeRun,
    inlineRun,
    stoppingRunIds,
    browserAgentSource,
    publicSettingsSource,
    stopRun,
    pushPageToast,
    dismissed,
  ]);
  useEffect(() => () => operationPointerSource?.clear(), [operationPointerSource]);
  const launcherSessions = useMemo(() => {
    const byId = new Map(conversations.map((snapshot) => [snapshot.run.id, snapshot]));
    if (session) byId.set(session.run.id, session);
    if (inlineAgent?.session) byId.set(inlineAgent.session.run.id, inlineAgent.session);
    return [...byId.values()].filter(({ conversation }) => !conversation.ephemeralTask);
  }, [conversations, session, inlineAgent?.session]);
  const launcherRuns = useMemo(() => launcherSessions.map(({ run }) => run), [launcherSessions]);
  const persistentOutcome = [...unseenLauncherOutcomes.values()].includes("error")
    ? "error"
    : unseenLauncherOutcomes.size > 0
      ? "success"
      : undefined;
  const launcherStatus = derivePageAgentLauncherState(launcherRuns, persistentOutcome, {
    sessions: launcherSessions,
    approvals: new Set(
      [pendingApproval, inlinePendingApproval]
        .filter((call) => call?.status === "planned")
        .map((call) => call?.id),
    ).size,
    pending: launcherRuns.some((run) => recoveryRunIds.has(run.id)),
  });
  const saveLauncherPosition = useCallback(
    (next: LauncherPosition) => {
      if (pageUiState.snapshot()) return;
      pageLayout.current = { ...pageLayout.current, launcher: next };
      setLauncher(next);
      savePageLayout();
    },
    [pageUiState, savePageLayout],
  );
  const wasPanelOpen = useRef(open);
  useEffect(() => {
    if (wasPanelOpen.current && !open && !dismissed)
      rootRef.current?.querySelector<HTMLButtonElement>(".wa-fab")?.focus({ preventScroll: true });
    wasPanelOpen.current = open;
  }, [open, dismissed]);
  const previousLauncherRuns = useRef(new Map<string, AgentSessionSnapshot["run"]["status"]>());
  const unseenLauncherOutcomesRef = useRef(unseenLauncherOutcomes);
  useEffect(() => {
    const transitions = launcherSessions.map((snapshot) => {
      const run = snapshot.run;
      const previousStatus = previousLauncherRuns.current.get(run.id);
      return {
        run,
        awaitingInput: needsUserInput(snapshot),
        ...(previousStatus === undefined ? {} : { previousStatus }),
      };
    });
    const nextUnseen = updateUnseenLauncherOutcomes(
      unseenLauncherOutcomesRef.current,
      transitions,
      viewedConversationIds,
    );
    const previousUnseen = unseenLauncherOutcomesRef.current;
    const unseenChanged =
      nextUnseen.size !== previousUnseen.size ||
      [...nextUnseen].some(([id, value]) => previousUnseen.get(id) !== value);
    if (unseenChanged) {
      unseenLauncherOutcomesRef.current = nextUnseen;
      setUnseenLauncherOutcomes(nextUnseen);
    }
    previousLauncherRuns.current = new Map(launcherRuns.map((run) => [run.id, run.status]));
  }, [launcherRuns, launcherSessions, viewedConversationIds]);

  const conversationApprovalView = useConversationApprovalView(
    browserAgentSource,
    open && (session?.run.source ?? "user") === "user" ? session?.conversation.id : undefined,
  );
  useEffect(() => {
    const report = () => {
      const visible = !document.hidden;
      setPageVisible(visible);
      const currentConversationIds = visible ? visibleConversationIds : [];
      void browserExtensionSource
        ?.reportVisibleConversations?.(currentConversationIds)
        .catch(() => undefined);
    };
    document.addEventListener("visibilitychange", report);
    report();
    const heartbeat = window.setInterval(report, 20_000);
    return () => {
      window.clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", report);
      void browserExtensionSource?.reportVisibleConversations?.([]).catch(() => undefined);
    };
  }, [browserExtensionSource, visibleConversationIds]);

  const collectResearchOverlapCandidates = useCallback(
    (target: Element | null, clientX?: number, clientY?: number): OverlapCandidate[] => {
      const byId = new Map<string, OverlapCandidate>();
      const x = Number(clientX);
      const y = Number(clientY);
      const hasPoint = Number.isFinite(x) && Number.isFinite(y);
      const marks = document.querySelectorAll<HTMLElement>("mark[data-web-assist-research]");
      for (const mark of marks) {
        const id = mark.dataset.webAssistResearch;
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
          } else if (target && target.contains(mark)) {
            matched = true;
          }
        }
        if (!matched) continue;
        const record = researchAnchors.find((candidate) => candidate.id === id);
        if (!record) continue;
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
        openResearchAnchor(record, x, y, { preserveOverlap: true });
        return;
      }
      dismissOtherReadingCards("none", { dismissV3: false });
      const detail: OpenOverlapDetail = {
        active: candidate,
        candidates: allCandidates,
        x,
        y,
      };
      document.dispatchEvent(new CustomEvent(WEB_ASSIST_OPEN_OVERLAP_EVENT, { detail }));
    },
    [dismissOtherReadingCards, openResearchAnchor, researchAnchors],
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
    if (visibleInlineAgent?.researchAnchorId) ids.add(visibleInlineAgent.researchAnchorId);
    return ids;
  }, [translationCard?.researchAnchorId, visibleInlineAgent?.researchAnchorId]);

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
        openResearchAnchor(record, detail.x, detail.y, { preserveOverlap: true });
        return;
      }
      dismissOtherReadingCards("none", { dismissV3: false });
    };
    const onV3CardOpened = () => {
      dismissOtherReadingCards("none", { dismissV3: false });
    };
    const onResearchMarkClick = (event: MouseEvent) => {
      // Dragging a new selection across an existing highlight ends with a click whose target is
      // one of its <mark> elements. Treating that as "open the saved anchor" would swallow the
      // selection the user just made, so only a plain click (no text selected) opens it.
      const selection = document.getSelection();
      if (selection && selection.rangeCount > 0 && !selection.isCollapsed) return;
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("mark[data-web-assist-research]")
          : null;
      if (!target) return;
      if (isOverlapClickHandled(event) || !markOverlapClickHandled(event)) return;
      const id = target.dataset.webAssistResearch;
      if (!id) return;
      const clickTarget = event.target instanceof Element ? event.target : target;
      const researchCandidates = collectResearchOverlapCandidates(
        clickTarget,
        event.clientX,
        event.clientY,
      );
      if (!researchCandidates.some((candidate) => candidate.id === id)) {
        const direct = researchAnchors.find((candidate) => candidate.id === id);
        if (direct) {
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
      document.dispatchEvent(new CustomEvent(WEB_ASSIST_COLLECT_OVERLAP_EVENT, { detail }));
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
      if (!(event instanceof CustomEvent) || typeof event.detail !== "object" || !event.detail)
        return;
      const detail = event.detail as { id?: unknown; revealed?: unknown };
      if (typeof detail.id === "string") detail.revealed = revealResearchAnchorById(detail.id);
    };
    document.addEventListener(WEB_ASSIST_COLLECT_OVERLAP_EVENT, onCollectOverlap);
    document.addEventListener(WEB_ASSIST_OPEN_OVERLAP_EVENT, onOpenOverlap);
    document.addEventListener(WEB_ASSIST_V3_CARD_OPENED_EVENT, onV3CardOpened);
    document.addEventListener("click", onResearchMarkClick);
    window.addEventListener("web-assist:research-anchor-reveal", onResearchAnchorReveal);
    return () => {
      document.removeEventListener(WEB_ASSIST_COLLECT_OVERLAP_EVENT, onCollectOverlap);
      document.removeEventListener(WEB_ASSIST_OPEN_OVERLAP_EVENT, onOpenOverlap);
      document.removeEventListener(WEB_ASSIST_V3_CARD_OPENED_EVENT, onV3CardOpened);
      document.removeEventListener("click", onResearchMarkClick);
      window.removeEventListener("web-assist:research-anchor-reveal", onResearchAnchorReveal);
    };
  }, [
    collectResearchOverlapCandidates,
    dismissOtherReadingCards,
    openResearchAnchor,
    researchAnchors,
    revealResearchAnchorById,
    selectOverlapCandidate,
  ]);

  const runCaptureAction = (
    region: NormalizedCaptureRegion,
    action: (file: File) => void | Promise<void>,
  ) => {
    const source = browserCaptureSource;
    const frame = captureFrame;
    if (!source || !frame || captureActionActive.current) return;
    captureActionActive.current = true;
    setCaptureActionBusy(true);
    void Promise.resolve()
      .then(() => source.crop(frame, region))
      .then(action)
      .catch((error: unknown) =>
        pushPageToast("error", visibleError(error, "截图处理失败，请重新框选后重试")),
      )
      .finally(() => {
        captureActionActive.current = false;
        setCaptureActionBusy(false);
        if (!captureDialogOpen.current) captureActive.current = false;
      });
  };
  const closeRegionCapture = () => {
    captureDialogOpen.current = false;
    if (!captureActionActive.current) captureActive.current = false;
    setCaptureFrame(undefined);
  };
  const loadArtifactPreview = useCallback(
    async (artifactId: string) => {
      const artifact = await artifacts.get(artifactId);
      if (!artifact) throw new Error("附件不存在");
      return artifact;
    },
    [artifacts],
  );

  const [startingHandoff, setStartingHandoff] = useState(false);
  const editorHandoff = useEditorHandoff({
    surface: "page",
    run: session?.run,
    editing: open && !dismissed,
    enabled: handoffEnabled ?? agentSource === undefined,
    ...(connectHandoff ? { connect: connectHandoff } : {}),
    drafts: draftController,
    onError: setAgentError,
    transferredAway() {},
    onReleased() {
      // R7/P3: the side panel let go, so the page may type again without a handoff round-trip.
      setStartingHandoff(false);
    },
    async prepareIncoming(conversation, revision, signal) {
      if (pageUiState.snapshot() || !browserAgentSource)
        throw new Error("页面界面已关闭，请刷新网页后重试");
      let previous = selectedSession.current;
      const wasOpen = panelOpenRef.current;
      const oldConversation = previous?.conversation.id ?? newConversationId;
      const oldDraft =
        oldConversation === conversation.conversationId &&
        previous &&
        !draftController.hasPendingChanges(oldConversation)
          ? undefined
          : await draftController.flush(oldConversation);
      signal.throwIfAborted();
      if (!previous && oldDraft && (oldDraft.draft.text || oldDraft.draft.artifactIds.length)) {
        previous = await browserAgentSource.create(oldConversation);
        upsertSnapshot(previous);
      }
      const incoming = await browserAgentSource.get(conversation.runId);
      if (!incoming || incoming.conversation.id !== conversation.conversationId)
        throw new Error("这个会话不能在当前网页继续");
      const view = await draftController.load(conversation.conversationId);
      if (view.draft.revision < revision) throw new Error("草稿尚未保存完成");
      signal.throwIfAborted();
      flushSync(() => {
        selectSnapshot(incoming);
        setClosing(false);
        setOpen(true);
      });
      return {
        revision: view.draft.revision,
        restore() {
          if (selectedSession.current?.conversation.id !== conversation.conversationId) return;
          flushSync(() => {
            selectSnapshot(previous);
            setOpen(wasOpen);
            setClosing(false);
          });
        },
      };
    },
  });
  // R7/P3: the side panel reports it is showing this conversation, so completion toasts can be
  // deduplicated against it. Read through a ref because `observeLiveRun` is created earlier.
  peerShowsConversationRef.current = (conversationId) =>
    editorHandoff.peerVisible && selectedSession.current?.conversation.id === conversationId;
  // R8 #1: expanded mini HUD shows the same completion/failure outcome inline; suppress the
  // duplicate toast then. Collapsed HUD, hidden page, or another surface still toast normally.
  const miniShowsOutcomeRef = useRef<
    (toast: PageToast, run: AgentSessionSnapshot["run"]) => boolean
  >(() => false);
  miniShowsOutcomeRef.current = (toast, run) => {
    if (uiMode !== "mini" || expandedForApproval || !miniHudOpen) return false;
    if (run.id !== selectedSession.current?.run.id) return false;
    const outcomeVisible =
      (run.status === "completed" && toast.kind === "success") ||
      (run.status === "failed" && toast.kind === "error");
    return outcomeVisible && miniAnswerExpanded;
  };
  // R7/P3: the follow-card button always names the surface the user is looking at.
  const continueLabel = "在页面输入";
  // Owner-side hand-off action moves typing to the other surface, so it names that one.
  const transferLabel = "在侧栏输入";
  /** R7/P3: both directions share one transfer path; only the target differs. */
  const handoffTo = (target: "page" | "sidepanel") => {
    if (!browserAgentSource || startingHandoff || editorHandoff.busy) return;
    // Opening is the first operation of this trusted click, before any await.
    const opening = target === "sidepanel" ? openSidePanelForHandoff() : Promise.resolve();
    setStartingHandoff(true);
    setAgentError(undefined);
    if (editorHandoff.connectionLost || !editorHandoff.connected) {
      editorHandoff.reconnect();
    }
    void (async () => {
      await opening;
      const current =
        selectedSession.current ?? (await browserAgentSource.create(newConversationId));
      rememberSelection(current);
      upsertSnapshot(current);
      await editorHandoff.transfer(current.run.id, target);
    })()
      .catch((error: unknown) =>
        setAgentError(error instanceof Error ? error.message : "无法交接草稿"),
      )
      .finally(() => setStartingHandoff(false));
  };
  const continueEditor = () => handoffTo("page");
  const transferEditor = () => handoffTo("sidepanel");

  if (dismissed || !extensionEnabled)
    return (
      <div ref={rootRef} className="wa-root wa-page-root" hidden inert>
        <style>{styles}</style>
      </div>
    );

  const toastPlacement = resolvePageToastPlacement(
    (uiMode === "full" || expandedForApproval) && (open || closing),
    uiMode === "mini" && !expandedForApproval && miniHudOpen,
  );
  const toastViewport = (
    <ToastViewport
      toasts={pageToasts}
      onDismiss={dismissPageToast}
      onClear={() => setPageToasts([])}
      placement={toastPlacement}
      clock={pageToastClock.current}
    />
  );

  return (
    <div ref={rootRef} className="wa-root wa-page-root">
      <style>{styles}</style>
      {(uiMode === "mini" && !expandedForApproval && miniHudOpen) ||
      (uiMode === "full" && surfaceTransition === "full") ? (
        <MiniHud
          exiting={uiMode === "full"}
          messages={messages}
          running={session !== undefined && activeRunStatuses.has(session.run.status)}
          stopping={session ? stoppingRunIds.has(session.run.id) : false}
          launcher={launcher}
          position={miniPosition}
          expanded={miniAnswerExpanded}
          onPositionChange={saveMiniPosition}
          onExpandedChange={saveMiniExpanded}
          draft={miniDraft}
          approvalPending={pendingApproval !== undefined}
          queuedCount={queuedInstructions.length}
          {...(providerConfigured === false ? { providerNotConfigured: true as const } : {})}
          error={visibleAgentError}
          onDraftChange={(text) => {
            setMiniDraft(text);
            void draftController.setText(miniConversationId, text).catch(() => undefined);
          }}
          onSubmit={() => {
            const text = miniDraft.trim();
            if (!text) return;
            setMiniDraft("");
            // 运行中必须排队，不能 sendMessage：sendDraft 会以同一 conversationId 重新 start，
            // 而 conversations.save 会删除不在新 messageIds 里的旧消息，直接清空历史。
            if (session && activeRunStatuses.has(session.run.status) && browserAgentSource) {
              void browserAgentSource
                .enqueue(session.run.id, text)
                .then((instruction) =>
                  setQueuedInstructions((current) => [...current, instruction]),
                )
                .then(() => draftController.setText(miniConversationId, ""))
                .catch((error: unknown) => {
                  setMiniDraft(text);
                  pushPageToast("error", visibleError(error, "无法排队补充指令"), {
                    action: {
                      label: "重试",
                      onClick: () =>
                        browserAgentSource.enqueue(session.run.id, text).then(() => undefined),
                    },
                  });
                });
              return;
            }
            void sendMessage(text);
          }}
          onStop={() => {
            if (session) stopRun(session.run.id);
          }}
          // R8 #16: 迷你条的「展开为窗口」回到普通窗口模式，不进入页面最大化。
          onMaximizePanel={() => changeUiMode("full")}
          onExpandForApproval={expandForApproval}
          onOpenSettings={openSettings}
          onConnectModel={openModelSettings}
        />
      ) : null}
      {(uiMode === "full" || expandedForApproval) && (open || closing) && panelMaximized ? (
        <div className="wa-page-panel-scrim" aria-hidden="true" />
      ) : null}
      {open || closing || (panelRetained && uiMode === "mini") ? (
        <div
          role="dialog"
          aria-label={`${PRODUCT_NAME} 面板`}
          aria-modal="false"
          className={`wa-page-panel${panelMaximized ? " is-maximized" : ""}`}
          hidden={uiMode === "mini" && !expandedForApproval && surfaceTransition !== "mini"}
          inert={uiMode === "mini" && !expandedForApproval}
          data-surface-entering={surfaceTransition === "full" || undefined}
          data-surface-exiting={surfaceTransition === "mini" || undefined}
          {...(surfaceMounted && surfaceTransition !== "mini"
            ? { "data-surface-mounted": "" }
            : {})}
          data-resize-edge={resizing ? panelInteraction.direction : undefined}
          {...(panelInteraction ? { "data-interacting": "" } : {})}
          {...(sheetDragging ? { "data-sheet-dragging": "" } : {})}
          {...(closing && !open ? { "data-closing": "" } : {})}
          style={
            panelMaximized
              ? (() => {
                  const wide = calculatePageMaximized({
                    width: maximizedViewport.width,
                    height: maximizedViewport.height,
                  });
                  return {
                    left: `calc(${maximizedViewport.x}px + var(--wa-page-inset))`,
                    top: `calc(${maximizedViewport.y}px + var(--wa-page-inset))`,
                    width: wide.width,
                    height: wide.height,
                    right: "auto",
                    bottom: "auto",
                  };
                })()
              : window.innerWidth > 480
                ? {
                    left: panel.x,
                    top: panel.y,
                    width: panel.width,
                    height: panel.height,
                  }
                : {
                    top: 0,
                    right: 0,
                    bottom: 0,
                    left: 0,
                    width: "100vw",
                    height: "100dvh",
                    // A covering keyboard replaces the full-height sheet with the visible viewport.
                    ...mobilePanelViewport,
                  }
          }
        >
          <ChatShell
            runningSendMode={runningSendMode}
            onNotification={pushChatNotification}
            notificationSlot={toastPlacement === "page-panel" ? toastViewport : undefined}
            starterTemplates={starterTemplates}
            onSaveStarterTemplates={
              publicSettingsSource
                ? async (templates) => {
                    const saved = await publicSettingsSource.patch({
                      agent: { starterTemplates: templates },
                    });
                    setStarterTemplates(saved.agent.starterTemplates);
                  }
                : undefined
            }
            selectionText={selection?.text}
            onClearSelection={() => {
              selectionRef.current = undefined;
              setSelection(undefined);
            }}
            editorDisabled={startingHandoff || editorHandoff.busy || editorHandoff.readOnly}
            editorBusy={startingHandoff || editorHandoff.busy || editorHandoff.pending}
            editorTransferring={
              (startingHandoff || editorHandoff.busy) &&
              !editorHandoff.readOnly &&
              !editorHandoff.needsRecovery &&
              !editorHandoff.connectionLost
            }
            {...(providerConfigured === false ? { providerNotConfigured: true } : {})}
            {...(editorHandoff.pending ? { editorNotice: "正在确认草稿归属，请稍候…" } : {})}
            {...(editorHandoff.needsRecovery
              ? {
                  editorNotice: "草稿归属尚未确认，原草稿已保留。",
                  onRetryEditor: editorHandoff.retryConfirmation,
                }
              : {})}
            {...(editorHandoff.connectionLost
              ? {
                  editorNotice: "与另一界面的草稿连接已断开。",
                  onReconnectEditor: editorHandoff.reconnect,
                }
              : {})}
            {...(editorHandoff.available
              ? {
                  continueLabel,
                  onContinueElsewhere: continueEditor,
                }
              : {})}
            {...(editorHandoff.available && !editorHandoff.readOnly
              ? { transferLabel, onTransferElsewhere: transferEditor }
              : {})}
            editorPeerOnline={editorHandoff.peerVisible}
            {...(editorHandoff.peerVisible
              ? { onFocusPeer: () => void openSidePanelForHandoff().catch(() => undefined) }
              : {})}
            messages={messages}
            status={session?.run.status ?? "paused"}
            conversationId={session?.conversation.id ?? newConversationId}
            draftController={draftController}
            title={session?.conversation.title ?? "新对话"}
            activity={session?.run.activity}
            onLoadArtifact={loadArtifactPreview}
            conversations={conversations
              .filter((item) => isSameOriginSnapshot(item, window.location.origin))
              .map(({ run, conversation, messages: history }) => ({
                runId: run.id,
                conversationId: conversation.id,
                title: conversation.title,
                status: run.status,
                updatedAt: conversation.updatedAt,
                ...(run.activity === undefined ? {} : { activity: run.activity }),
                ...(run.taskError === undefined ? {} : { taskError: run.taskError }),
                recoveryPending: recoveryRunIds.has(run.id),
                messages: history,
                fileCount: conversationFileCount(history),
                queueCount: queueCounts[conversation.id] ?? 0,
              }))}
            activeRunId={session?.run.id}
            onStartTrajectoryRecording={
              browserTrajectorySource === undefined
                ? undefined
                : (runId) => browserTrajectorySource.startRecording(runId)
            }
            onPreviewLatestRequest={browserTrajectorySource?.previewLatestRequest?.bind(
              browserTrajectorySource,
            )}
            onExportLatestRequest={browserTrajectorySource?.exportLatestRequest?.bind(
              browserTrajectorySource,
            )}
            onExportTrajectory={
              browserTrajectorySource === undefined
                ? undefined
                : (runId) => browserTrajectorySource.exportConversation(runId)
            }
            onManageTrajectory={
              browserExtensionSource === undefined
                ? undefined
                : (conversationId) => {
                    void browserExtensionSource
                      .openSettings({
                        focus: "trajectory",
                        ...(conversationId === undefined ? {} : { conversationId }),
                      })
                      .catch((error: unknown) =>
                        pushPageToast("error", visibleError(error, "无法打开执行轨迹管理")),
                      );
                  }
            }
            recoveryPending={session ? recoveryRunIds.has(session.run.id) : false}
            recoveryCanResume={session?.run.status !== "uncertain"}
            pendingApproval={pendingApproval}
            approvalError={approvalError}
            usage={showUsageStats ? projectSessionUsage(session) : undefined}
            usageLimits={usageLimits}
            onResolveRecovery={(decision) => {
              if (!session || !browserAgentSource) return;
              setAgentError(undefined);
              void browserAgentSource
                .resolveRecovery(session.run.id, decision)
                .then((resolved) => {
                  setRecoveryRunIds((current) => {
                    const next = new Set(current);
                    next.delete(session.run.id);
                    return next;
                  });
                  selectSnapshot(resolved);
                  upsertSnapshot(resolved);
                })
                .catch((error: unknown) =>
                  setAgentError(visibleError(error, "无法恢复未完成任务")),
                );
            }}
            allowConversationApproval={conversationApprovalView !== undefined}
            onResolveApproval={(decision, scope) => {
              if (!session || !browserAgentSource?.resolveApproval) return;
              const runId = session.run.id;
              const callId = pendingApproval?.id;
              setApprovalError(undefined);
              void browserAgentSource
                .resolveApproval(
                  runId,
                  decision,
                  pendingApproval
                    ? {
                        callId: pendingApproval.id,
                        ...(scope === "conversation" && conversationApprovalView !== undefined
                          ? { conversationViewId: conversationApprovalView }
                          : {}),
                      }
                    : undefined,
                )
                .then(async () => {
                  setPendingApproval((current) => (current?.id === callId ? undefined : current));
                  const updated = await browserAgentSource.get(runId);
                  if (updated) {
                    if (selectedRunId.current === runId) selectSnapshot(updated);
                    upsertSnapshot(updated);
                    setInlineAgent((current) =>
                      current && current.session?.run.id === runId
                        ? inlineStateFromSnapshot(current, updated)
                        : current,
                    );
                  }
                })
                .catch((error: unknown) => setApprovalError(visibleError(error, "无法处理此操作")));
            }}
            onSelectConversation={(runId) => {
              const selected = conversations.find(({ run }) => run.id === runId);
              if (selected) rememberSelection(selected);
            }}
            onNewConversation={() => {
              setAgentError(undefined);
              void browserAgentSource
                ?.create(undefined, { reuseEmpty: true })
                .then((created) => {
                  rememberSelection(created);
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
              const deletedConversation = conversations.find(({ run }) => run.id === runId);
              const deletedConversationId =
                deletedConversation?.conversation.id ??
                (session?.run.id === runId ? session.conversation.id : undefined);
              void browserAgentSource
                ?.delete(runId)
                .then(() => {
                  if (deletedConversationId) {
                    const keepOtherConversation = (record: ResearchAnchorRecord) =>
                      record.kind !== "agent" || record.conversationId !== deletedConversationId;
                    setResearchAnchors((current) => current.filter(keepOtherConversation));
                    setSiteResearchAnchors((current) => current.filter(keepOtherConversation));
                    if (inlineAgent?.conversationId === deletedConversationId) closeInlineAgent();
                  }
                  setConversations((current) => {
                    const remaining = current.filter(({ run }) => run.id !== runId);
                    if (session?.run.id === runId) selectSnapshot(remaining[0]);
                    return remaining;
                  });
                  setQueueCounts((current) => {
                    const deleted = conversations.find(({ run }) => run.id === runId);
                    if (!deleted || current[deleted.conversation.id] === undefined) return current;
                    const next = { ...current };
                    delete next[deleted.conversation.id];
                    return next;
                  });
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法删除会话")));
            }}
            onStopConversation={stopRun}
            onRunQueuedConversation={(runId) => {
              if (!browserAgentSource) return;
              setAgentError(undefined);
              void browserAgentSource
                .runQueued(runId)
                .then(async (started) => {
                  upsertSnapshot(started);
                  if (session?.conversation.id === started.conversation.id) {
                    selectSnapshot(started);
                  }
                  const items = await browserAgentSource.listQueue(started.run.id);
                  setConversationQueueCount(started.conversation.id, items.length);
                  if (session?.conversation.id === started.conversation.id) {
                    setQueuedInstructions(items);
                  }
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法运行队首消息")));
            }}
            onRetryConversationTask={(runId, messageId) => {
              if (!browserAgentSource) return;
              const selected = conversations.find(({ run }) => run.id === runId);
              const message = selected?.messages.find(
                (item) => item.id === messageId && item.role === "user",
              );
              if (!message) {
                setAgentError("无法找到失败任务的原始指令");
                return;
              }
              setAgentError(undefined);
              void browserAgentSource
                .restart(runId, messageId, { action: "edit", prompt: message.content })
                .then((restarted) => {
                  upsertSnapshot(restarted);
                  if (session?.run.id === runId) selectSnapshot(restarted);
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法重试任务")));
            }}
            onRetryConversationSave={(runId) => {
              if (!browserAgentSource) return;
              setAgentError(undefined);
              void browserAgentSource
                .retryConversationSave(runId)
                .then((saved) => {
                  upsertSnapshot(saved);
                  if (session?.run.id === runId) selectSnapshot(saved);
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法重试保存")));
            }}
            onDismissTaskError={(runId) => {
              if (!browserAgentSource) return;
              setAgentError(undefined);
              void browserAgentSource
                .dismissTaskError(runId)
                .then((dismissed) => {
                  upsertSnapshot(dismissed);
                  if (session?.run.id === runId) selectSnapshot(dismissed);
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法清除任务错误")));
            }}
            onResolveConversationRecovery={(runId, decision) => {
              if (!browserAgentSource) return;
              setAgentError(undefined);
              void browserAgentSource
                .resolveRecovery(runId, decision)
                .then((resolved) => {
                  setRecoveryRunIds((current) => {
                    const next = new Set(current);
                    next.delete(runId);
                    return next;
                  });
                  upsertSnapshot(resolved);
                  if (session?.run.id === runId) selectSnapshot(resolved);
                })
                .catch((error: unknown) =>
                  setAgentError(visibleError(error, "无法处理待恢复任务")),
                );
            }}
            runtimeTasks={runtimeTasks}
            onDisableRuntimeTask={(id) => {
              if (!browserRuntimeTaskSource) return;
              setAgentError(undefined);
              void browserRuntimeTaskSource
                .setEnabled(id, false)
                .then((updated) => {
                  if (!updated) return;
                  setRuntimeTasks((current) =>
                    current.map((task) => (task.id === updated.id ? updated : task)),
                  );
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法停用定时任务")));
            }}
            onOpenSettings={openSettings}
            onConnectModel={openModelSettings}
            onDismissPage={setPageDismissTrigger}
            onCompact={
              session && browserAgentSource
                ? async (mode = "normal") => {
                    const runId = session.run.id;
                    setAgentError(undefined);
                    // Failures propagate to the shared compaction feedback in ChatShell.
                    const compacted = await browserAgentSource.compact(runId, mode);
                    applyConversationCommand(runId, compacted);
                  }
                : undefined
            }
            clipEntries={clipEntries}
            onLocateClip={(entry) => {
              if (!entry.currentPage) {
                void browserExtensionSource
                  ?.openUrl?.(entry.pageKey)
                  .catch((error: unknown) =>
                    pushPageToast("error", visibleError(error, "无法打开摘录来源页")),
                  );
                return;
              }
              const sourceRecord = annotationForClip(entry) ?? researchAnchorForClip(entry);
              const range = sourceRecord
                ? resolveTextQuote(sourceRecord.anchor, document.body)
                : null;
              if (!range) {
                pushPageToast("warning", "无法定位原文，页面内容可能已变化");
                return;
              }
              const node =
                range.startContainer instanceof Element
                  ? range.startContainer
                  : range.startContainer.parentElement;
              const target =
                node?.closest<HTMLElement>(
                  "mark[data-web-assist-highlight], mark[data-web-assist-research]",
                ) ?? (node instanceof HTMLElement ? node : undefined);
              target?.scrollIntoView?.({
                behavior: preferredScrollBehavior(window),
                block: "center",
                inline: "nearest",
              });
              target?.classList.add("wa-clip-focus");
              if (target) window.setTimeout(() => target.classList.remove("wa-clip-focus"), 1_800);
            }}
            onEditClipAnnotation={(entry) => {
              const annotation = annotationForClip(entry);
              if (annotation) setManagingAnnotationId(annotation.id);
            }}
            onCycleClipColor={(entry) => {
              const annotation = annotationForClip(entry);
              if (!annotation) return;
              const colors = ["yellow", "pink", "red", "blue", "green"] as const;
              const nextColor = colors[(colors.indexOf(annotation.color) + 1) % colors.length];
              if (!nextColor) return;
              void source
                .updateAnnotation(annotation.id, { color: nextColor }, window.location.href)
                .then((updated) => {
                  setAnnotations((current) =>
                    current.map((item) => (item.id === updated.id ? updated : item)),
                  );
                  setSiteAnnotations((current) =>
                    current.map((item) => (item.id === updated.id ? updated : item)),
                  );
                })
                .catch((error: unknown) =>
                  pushPageToast("error", visibleError(error, "无法切换高亮颜色")),
                );
            }}
            onOpenClipTranslation={(entry) => {
              const record = researchAnchorForClip(entry);
              if (record?.kind !== "translation" && record?.kind !== "explanation") return;
              bindTranslationTask(
                readingAidTasks.current.get(readingAidTaskKey(record.pageKey, record.anchor)),
              );
              const range =
                record.pageKey === normalizePageKey(location.href)
                  ? resolveTextQuote(record.anchor, document.body)
                  : undefined;
              const response = record.content ?? record.explanation ?? record.translation;
              const readingAid = readingAidFromRecord(record);
              setTranslationCard({
                kind: record.kind,
                mode: "answer",
                selectedText: record.anchor.exact,
                position: { x: Math.max(8, window.innerWidth - 400), y: 96, placement: "bottom" },
                anchor: record.anchor,
                ...(range === undefined ? {} : { range }),
                researchAnchorId: record.id,
                pageKey: record.pageKey,
                ...(response === undefined ? {} : { response }),
                ...(readingAid === undefined ? {} : { readingAid }),
              });
            }}
            onRetranslateClip={(entry) => {
              const record = researchAnchorForClip(entry);
              if (record?.kind !== "translation" && record?.kind !== "explanation") return;
              const range =
                record.pageKey === normalizePageKey(location.href)
                  ? resolveTextQuote(record.anchor, document.body)
                  : undefined;
              const response = record.content ?? record.explanation ?? record.translation;
              const readingAid = readingAidFromRecord(record);
              retryTranslation({
                kind: record.kind,
                mode: "answer",
                selectedText: record.anchor.exact,
                position: { x: Math.max(8, window.innerWidth - 400), y: 96, placement: "bottom" },
                anchor: record.anchor,
                ...(range === undefined ? {} : { range }),
                researchAnchorId: record.id,
                pageKey: record.pageKey,
                ...(response === undefined ? {} : { response }),
                ...(readingAid === undefined ? {} : { readingAid }),
              });
            }}
            onOpenClipConversation={(entry) => {
              if (!entry.conversationId) return;
              const selected = conversations.find(
                ({ conversation }) => conversation.id === entry.conversationId,
              );
              if (!selected) {
                pushPageToast("error", "未找到这段 Inline 对话");
                return;
              }
              rememberSelection(selected);
              openSurface();
            }}
            onDeleteClip={(entry) => {
              const annotation = annotationForClip(entry);
              if (annotation) {
                void source
                  .deleteAnnotation(annotation.id, window.location.href)
                  .then(() => {
                    setAnnotations((current) => current.filter(({ id }) => id !== annotation.id));
                    setSiteAnnotations((current) =>
                      current.filter(({ id }) => id !== annotation.id),
                    );
                  })
                  .catch((error: unknown) =>
                    pushPageToast("error", visibleError(error, "无法删除这条摘录")),
                  );
                return;
              }
              const record = researchAnchorForClip(entry);
              if (!record) return;
              void deleteResearchAnchor(record);
            }}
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
            onClose={closePanel}
            maximized={panelMaximized}
            docked={panelDocked}
            onToggleDocked={() => setPanelDocked((d) => !d)}
            onToggleMaximized={toggleMaximized}
            onHeaderPointerDown={(event) => {
              if (window.innerWidth <= 480 || panelMaximized || event.button !== 0) return;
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
                pointerId: event.pointerId,
              });
            }}
            onSheetDrag={
              narrowViewport
                ? (event) => {
                    if (panelMaximized || event.button !== 0) return;
                    event.preventDefault();
                    event.stopPropagation();
                    try {
                      event.currentTarget.setPointerCapture?.(event.pointerId);
                    } catch {
                      /* Capture is best-effort; window listeners still track the gesture. */
                    }
                    sheetDrag.current = {
                      id: event.pointerId,
                      startY: event.clientY,
                      startHeight: sheetHeight ?? SHEET_PEEK_VH,
                      moved: false,
                    };
                    setSheetDragging(true);
                  }
                : undefined
            }
            {...(visibleAgentError === undefined ? {} : { error: visibleAgentError })}
            onSend={sendDraft}
            onListContextTabs={browserAgentSource?.listContextTabs}
            onReadContextTab={browserAgentSource?.readContextTab}
            queuedInstructions={queuedInstructions}
            onQueue={
              session && browserAgentSource
                ? async (message, artifactIds) => {
                    await browserAgentSource
                      .enqueue(session.run.id, message, undefined, artifactIds)
                      .then((instruction) =>
                        setQueuedInstructions((current) => [...current, instruction]),
                      );
                    return true;
                  }
                : undefined
            }
            onSteer={
              session && browserAgentSource
                ? async (message, artifactIds) => {
                    try {
                      const accepted = await browserAgentSource.steer(
                        session.run.id,
                        message,
                        artifactIds,
                      );
                      if (accepted === false) throw new Error("任务已结束");
                      pushPageToast("info", "已插话，下一步生效", {
                        key: "steer",
                        durationMs: 3000,
                      });
                      return true;
                    } catch {
                      pushPageToast("error", "插话失败：任务已结束", {
                        key: "steer",
                        action: {
                          label: "改为发送",
                          onClick: () => {
                            void draftController
                              .prepareSubmission(session.conversation.id, message)
                              .then(({ draft }) => sendDraft(draft));
                          },
                        },
                      });
                      return false;
                    }
                  }
                : undefined
            }
            onAutoSteerPrompt={handleAutoSteerPrompt}
            permission={
              permissionFor(session) ??
              (browserAgentSource?.setConversationPermission
                ? {
                    mode: defaultConversationMode,
                    effectiveMode: defaultConversationMode ?? inheritedExecutionMode,
                    onChange: async (mode) => {
                      const draft = await browserAgentSource.create(newConversationId);
                      upsertSnapshot(draft);
                      selectSnapshot(draft);
                      await changeConversationPermission(draft.run.id, mode);
                    },
                  }
                : undefined)
            }
            onModel={handleModel}
            onSteerQueued={
              mainQueueActions
                ? (instructionId) => mainQueueActions.steer(instructionId)
                : undefined
            }
            onUpdateQueued={
              mainQueueActions
                ? (instructionId, content, researchMode) =>
                    mainQueueActions.update(instructionId, content, researchMode)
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
            onStop={session && browserAgentSource ? () => stopRun(session.run.id) : undefined}
            onSwitchToMiniHud={() => changeUiMode("mini")}
            stopping={session ? stoppingRunIds.has(session.run.id) : false}
            onUserInputChange={(updated) => {
              upsertSnapshot(updated);
              if (
                selectedRunId.current === session?.run.id &&
                session?.conversation.id === updated.conversation.id
              )
                selectSnapshot(updated);
              setInlineAgent((current) =>
                current?.session?.conversation.id === updated.conversation.id
                  ? inlineStateFromSnapshot(current, updated)
                  : current,
              );
            }}
            onToggleMessageCollapsed={(message, collapsed) => {
              if (!session || !browserAgentSource) return false;
              const runId = session.run.id;
              const conversationId = session.conversation.id;
              return browserAgentSource
                .setMessageCollapsed(runId, message.id, collapsed)
                .then((updated) => {
                  upsertSnapshot(updated);
                  if (selectedRunId.current === runId) selectSnapshot(updated);
                  setInlineAgent((current) =>
                    current?.session?.conversation.id === conversationId
                      ? inlineStateFromSnapshot(current, updated)
                      : current,
                  );
                  return true;
                })
                .catch((error: unknown) => {
                  setAgentError(visibleError(error, "无法保存消息展开状态"));
                  return false;
                });
            }}
            onEdit={(message, content) => {
              if (!session || !browserAgentSource) return false;
              return browserAgentSource
                .restart(session.run.id, message.id, { action: "edit", prompt: content })
                .then((restarted) => {
                  selectSnapshot(restarted);
                  upsertSnapshot(restarted);
                  return true;
                })
                .catch((error: unknown) => {
                  setAgentError(visibleError(error, "无法编辑并重新生成"));
                  return false;
                });
            }}
            onRegenerate={(message) => {
              if (!session || !browserAgentSource) return false;
              return browserAgentSource
                .restart(session.run.id, message.id, { action: "regenerate" })
                .then((restarted) => {
                  selectSnapshot(restarted);
                  upsertSnapshot(restarted);
                  return true;
                })
                .catch((error: unknown) => {
                  setAgentError(visibleError(error, "无法重新生成回复"));
                  return false;
                });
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
            speechPlayback={speechPlayback}
          />
          {PANEL_RESIZE_DIRECTIONS.map((direction) => (
            <button
              key={direction}
              type="button"
              className="wa-panel-resize"
              data-edge={direction}
              aria-label={direction === "se" ? "调整面板大小" : `调整面板大小（${direction}）`}
              onPointerDown={(event) => {
                if (window.innerWidth <= 480 || panelMaximized || event.button !== 0) return;
                event.preventDefault();
                event.stopPropagation();
                setPanelInteraction({
                  kind: "resize",
                  pointerX: event.clientX,
                  pointerY: event.clientY,
                  panel,
                  direction,
                  pointerId: event.pointerId,
                });
              }}
            />
          ))}
          {resizeBadgeVisible ? (
            <output
              className="wa-panel-size-badge"
              data-resizing={resizing || undefined}
              aria-live="off"
            >
              {Math.round(panel.width)} × {Math.round(panel.height)}
            </output>
          ) : null}
        </div>
      ) : null}
      <ResearchAnchorIcons
        records={researchAnchors}
        openAnchorIds={openResearchAnchorIds}
        hideIcons={
          pageViewportWidth < 520 &&
          Boolean(
            open ||
              translationCard ||
              visibleInlineAgent ||
              editingAnnotation ||
              editingPageAnnotation,
          )
        }
        onOpen={(record, position) => openResearchAnchor(record, position.x, position.y)}
        onDelete={deleteResearchAnchor}
      />
      {selection &&
      !editingAnnotation &&
      !editingPageAnnotation &&
      !shortcuts.hostSelectionBySite[location.hostname] ? (
        <SelectionToolbar
          key={readingAidTaskKey(location.href, selection.anchor)}
          text={selection.text}
          position={selection.toolbarPosition}
          speakEnabled={canReadSelection}
          onDismiss={dismissSelectionToolbar}
          onHighlight={() => void handleSelectedAnnotation(selection.range, "highlight")}
          onAnnotate={() => void handleSelectedAnnotation(selection.range, "note")}
          onTranslate={() => {
            const explain = isChineseSelection(selection.text);
            const current: TranslationCardState = {
              kind: explain ? "explanation" : "translation",
              mode: "loading",
              cancelable: source.completeStreaming !== undefined,
              selectedText: selection.text,
              position: {
                ...selection.position,
                placement: "bottom",
                alignment: "left",
              },
              anchor: selection.anchor,
              range: selection.range,
            };
            dismissOtherReadingCards("translation");
            setTranslationCard(current);
            completeTranslation(
              explain
                ? {
                    kind: "explain",
                    text: selection.text,
                    pageUrl: location.href,
                  }
                : {
                    kind: "translate",
                    text: selection.text,
                    targetLanguage: "zh-CN",
                    pageUrl: location.href,
                  },
              current,
            );
            dismissSelectionToolbar();
          }}
          onAsk={() => openInlineSelection(selection)}
          onSpeak={() => {
            setSpokenSelection(selection.text);
            speechPlayback.play("selection", selection.text);
            dismissSelectionToolbar();
          }}
        />
      ) : null}
      {spokenSelection && speechState?.id === "selection" ? (
        <SelectionBar ariaLabel="选区朗读" className="wa-selection-speech" focusPrimary>
          <span className="wa-selection-speech-text" title={spokenSelection}>
            {spokenSelection}
          </span>
          <SpeechPlaybackButtons
            idleLabel="重试朗读"
            phase={speechState.phase}
            errorMessage={speechState.errorMessage}
            onToggle={() => speechPlayback.toggle("selection", spokenSelection)}
            onStop={stopSpeech}
          />
        </SelectionBar>
      ) : null}
      {editingAnnotationSelection && editingAnnotation ? (
        <AnnotationEditor
          text={editingAnnotationSelection.text}
          position={editingAnnotationSelection.position}
          anchorRange={editingAnnotationSelection.range}
          initialColor={shortcuts.noteColor}
          requireNote
          onCancel={() => {
            annotationOperationMarker.current?.clear();
            annotationOperationMarker.current = undefined;
            setEditingAnnotation(false);
            setEditingAnnotationSelection(undefined);
          }}
          onSave={({ color, note }) => {
            return createAnnotationsForSelection(source, {
              pageUrl: location.href,
              range: editingAnnotationSelection.range,
              ...(editingAnnotationSelection.segments?.length
                ? { segments: editingAnnotationSelection.segments }
                : {}),
              color,
              ...(note === undefined ? {} : { note }),
            })
              .then((created) => {
                setAnnotations((current) => [...current, ...created]);
                setSiteAnnotations((current) => [...current, ...created]);
                annotationOperationMarker.current?.clear();
                annotationOperationMarker.current = undefined;
                setEditingAnnotation(false);
                setEditingAnnotationSelection(undefined);
              })
              .catch((error: unknown) =>
                pushPageToast("error", visibleError(error, "批注保存失败，请重新选择文本后重试")),
              )
              .finally(() => {
                annotationOperationMarker.current?.clear();
                annotationOperationMarker.current = undefined;
              });
          }}
        />
      ) : null}
      {editingPageAnnotation ? (
        <AnnotationEditor
          key={editingPageAnnotation.record.id}
          text={editingPageAnnotation.text}
          position={editingPageAnnotation.position}
          initialColor={
            editingPageAnnotation.record.presentation.color === "auto"
              ? "yellow"
              : editingPageAnnotation.record.presentation.color
          }
          initialNote={editingPageAnnotation.note}
          requireNote
          onCancel={() => setEditingPageAnnotation(undefined)}
          onSave={({ color, note }) => {
            const current = editingPageAnnotation.record;
            const nextNote = note?.trim();
            if (!nextNote) {
              pushPageToast("warning", "注释内容不能为空");
              return;
            }
            const sections = [...(current.content?.sections ?? [])];
            const namedNoteIndex = sections.findIndex((section) =>
              /^(注释|note)$/i.test(section.title ?? ""),
            );
            const noteIndex =
              namedNoteIndex >= 0
                ? namedNoteIndex
                : current.purpose === "note" || current.presentation.style === "note"
                  ? 0
                  : -1;
            const nextSection = { title: "注释", markdown: nextNote };
            if (noteIndex >= 0 && noteIndex < sections.length) sections[noteIndex] = nextSection;
            else sections.push(nextSection);
            return source
              .updatePageAnnotation(current, {
                presentation: {
                  ...current.presentation,
                  style: "note",
                  color: color === "red" ? "auto" : color,
                },
                content: { ...(current.content ?? {}), sections },
                purpose: "note",
              })
              .then((updatedPageAnnotation) => {
                const updated = pageAnnotationForManager(updatedPageAnnotation);
                if (!updated) throw new Error("标注目标类型不支持此操作");
                if (normalizePageKey(window.location.href) !== current.pageKey) return;
                setAnnotations((records) => [
                  ...records.filter((record) => record.id !== updated.id),
                  updated,
                ]);
                setSiteAnnotations((records) => [
                  ...records.filter((record) => record.id !== updated.id),
                  updated,
                ]);
                setEditingPageAnnotation((active) =>
                  active?.record.id === current.id ? undefined : active,
                );
              })
              .catch((error: unknown) => {
                if (normalizePageKey(window.location.href) !== current.pageKey) return;
                pushPageToast("error", visibleError(error, "注释已被更新，请重新打开后重试"));
              });
          }}
        />
      ) : null}
      {translationCard ? (
        <TranslationCard
          {...(translationCard.kind === undefined ? {} : { kind: translationCard.kind })}
          selectedText={translationCard.selectedText}
          position={translationCard.position}
          {...(translationCard.size === undefined ? {} : { size: translationCard.size })}
          {...(translationCard.range === undefined ? {} : { anchorRange: translationCard.range })}
          loading={translationCard.mode === "loading"}
          {...(translationCard.response === undefined ? {} : { result: translationCard.response })}
          {...(translationCard.readingAid === undefined
            ? {}
            : { readingAid: translationCard.readingAid })}
          {...(translationCard.error === undefined ? {} : { error: translationCard.error })}
          {...(translationCard.researchAnchorId
            ? { onRetry: () => retryTranslation(translationCard) }
            : translationCard.mode === "error"
              ? {
                  onRetry: () =>
                    completeTranslation(
                      translationCard.kind === "explanation"
                        ? {
                            kind: "explain",
                            text: translationCard.selectedText,
                            pageUrl: location.href,
                          }
                        : {
                            kind: "translate",
                            text: translationCard.selectedText,
                            targetLanguage: "zh-CN",
                            pageUrl: location.href,
                          },
                      { ...translationCard, cancelable: source.completeStreaming !== undefined },
                    ),
                }
              : {})}
          {...(translationCard.cancelable
            ? { onCancel: () => cancelTranslationTask(translationCard.taskId) }
            : {})}
          onPositionChange={(position) =>
            setTranslationCard((current) => (current ? { ...current, position } : current))
          }
          onSizeChange={(size) =>
            setTranslationCard((current) => (current ? { ...current, size } : current))
          }
          onPromote={(response) => {
            const label =
              translationCard.kind === "explanation" ||
              isChineseSelection(translationCard.selectedText)
                ? "解释结果"
                : "翻译结果";
            openSurface();
            sendMessage(
              `继续讨论以下选中文本和${label}：\n\n选中文本：${translationCard.selectedText}\n\n${label}：\n${response}`,
              true,
            );
            closeTranslationCard();
          }}
          speechPlayback={canReadSelection ? speechPlayback : undefined}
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
          onClose={closeTranslationCard}
        />
      ) : null}
      {visibleInlineAgent ? (
        <InlineAgentCard
          key={visibleInlineAgent.conversationId}
          onLoadArtifact={loadArtifactPreview}
          onPreviewArtifact={(id) => {
            void loadArtifactPreview(id)
              .then(setPreviewArtifact)
              .catch(() => pushPageToast("error", "无法预览附件"));
          }}
          onDownloadArtifact={(id) => {
            void loadArtifactPreview(id)
              .then(downloadArtifactFile)
              .catch(() => pushPageToast("error", "无法下载附件"));
          }}
          {...visibleInlineAgent}
          {...(visibleInlineAgent === inlineAgent && visibleInlineAgent.range
            ? { anchorRange: visibleInlineAgent.range }
            : {})}
          {...(visibleInlineAgent.session?.messages === undefined
            ? {}
            : { messages: visibleInlineAgent.session.messages })}
          {...(visibleInlineAgent.queueError === undefined
            ? {}
            : { error: visibleInlineAgent.queueError })}
          queuedInstructions={visibleInlineAgent.queuedInstructions ?? []}
          pendingApproval={inlinePendingApproval}
          approvalError={inlineApprovalError}
          draftController={draftController}
          {...(visibleInlineAgent.size === undefined ? {} : { size: visibleInlineAgent.size })}
          onPositionChange={(position) =>
            setInlineAgent((current) =>
              current ? clampResearchCard({ ...current, position }, INLINE_CARD_DEFAULTS) : current,
            )
          }
          onSizeChange={(size) =>
            setInlineAgent((current) => (current ? { ...current, size } : current))
          }
          {...(visibleInlineAgent.anchor &&
          !visibleInlineAgent.researchAnchorId &&
          (!visibleInlineAgent.session || visibleInlineAgent.session.run.status === "created") &&
          browserAgentSource
            ? { onSaveDraft: () => saveInlineDraft(visibleInlineAgent) }
            : {})}
          onAsk={(draft) =>
            completeInline(
              {
                kind: "ask",
                text: visibleInlineAgent.selectedText,
                draft,
                pageUrl: location.href,
              },
              visibleInlineAgent,
            )
          }
          onUserInputChange={(updated) => {
            upsertSnapshot(updated);
            setInlineAgent((current) =>
              current?.session?.conversation.id === updated.conversation.id
                ? inlineStateFromSnapshot(current, updated)
                : current,
            );
            if (
              selectedRunId.current === session?.run.id &&
              session?.conversation.id === updated.conversation.id
            )
              selectSnapshot(updated);
          }}
          onToggleMessageCollapsed={
            visibleInlineAgent.session && browserAgentSource
              ? (message, collapsed) => {
                  const runId = visibleInlineAgent.session?.run.id;
                  const conversationId = visibleInlineAgent.session?.conversation.id;
                  if (!runId || !conversationId) return false;
                  return browserAgentSource
                    .setMessageCollapsed(runId, message.id, collapsed)
                    .then((updated) => {
                      upsertSnapshot(updated);
                      if (selectedRunId.current === runId) selectSnapshot(updated);
                      setInlineAgent((current) =>
                        current?.session?.conversation.id === conversationId
                          ? inlineStateFromSnapshot(current, updated)
                          : current,
                      );
                      return true;
                    })
                    .catch((error: unknown) => {
                      setInlineAgent((current) =>
                        current?.session?.conversation.id === conversationId
                          ? {
                              ...current,
                              queueError: visibleError(error, "无法保存消息展开状态"),
                            }
                          : current,
                      );
                      return false;
                    });
                }
              : undefined
          }
          onSteer={
            visibleInlineAgent.session && browserAgentSource
              ? async (message) => {
                  const runId = visibleInlineAgent.session?.run.id;
                  if (!runId) return false;
                  try {
                    const accepted = await browserAgentSource.steer(runId, message);
                    if (accepted === false) throw new Error("任务已结束");
                    pushPageToast("info", "已插话，下一步生效", { key: "steer", durationMs: 3000 });
                    return true;
                  } catch {
                    pushPageToast("error", "插话失败：任务已结束", {
                      key: "steer",
                      action: {
                        label: "改为发送",
                        onClick: () => {
                          void draftController
                            .prepareSubmission(visibleInlineAgent.session!.conversation.id, message)
                            .then(({ draft }) =>
                              completeInline(
                                {
                                  kind: "ask",
                                  text: visibleInlineAgent.selectedText,
                                  draft,
                                  pageUrl: location.href,
                                },
                                visibleInlineAgent,
                              ),
                            );
                        },
                      },
                    });
                    return false;
                  }
                }
              : undefined
          }
          onAutoSteerPrompt={
            visibleInlineAgent.session && browserAgentSource
              ? (command) => handleAutoSteerPrompt(command, visibleInlineAgent.session?.run.id)
              : undefined
          }
          permission={
            permissionFor(visibleInlineAgent.session) ??
            (browserAgentSource?.setConversationPermission
              ? {
                  mode: defaultConversationMode,
                  effectiveMode: defaultConversationMode ?? inheritedExecutionMode,
                  onChange: async (mode) => {
                    const id = visibleInlineAgent.conversationId;
                    const draft = await browserAgentSource.create(id);
                    upsertSnapshot(draft);
                    setInlineAgent((active) =>
                      active?.conversationId === id
                        ? inlineStateFromSnapshot(active, draft)
                        : active,
                    );
                    await changeConversationPermission(draft.run.id, mode);
                  },
                }
              : undefined)
          }
          onModel={
            visibleInlineAgent.session && browserAgentSource
              ? (command) => handleModel(command, visibleInlineAgent.session?.run.id)
              : undefined
          }
          onCompact={
            visibleInlineAgent.session && browserAgentSource
              ? async (mode = "normal") => {
                  const runId = visibleInlineAgent.session?.run.id;
                  if (!runId) return;
                  // Failures propagate to the card's shared compaction feedback.
                  const compacted = await browserAgentSource.compact(runId, mode);
                  applyConversationCommand(runId, compacted);
                }
              : undefined
          }
          onNewConversation={
            browserAgentSource
              ? () => {
                  const viewVersion = inlineViewVersion.current;
                  const conversationId = visibleInlineAgent.conversationId;
                  openSurface();
                  void browserAgentSource
                    .create()
                    .then((created) => {
                      upsertSnapshot(created);
                      if (inlineViewVersion.current !== viewVersion) return;
                      selectSnapshot(created);
                      closeInlineAgent();
                    })
                    .catch((error: unknown) =>
                      setInlineAgent((current) =>
                        inlineViewVersion.current === viewVersion &&
                        current?.conversationId === conversationId
                          ? { ...current, queueError: visibleError(error, "无法新建会话") }
                          : current,
                      ),
                    );
                }
              : undefined
          }
          onEdit={
            visibleInlineAgent.session && browserAgentSource
              ? (message, content) => {
                  const runId = visibleInlineAgent.session?.run.id;
                  const conversationId = visibleInlineAgent.session?.conversation.id;
                  if (!runId || !conversationId) return false;
                  return browserAgentSource
                    .restart(runId, message.id, { action: "edit", prompt: content })
                    .then((restarted) => {
                      upsertSnapshot(restarted);
                      setInlineAgent((current) =>
                        current?.session?.conversation.id === conversationId
                          ? withoutInlineQueueError(inlineStateFromSnapshot(current, restarted))
                          : current,
                      );
                      return true;
                    })
                    .catch((error: unknown) => {
                      setInlineAgent((current) =>
                        current?.session?.conversation.id === conversationId
                          ? {
                              ...current,
                              queueError: visibleError(error, "无法编辑并重新生成 Inline 消息"),
                            }
                          : current,
                      );
                      return false;
                    });
                }
              : undefined
          }
          onRegenerate={
            visibleInlineAgent.session && browserAgentSource
              ? (message) => {
                  const runId = visibleInlineAgent.session?.run.id;
                  const conversationId = visibleInlineAgent.session?.conversation.id;
                  if (!runId || !conversationId) return false;
                  return browserAgentSource
                    .restart(runId, message.id, { action: "regenerate" })
                    .then((restarted) => {
                      upsertSnapshot(restarted);
                      setInlineAgent((current) =>
                        current?.session?.conversation.id === conversationId
                          ? withoutInlineQueueError(inlineStateFromSnapshot(current, restarted))
                          : current,
                      );
                      return true;
                    })
                    .catch((error: unknown) => {
                      setInlineAgent((current) =>
                        current?.session?.conversation.id === conversationId
                          ? {
                              ...current,
                              queueError: visibleError(error, "无法重新生成 Inline 回复"),
                            }
                          : current,
                      );
                      return false;
                    });
                }
              : undefined
          }
          onResolveApproval={
            visibleInlineAgent.session && browserAgentSource?.resolveApproval
              ? (decision) => {
                  const runId = visibleInlineAgent.session?.run.id;
                  if (!runId) return;
                  setInlineApprovalError(undefined);
                  void browserAgentSource
                    .resolveApproval?.(
                      runId,
                      decision,
                      inlinePendingApproval ? { callId: inlinePendingApproval.id } : undefined,
                    )
                    .then(async () => {
                      setInlinePendingApproval(undefined);
                      const updated = await browserAgentSource.get(runId);
                      if (!updated) return;
                      upsertSnapshot(updated);
                      setInlineAgent((current) =>
                        current?.session?.run.id === runId
                          ? inlineStateFromSnapshot(current, updated)
                          : current,
                      );
                    })
                    .catch((error: unknown) =>
                      setInlineApprovalError(visibleError(error, "无法处理此操作")),
                    );
                }
              : undefined
          }
          onPromote={(response) => {
            openSurface();
            if (visibleInlineAgent.session) {
              rememberSelection(visibleInlineAgent.session);
              upsertSnapshot(visibleInlineAgent.session);
              closeInlineAgent();
              return;
            }
            sendMessage(
              `继续讨论以下选中文本和研究结果：\n\n选中文本：${visibleInlineAgent.selectedText}\n\n研究结果：${response}`,
              true,
            );
            closeInlineAgent();
          }}
          onSteerQueued={
            inlineQueueActions
              ? (instructionId) => inlineQueueActions.steer(instructionId)
              : undefined
          }
          onUpdateQueued={
            inlineQueueActions
              ? (instructionId, content, researchMode) =>
                  inlineQueueActions.update(instructionId, content, researchMode)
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
            visibleInlineAgent.session && browserAgentSource
              ? () => {
                  const runId = visibleInlineAgent.session?.run.id;
                  if (!runId) return;
                  setRunStopping(runId, true);
                  void browserAgentSource
                    .stop(runId)
                    .catch((error: unknown) => {
                      if (stopAlreadyFinished(error)) return;
                      setInlineAgent((current) =>
                        current
                          ? {
                              ...current,
                              mode: "answer",
                              response: visibleError(error, "无法停止 Inline Agent"),
                            }
                          : current,
                      );
                    })
                    .finally(() => setRunStopping(runId, false));
                }
              : undefined
          }
          stopping={
            visibleInlineAgent.session
              ? stoppingRunIds.has(visibleInlineAgent.session.run.id)
              : false
          }
          speechPlayback={canReadSelection ? speechPlayback : undefined}
          overlapCandidates={liveOverlapCandidates}
          activeOverlapId={visibleInlineAgent.researchAnchorId}
          onSelectOverlap={(candidate) =>
            selectOverlapCandidate(
              candidate,
              liveOverlapCandidates,
              visibleInlineAgent.position.x,
              visibleInlineAgent.position.y,
            )
          }
          onClose={closeInlineAgent}
        />
      ) : null}
      {managingAnnotationId ? (
        <AnnotationManager
          annotations={
            managingAnnotationCandidates.length > 0
              ? managingAnnotationCandidates
              : siteAnnotations.filter(({ id }) => id === managingAnnotationId)
          }
          initialAnnotationId={managingAnnotationId}
          onUpdate={(id, input) => {
            void source
              .updateAnnotation(id, input, window.location.href)
              .then((updated) => {
                setAnnotations((current) =>
                  current.map((annotation) => (annotation.id === id ? updated : annotation)),
                );
                setSiteAnnotations((current) =>
                  current.map((annotation) => (annotation.id === id ? updated : annotation)),
                );
                setManagingAnnotationCandidates((current) =>
                  current.map((annotation) => (annotation.id === id ? updated : annotation)),
                );
              })
              .catch((error: unknown) => setAgentError(visibleError(error, "无法更新这条批注")));
          }}
          onDelete={(id) => {
            void source
              .deleteAnnotation(id, window.location.href)
              .then(() => {
                setAnnotations((current) => current.filter((annotation) => annotation.id !== id));
                setSiteAnnotations((current) =>
                  current.filter((annotation) => annotation.id !== id),
                );
                setManagingAnnotationCandidates((current) =>
                  current.filter((annotation) => annotation.id !== id),
                );
                setManagingAnnotationId(undefined);
              })
              .catch((error: unknown) => setAgentError(visibleError(error, "无法删除这条批注")));
          }}
          onClose={() => {
            setManagingAnnotationId(undefined);
            setManagingAnnotationCandidates([]);
          }}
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
          actionBusy={captureActionBusy}
          onCancel={closeRegionCapture}
          onCopy={(region) =>
            runCaptureAction(region, async (file) => {
              await browserCaptureSource?.copy(file);
              closeRegionCapture();
              pushPageToast("success", "截图已复制到剪贴板");
            })
          }
          onDownload={(region) =>
            runCaptureAction(region, (file) => {
              browserCaptureSource?.download(file);
              closeRegionCapture();
              pushPageToast("success", "截图已下载");
            })
          }
          onAttach={(region) =>
            runCaptureAction(region, async (file) => {
              if (!inlineAgent) openSurface();
              const conversationId =
                inlineAgent?.conversationId ?? session?.conversation.id ?? newConversationId;
              const view = await draftController.addFiles(conversationId, [file]);
              if (view.attachmentWarnings?.length) {
                throw new Error(view.attachmentWarnings.join("；"));
              }
              closeRegionCapture();
              pushPageToast(
                "success",
                inlineAgent ? "截图已加入 Inline 待发送附件" : "截图已加入主 Agent 待发送附件",
              );
            })
          }
        />
      ) : null}
      {pageDismissTrigger ? (
        <PageDismissConfirmation
          trigger={pageDismissTrigger}
          onCancel={() => setPageDismissTrigger(null)}
          onConfirm={() => {
            pageUiState.dismiss();
            setPageDismissTrigger(null);
            setExpandedForApproval(false);
            setOpen(false);
            selectionRef.current = undefined;
            recentSelection.current = undefined;
            setSelection(undefined);
            annotationOperationMarker.current?.clear();
            operationPointerSource?.clear();
            const active = deepActiveElement(document);
            if (active instanceof HTMLElement && rootRef.current?.contains(active)) active.blur();
          }}
        />
      ) : null}
      {toastPlacement !== "page-panel" ? toastViewport : null}
      <PageAgentFab
        position={launcher}
        status={launcherStatus}
        expanded={(uiMode === "full" || expandedForApproval) && open}
        hiddenTab={!pageVisible || (uiMode === "mini" && miniHudOpen)}
        holdReady={fabHoldReady}
        onToggle={togglePanel}
        onTools={openCustomTools}
        onPositionChange={saveLauncherPosition}
      />
    </div>
  );
}
