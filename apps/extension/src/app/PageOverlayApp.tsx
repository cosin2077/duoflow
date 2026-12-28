import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ShellCommandDetail, subscribeShellCommands } from "../content/shell-command-bus";
import type { OperationPointerSessionSource } from "../features/agent/operation-pointer-state";
import { type AgentSource, chromeAgentSource } from "../features/agent/source";
import { type ArtifactSource, chromeArtifactSource } from "../features/artifacts/source";
import { SpeechPlaybackButtons } from "../features/audio/SpeechPlaybackButtons";
import {
  type SpeechPlaybackStarter,
  useSpeechPlayback,
} from "../features/audio/use-speech-playback";
import { RegionCapture } from "../features/capture/RegionCapture";
import {
  chromeScreenshotCaptureSource,
  type ScreenshotCaptureSource,
} from "../features/capture/source";
import { PageAgentFab } from "../features/notifications/PageAgentFab";
import { ToastViewport } from "../features/notifications/page-toasts";
import { AnnotationManager } from "../features/research/AnnotationManager";
import { AnnotationEditor } from "../features/research/annotation-editor";
import { positionResearchPopover } from "../features/research/floating-position";
import { ResearchAnchorIcons } from "../features/research/research-anchor-icons";
import { flashRange, revealTextInDocument } from "../features/research/reveal-text";
import { SelectionBar, SelectionToolbar } from "../features/research/selection-toolbar";
import { chromeResearchSource, type ResearchSource } from "../features/research/source";
import { TranslationCard } from "../features/research/TranslationCard";
import { resolveTextQuote } from "../features/research/text-quote";
import { chromePublicSettingsSource, type PublicSettingsSource } from "../features/settings/public";
import { chromeExtensionSource, type ExtensionSource } from "../features/shell/source";
import { useI18n } from "../platform/i18n/I18nContext";
import { type OpenSidePanelResult, requestOpenSidePanel } from "../platform/open-side-panel";
import { normalizeSelectionText, readHostPageSelection } from "../platform/page-selection";
import type { SidePanelIntent } from "../platform/side-panel-intent";
import { AlertDialog } from "../platform/ui/Dialog";
import { pageUiStateFor } from "../platform/ui/page-ui-state";
import sharedStyles from "../styles/overlay-shared.css?inline";
import {
  buildSelectionComposeIntent,
  launcherStateFromSummary,
  matchesShortcut,
} from "./overlay/overlay-helpers";
import { useOverlayResearch } from "./overlay/useOverlayResearch";
import { useOverlayShellState } from "./overlay/useOverlayShellState";
import { useRegionCapture } from "./overlay/useRegionCapture";
import { useResearchOverlap } from "./overlay/useResearchOverlap";
import { useSelectionAndHold } from "./overlay/useSelectionAndHold";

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

/**
 * Lean in-page overlay for the Side Panel-centric architecture.
 * Hosts ONLY in-page capabilities that require live DOM access:
 * 1. Minimal status FAB (opens native Side Panel synchronously)
 * 2. Selection toolbar, Translation/Explanation card, Highlights & Annotations, Hold-to-Explain
 * 3. Region Capture overlay (saves cropped PNG artifact and sends to Side Panel)
 * 4. Operation Pointer & lightweight page toasts
 */
/**
 * Explicitly recognize DuoFlow's own Server Console pages so we only suppress
 * the redundant floating page FAB there without affecting ordinary websites,
 * whole domains, or SidePanel / toolbar entrypoints.
 *
 * Requires BOTH:
 * 1. Exact origin match against the user's configured DuoFlow Server URL, and
 * 2. Confirmed DuoFlow Server Console page markers (`duoflow-console-app=server-console`,
 *    matching `duoflow-console-base` path prefix, and Console shell/boot DOM).
 */
export function isDuoFlowServerConsolePage(
  configuredServerOrigin?: string,
  doc: Document | undefined = typeof document === "undefined" ? undefined : document,
  pageLocation: Pick<Location, "origin" | "pathname"> | undefined = typeof location === "undefined"
    ? undefined
    : location,
): boolean {
  if (!doc || !configuredServerOrigin || !pageLocation) return false;
  if (pageLocation.origin !== configuredServerOrigin) return false;
  const appMeta = doc.querySelector<HTMLMetaElement>(
    'meta[name="duoflow-console-app"][content="server-console"]',
  );
  const baseMeta = doc.querySelector<HTMLMetaElement>('meta[name="duoflow-console-base"]');
  if (!appMeta || !baseMeta) return false;
  const rawBase = (baseMeta.getAttribute("content") ?? "").trim();
  if (!rawBase.startsWith("/")) return false;
  const base = rawBase.replace(/\/+$/u, "");
  const pathname = pageLocation.pathname || "/";
  if (base && pathname !== base && !pathname.startsWith(`${base}/`)) return false;
  return Boolean(
    doc.querySelector(
      "#df-toast-stack, #df-app, .df-shell, .df-layout, .df-boot, [data-duoflow-console='server-console']",
    ),
  );
}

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
  const [confirmDisableToolbarOpen, setConfirmDisableToolbarOpen] = useState(false);
  const pageUiState = useMemo(() => pageUiStateFor(document), []);
  const isPageHidden = useCallback(() => pageUiState.snapshot(), [pageUiState]);

  const shell = useOverlayShellState({
    agent,
    settings,
    extSource,
    operationPointerSource,
    openSidePanel,
  });

  const speechPlayback = useSpeechPlayback({
    enabled: shell.extensionEnabled,
    scope: typeof location === "undefined" ? "page" : location.href,
    start: ttsSource,
  });

  const captureCtrl = useRegionCapture({
    rootRef,
    capture,
    artifacts,
    isPageHidden,
    screenshotMode: shell.shortcuts.screenshotMode,
    pushPageToast: shell.pushPageToast,
    triggerOpenSidePanel: shell.triggerOpenSidePanel,
  });

  const researchCtrl = useOverlayResearch({
    extensionEnabled: shell.extensionEnabled,
    research,
    shortcuts: shell.shortcuts,
    speechPlayback,
    pushPageToast: shell.pushPageToast,
    triggerOpenSidePanel: shell.triggerOpenSidePanel,
  });

  const overlapCtrl = useResearchOverlap({
    researchAnchors: researchCtrl.researchAnchors,
    setResearchAnchors: researchCtrl.setResearchAnchors,
    setTranslationCard: researchCtrl.setTranslationCard,
    overlapCandidates: researchCtrl.overlapCandidates,
    setOverlapCandidates: researchCtrl.setOverlapCandidates,
    dismissOtherReadingCards: researchCtrl.dismissOtherReadingCards,
    openSavedReadingAnchor: researchCtrl.openSavedReadingAnchor,
    revealResearchAnchorById: researchCtrl.revealResearchAnchorById,
    refreshResearchData: researchCtrl.refreshResearchData,
  });

  const selectionCtrl = useSelectionAndHold({
    extensionEnabled: shell.extensionEnabled,
    selectionToolbarEnabled: shell.selectionToolbarEnabled,
    holdToExplainEnabled: shell.holdToExplainEnabled,
    hostSelectionBySite: shell.shortcuts.hostSelectionBySite,
    captureActiveRef: captureCtrl.captureActiveRef,
    hasBlockingModal: Boolean(
      researchCtrl.editingAnnotation ||
        researchCtrl.managingAnnotationId ||
        captureCtrl.captureFrame ||
        confirmDisableToolbarOpen,
    ),
    runTranslation: researchCtrl.runTranslation,
  });

  // Shell commands from background / Side Panel.
  useEffect(() => {
    return subscribeShellCommands((detail: ShellCommandDetail) => {
      if (isPageHidden()) return;
      if (detail.type === "duoflow.shell.notify") {
        shell.pushPageToast(detail.kind, detail.message);
        return;
      }
      if (detail.type === "duoflow.shell.open" || detail.type === "duoflow.shell.toggle") {
        void shell.triggerOpenSidePanel();
        return;
      }
      if (detail.type === "duoflow.shell.region-capture") {
        void captureCtrl.beginRegionCapture({
          captureId: detail.captureId,
          ...(detail.conversationId ? { conversationId: detail.conversationId } : {}),
        });
        return;
      }
      if (detail.type === "duoflow.shell.refresh-research") {
        void researchCtrl.refreshResearchData();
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
        const annotation = researchCtrl.annotations.find((item) => item.id === detail.sourceId);
        if (annotation && document.body) {
          const range = resolveTextQuote(annotation.anchor, document.body);
          if (range) flashRange(range);
          return;
        }
        const anchorRecord = researchCtrl.researchAnchors.find(
          (item) => item.id === detail.sourceId,
        );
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
        const { intent, stagedNotice } = buildSelectionComposeIntent({
          text: detail.selectionText,
          ...(matchesLive && live.prefix ? { prefix: live.prefix } : {}),
          ...(matchesLive && live.suffix ? { suffix: live.suffix } : {}),
        });
        void shell.triggerOpenSidePanel(intent, stagedNotice);
        return;
      }
      if (detail.type === "duoflow.shell.translate-selection") {
        researchCtrl.runTranslation({
          text: detail.selectionText,
          position: positionResearchPopover(
            { left: window.innerWidth / 2 - 120, top: 80, bottom: 100, width: 240 },
            window.innerWidth,
          ),
        });
      }
    });
  }, [
    captureCtrl.beginRegionCapture,
    isPageHidden,
    researchCtrl.annotations,
    researchCtrl.refreshResearchData,
    researchCtrl.researchAnchors,
    researchCtrl.runTranslation,
    shell.pushPageToast,
    shell.triggerOpenSidePanel,
  ]);

  // Keyboard shortcuts for region capture & selection actions.
  useEffect(() => {
    if (!shell.extensionEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const isTextEntry = event
        .composedPath()
        .some(
          (target) =>
            target instanceof HTMLElement &&
            (target.isContentEditable || target.matches("input, textarea, select")),
        );
      if (!isTextEntry && matchesShortcut(event, shell.shortcuts.panel)) {
        event.preventDefault();
        void shell.triggerOpenSidePanel();
        return;
      }
      if (!isTextEntry && matchesShortcut(event, shell.shortcuts.screenshot)) {
        event.preventDefault();
        void captureCtrl.beginRegionCapture();
        return;
      }
      const current = selectionCtrl.selectionRef.current;
      if (!current) return;
      if (matchesShortcut(event, shell.shortcuts.translate)) {
        event.preventDefault();
        selectionCtrl.dismissSelection();
        researchCtrl.runTranslation({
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
    captureCtrl.beginRegionCapture,
    researchCtrl.runTranslation,
    selectionCtrl.dismissSelection,
    selectionCtrl.selectionRef,
    shell.extensionEnabled,
    shell.shortcuts.panel,
    shell.shortcuts.screenshot,
    shell.shortcuts.translate,
    shell.triggerOpenSidePanel,
  ]);

  if (!shell.extensionEnabled) return null;

  const launcherStatus = launcherStateFromSummary(shell.statusSummary, t);
  const { selection, selectionSpeech } = selectionCtrl;
  const { editingAnnotation, translationCard, managingAnnotationId } = researchCtrl;
  const hasBlockingOverlayModal =
    confirmDisableToolbarOpen ||
    Boolean(editingAnnotation || managingAnnotationId || captureCtrl.captureFrame);
  const suppressFabOnConsole = isDuoFlowServerConsolePage(shell.configuredServerOrigin);

  return (
    <div ref={rootRef} className="wa-root wa-page-overlay-root" data-duoflow-owned="">
      <style>{sharedStyles}</style>

      {selection ? (
        <SelectionToolbar
          text={selection.text}
          position={selection.toolbarPosition}
          range={selection.range}
          offset={shell.selectionToolbarOffset}
          suspended={hasBlockingOverlayModal}
          speakEnabled
          onHighlight={() => {
            void researchCtrl.handleSelectedHighlight(selection, selectionCtrl.dismissSelection);
          }}
          onAnnotate={() => {
            const current = selection;
            selectionCtrl.dismissSelection();
            researchCtrl.dismissOtherReadingCards("annotation");
            researchCtrl.setEditingAnnotation(current);
          }}
          onTranslate={() => {
            const current = selection;
            selectionCtrl.dismissSelection();
            researchCtrl.runTranslation({
              text: current.text,
              anchor: current.anchor,
              range: current.range,
              position: current.position,
            });
          }}
          onAsk={() => {
            const current = selection;
            selectionCtrl.dismissSelection();
            const prefix = current.anchor.prefix.trim()
              ? current.anchor.prefix.replace(/\s+/gu, " ").trim().slice(-48)
              : undefined;
            const suffix = current.anchor.suffix.trim()
              ? current.anchor.suffix.replace(/\s+/gu, " ").trim().slice(0, 48)
              : undefined;
            const { intent, stagedNotice } = buildSelectionComposeIntent({
              text: current.text,
              prefix,
              suffix,
            });
            void shell.triggerOpenSidePanel(intent, stagedNotice);
          }}
          onSpeak={() => {
            const next = {
              id: `selection:${Date.now()}`,
              text: selection.text,
              position: selection.toolbarPosition,
              range: selection.range,
            };
            selectionCtrl.dismissSelection();
            selectionCtrl.setSelectionSpeech(next);
            speechPlayback.toggle(next.id, next.text);
          }}
          onDismiss={selectionCtrl.dismissSelection}
          onOffsetChange={shell.saveSelectionToolbarOffset}
          onRequestDisable={() => {
            selectionCtrl.dismissSelection();
            setConfirmDisableToolbarOpen(true);
          }}
        />
      ) : null}

      <AlertDialog
        open={confirmDisableToolbarOpen}
        title={t("selection.disableConfirmTitle")}
        description={t("selection.disableConfirmDesc")}
        confirmLabel={t("selection.disableConfirmAction")}
        cancelLabel={t("selection.disableConfirmCancel")}
        tone="primary"
        onCancel={() => setConfirmDisableToolbarOpen(false)}
        onConfirm={() => {
          setConfirmDisableToolbarOpen(false);
          void shell.disableSelectionToolbar().then((saved) => {
            shell.pushPageToast(
              saved ? "info" : "error",
              saved ? t("selection.disabledToast") : t("selection.disableFailedToast"),
              "selection-toolbar-toggle",
            );
          });
        }}
      />

      {selectionSpeech && speechPlayback.state?.id === selectionSpeech.id ? (
        <SelectionBar
          ariaLabel="选区朗读"
          className="wa-selection-speech"
          focusPrimary
          suspended={hasBlockingOverlayModal}
          position={selectionSpeech.position}
          range={selectionSpeech.range}
          offset={shell.selectionToolbarOffset}
          onDismiss={() => {
            speechPlayback.stop();
            selectionCtrl.setSelectionSpeech(undefined);
          }}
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
              selectionCtrl.setSelectionSpeech(undefined);
            }}
          />
        </SelectionBar>
      ) : null}

      {editingAnnotation ? (
        <AnnotationEditor
          text={editingAnnotation.text}
          position={editingAnnotation.position}
          anchorRange={editingAnnotation.range}
          initialColor={shell.shortcuts.noteColor}
          requireNote
          onSave={(input) => researchCtrl.handleSaveAnnotation(editingAnnotation, input)}
          onCancel={() => researchCtrl.setEditingAnnotation(undefined)}
        />
      ) : null}

      {translationCard ? (
        <TranslationCard
          kind={translationCard.kind}
          selectedText={translationCard.selectedText}
          {...(translationCard.targetLanguage !== undefined
            ? { targetLanguage: translationCard.targetLanguage }
            : {})}
          onChangeTargetLanguage={(nextLanguage) => {
            const current = translationCard;
            researchCtrl.runTranslation({
              text: current.selectedText,
              kind: "translation",
              targetLanguage: nextLanguage,
              position: current.position,
              ...(current.anchor ? { anchor: current.anchor } : {}),
              ...(current.range ? { range: current.range } : {}),
              ...(current.researchAnchorId ? { researchAnchorId: current.researchAnchorId } : {}),
              ...(current.requestId ? { replaceRequestId: current.requestId } : {}),
              bypassCache: true,
            });
          }}
          {...(translationCard.result !== undefined ? { result: translationCard.result } : {})}
          {...(translationCard.readingAid !== undefined
            ? { readingAid: translationCard.readingAid }
            : {})}
          {...(translationCard.error !== undefined ? { error: translationCard.error } : {})}
          loading={translationCard.loading}
          {...(translationCard.startedAt !== undefined
            ? { startedAt: translationCard.startedAt }
            : {})}
          position={translationCard.position}
          speechPlayback={speechPlayback}
          overlapCandidates={overlapCtrl.liveOverlapCandidates}
          activeOverlapId={translationCard.researchAnchorId}
          onSelectOverlap={(candidate) =>
            overlapCtrl.selectOverlapCandidate(
              candidate,
              overlapCtrl.liveOverlapCandidates,
              translationCard.position.x,
              translationCard.position.y,
            )
          }
          {...(extSource?.openSettings
            ? {
                onOpenModelSettings: () => {
                  void extSource.openSettings({ focus: "model" }).catch(() => undefined);
                },
              }
            : {})}
          {...(translationCard.size !== undefined ? { size: translationCard.size } : {})}
          {...(translationCard.range !== undefined ? { anchorRange: translationCard.range } : {})}
          onClose={researchCtrl.closeTranslationCard}
          onCancel={researchCtrl.handleCancelTranslation}
          onRetry={() => {
            const current = translationCard;
            researchCtrl.runTranslation({
              text: current.selectedText,
              kind: current.kind,
              ...(current.targetLanguage ? { targetLanguage: current.targetLanguage } : {}),
              position: current.position,
              ...(current.anchor ? { anchor: current.anchor } : {}),
              ...(current.range ? { range: current.range } : {}),
              ...(current.researchAnchorId ? { researchAnchorId: current.researchAnchorId } : {}),
              ...(current.requestId ? { replaceRequestId: current.requestId } : {}),
              bypassCache: true,
            });
          }}
          {...(translationCard.researchAnchorId
            ? {
                onDelete: () => {
                  if (translationCard.researchAnchorId) {
                    researchCtrl.handleDeleteTranslationAnchor(translationCard.researchAnchorId);
                  }
                },
              }
            : {})}
          onPromote={(resultText) =>
            researchCtrl.handlePromoteTranslation(translationCard, resultText)
          }
          onPositionChange={(position) =>
            researchCtrl.setTranslationCard((current) =>
              current ? { ...current, position } : undefined,
            )
          }
          onSizeChange={(size) =>
            researchCtrl.setTranslationCard((current) =>
              current ? { ...current, size } : undefined,
            )
          }
        />
      ) : null}

      <ResearchAnchorIcons
        records={researchCtrl.researchAnchors.filter((item) => item.kind !== "agent")}
        openAnchorIds={researchCtrl.openResearchAnchorIds}
        hideIcons={
          shell.pageViewportWidth < 520 &&
          Boolean(translationCard || editingAnnotation || managingAnnotationId)
        }
        onOpen={(record, pos) => researchCtrl.openSavedReadingAnchor(record, pos.x, pos.y)}
        onDelete={async () => false}
      />

      {managingAnnotationId ? (
        <AnnotationManager
          annotations={
            researchCtrl.managingAnnotationCandidates.length > 0
              ? researchCtrl.managingAnnotationCandidates
              : researchCtrl.annotations
          }
          initialAnnotationId={managingAnnotationId}
          onUpdate={researchCtrl.handleUpdateAnnotation}
          onDelete={researchCtrl.handleDeleteAnnotation}
          onClose={researchCtrl.handleCloseAnnotationManager}
        />
      ) : null}

      {captureCtrl.captureFrame ? (
        <RegionCapture
          frame={captureCtrl.captureFrame}
          actionBusy={captureCtrl.captureBusy}
          onCancel={captureCtrl.closeRegionCapture}
          onCopy={captureCtrl.handleCaptureCopy}
          onDownload={captureCtrl.handleCaptureDownload}
          onAttach={captureCtrl.handleCaptureAttach}
        />
      ) : null}

      <ToastViewport
        toasts={shell.toasts}
        placement="page"
        onDismiss={shell.dismissPageToast}
        onClear={shell.clearPageToasts}
      />

      {shell.fabEnabled && !suppressFabOnConsole ? (
        <PageAgentFab
          position={shell.launcher}
          status={launcherStatus}
          expanded={false}
          hiddenTab={false}
          holdReady={selectionCtrl.holdArmed}
          onToggle={() => {
            const intent: SidePanelIntent | undefined = shell.statusSummary?.attentionRunId
              ? { view: "chat", action: "focus_run", runId: shell.statusSummary.attentionRunId }
              : undefined;
            void shell.triggerOpenSidePanel(intent);
          }}
          onTools={() => {
            void extSource?.openSettings({ focus: "custom-tools" }).catch(() => undefined);
          }}
          onPositionChange={shell.saveLauncherPosition}
        />
      ) : null}
    </div>
  );
}
