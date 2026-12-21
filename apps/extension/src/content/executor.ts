import type { PageAnnotationRecord } from "@duoflow/contracts";
import type { LifecycleHookCommand, LifecycleHookManager } from "../features/agent/lifecycle-hooks";
import type {
  OperationPointerActivity,
  OperationPointerSessionSource,
} from "../features/agent/operation-pointer-state";
import type {
  PageAutomationCommand,
  PageAutomationManager,
} from "../features/agent/page-automation";
import type { NativeHttpSource } from "../features/page-control/native-http-observer";
import {
  type BatchActionsCommand,
  type ClickAtCommand,
  type ClickAtTargetResolution,
  type ClickCommand,
  ClickCommandSchema,
  type DragCommand,
  type DragPathCommand,
  type InputCommand,
  type PageCommand,
  PageCommandSchema,
  PageControlError,
  type PageSnapshot,
  type PointerEffect,
  type ResolveClickAtCommand,
} from "../features/page-control/types";
import { base64ByteLength, uploadFileSizeViolation } from "../features/page-control/upload-policy";
import {
  type PageAnnotationMutationHandler,
  type PageAnnotationRefreshHandler,
  PageAnnotationRenderer,
  type PageAnnotationRetryHandler,
  ResearchAnchorRenderer,
} from "../features/research/annotation-renderer";
import { createTextQuoteForText } from "../features/research/text-quote";
import { abortableDelay } from "../platform/async/abortable-delay";
import { pageUiStateFor } from "../platform/ui/page-ui-state";
import { preferredScrollBehavior } from "../platform/ui/reduced-motion";
import {
  type ActionCausalDelta,
  type CausalDeltaCapture,
  startCausalDeltaCapture,
} from "./action-causal-delta";
import { type CoachOverlay, createCoachOverlay } from "./coach-overlay";
import { waitForDocumentReady } from "./document-ready";
import {
  checkElement,
  clickElementAt,
  dragElement,
  hoverElement,
  inputElement,
  pressElementKey,
  selectElementOptions,
  uploadElementFiles,
} from "./dom-actions";
import {
  createDomSnapshot,
  type DomSnapshotOptions,
  type ElementFingerprint,
  elementFingerprint,
  findUniqueReboundElement,
  fingerprintsMatch,
} from "./dom-snapshot";
import { runBatchActions } from "./executor-batch";
import {
  abortError,
  asUploadInput,
  type BatchActionsOutcome,
  type ClickOutcome,
  clickTargetRisk,
  clickTargetStillMatches,
  commitTargetFacts,
  cookieEntries,
  deepElementFromPoint,
  EXCLUSIVE_PROMPT_GATED_COMMANDS,
  editableIframeTarget,
  elementDisplayLabel,
  elementText,
  elementTopViewportRect,
  FAILURE_MONITORED_COMMANDS,
  type FrameOperationPointerAction,
  hitDescription,
  isAcceptableElementHit,
  isClickableTargetReady,
  isCrossOriginIframe,
  isExtensionMutationTarget,
  isInputElementCrossRealm,
  isOwnedByDocumentTree,
  isTextAreaElementCrossRealm,
  isVisible,
  keyTargetRisk,
  mayNavigateCurrentTab,
  type NearbyInteractiveCandidate,
  notifyReadingAidChange,
  pageHtml,
  pageText,
  redactStorageValue,
  resolveUnobstructedHitPoint,
  storageEntries,
  textEditable,
  uploadAccepts,
  uploadInputName,
  WRITE_SUCCESS_COMMANDS,
} from "./executor-dom-helpers";
import {
  executeClickAt,
  executeDragPath,
  observeElementClickEffect,
  type PointerActionsHost,
  resolveClickAtTarget,
} from "./executor-pointer-actions";
import {
  computeVisionMasks,
  computeVisualMarks,
  findNearbyInteractiveCandidates as findNearbyInteractiveCandidatesHelper,
  type VisualGroundingHost,
} from "./executor-visual-grounding";
import { createHumanTakeoverGuard, type HumanTakeoverGuard } from "./human-takeover-guard";
import { observeMonitor } from "./monitor-observation";
import { MouseActivityTracker } from "./mouse-activity";
import { type NetworkObservation, NetworkObserver, NetworkReplayError } from "./network-observer";
import { type AgentOperationPointer, createAgentOperationPointer } from "./operation-pointer";
import { PageContentService } from "./page-content";
import { extractReadablePageContent } from "./page-export";
import { PageModificationRegistry, type RunUiTool } from "./page-modifications";
import { resolveUserPasswordTarget } from "./password-target";
import { fieldValue, isSensitiveField } from "./redaction";
import {
  closeAllSandboxVerifications,
  closeSandboxVerification,
  scrollSandboxVerification,
  verifyInSandbox,
} from "./sandbox-verifier";
import { createSkillRecordingController, type SkillRecordingController } from "./skill-recording";
import {
  createSkillRecordingBar,
  SKILL_RECORDING_FINISH_EVENT,
  type SkillRecordingBar,
  type SkillRecordingFinishDetail,
} from "./skill-recording-bar";

export {
  clickTargetRisk,
  commitTargetFacts,
  elementDisplayLabel,
  type FrameOperationPointerAction,
  keyTargetRisk,
};

export class ContentPageExecutor {
  private readonly lifetime = new AbortController();
  private revision = 0;
  private elements = new Map<number, Element>();
  private readonly snapshotHistory = new Map<
    number,
    {
      url: string;
      entries: Map<number, { element: Element; fingerprint: ElementFingerprint }>;
    }
  >();
  private readonly modifications: PageModificationRegistry;
  private readonly mouseActivity: MouseActivityTracker;
  private readonly network: NetworkObserver;
  private trajectoryObservers:
    | {
        network(entry: NetworkObservation): void;
        pointer(data: { kind: string; x: number; y: number }): void;
      }
    | undefined;
  private readonly researchAnchorRenderer = new ResearchAnchorRenderer();
  private readonly pageAnnotationRenderer: PageAnnotationRenderer;
  private readonly pageAnnotations = new Map<string, PageAnnotationRecord>();
  private pendingPageAnnotationReconcile:
    | { batchId: string; records: Map<string, PageAnnotationRecord> }
    | undefined;
  private readonly researchAnchors = new Map<
    string,
    Extract<PageCommand, { type: "renderReadingAid" }>["record"]
  >();
  private readonly coordinateTargetTokens = new WeakMap<
    Element,
    { actionTarget: Element; token: string }
  >();
  private readonly pageContent: PageContentService;
  private readonly pageResourceLeases = new Map<string, () => void>();
  private readonly pendingUploadTargets = new Map<
    string,
    { element: HTMLInputElement; expiresAt: number }
  >();
  private operationPointer: AgentOperationPointer | undefined;
  private operationPointerEnabled = true;
  private scrollGlideStep = 0;
  private operationPointerActivity: OperationPointerActivity = {
    phase: "idle",
    active: false,
  };
  private operationPointerActions: Parameters<OperationPointerSessionSource["update"]>[1] = {};
  private frameOperationPointerTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly relayFrameOperationPointer:
    | ((action: FrameOperationPointerAction) => void)
    | undefined;
  readonly operationPointerSource: OperationPointerSessionSource = (() => {
    const getDocumentId = () => this.documentId;
    return {
      get documentId() {
        return getDocumentId();
      },
      update: (activity, actions) => {
        this.operationPointerActivity = { ...activity };
        this.operationPointerActions = actions;
        if (activity.active) this.clearFrameOperationPointerTimer();
        this.operationPointer?.setAgentActivity(this.operationPointerActivity);
        if (activity.active) {
          this.getHumanTakeoverGuard()?.setActive(true);
        } else {
          this.humanTakeoverGuard?.setActive(false);
        }
      },
      clear: () => {
        this.operationPointerActions = {};
        this.operationPointerActivity = {
          phase: "idle",
          active: false,
        };
        this.operationPointer?.setAgentActivity(this.operationPointerActivity);
        this.humanTakeoverGuard?.setActive(false);
      },
    };
  })();
  private operationPointerPace: "normal" | "demo" = "normal";
  private humanTakeoverGuard: HumanTakeoverGuard | undefined;
  private coachOverlay: CoachOverlay | undefined;
  private skillRecording: SkillRecordingController | undefined;
  private skillRecordingBar: SkillRecordingBar | undefined;
  private skillRecordingConversationId: string | undefined;
  private lastVisualRegions = new Map<
    string,
    {
      id: string;
      label: string;
      x: number;
      y: number;
      width: number;
      height: number;
      markCount: number;
    }
  >();
  private lastVisualGroundingViewport:
    | { width: number; height: number; scrollY: number; capturedAt: number }
    | undefined;
  private readonly releasePageUi: () => void;

  constructor(
    private readonly document: Document,
    readonly documentId: string,
    runUiTool?: RunUiTool,
    private readonly pageAutomation?: PageAutomationManager,
    private readonly lifecycleHooks?: LifecycleHookManager,
    options: {
      nativeHttp?: NativeHttpSource;
      isPageNetworkHookEnabled?: () => boolean;
      retryPageAnnotation?: PageAnnotationRetryHandler;
      mutatePageAnnotations?: PageAnnotationMutationHandler;
      refreshPageAnnotation?: PageAnnotationRefreshHandler;
      relayFrameOperationPointer?: (action: FrameOperationPointerAction) => void;
    } = {},
  ) {
    this.relayFrameOperationPointer = options.relayFrameOperationPointer;
    this.pageAnnotationRenderer = new PageAnnotationRenderer(
      options.retryPageAnnotation
        ? async (record) => {
            const updated = await options.retryPageAnnotation?.(record);
            if (!updated) throw new PageControlError("NOT_FOUND", "重试未返回标注记录");
            this.pageAnnotations.set(updated.id, updated);
            return updated;
          }
        : undefined,
      document,
      true,
      options.mutatePageAnnotations,
      options.refreshPageAnnotation,
    );
    this.modifications = new PageModificationRegistry(document, runUiTool);
    this.mouseActivity = new MouseActivityTracker(document);
    this.network = new NetworkObserver(
      document.defaultView?.performance ?? performance,
      document.defaultView ?? window,
      document,
      options.nativeHttp,
      options.isPageNetworkHookEnabled,
    );
    this.pageContent = new PageContentService(document, documentId, (index) => this.resolve(index));
    this.releasePageUi = pageUiStateFor(document).subscribe(() => {
      if (!pageUiStateFor(document).snapshot()) return;
      this.operationPointer?.dispose();
      this.operationPointer = undefined;
    });
  }

  snapshot(options: DomSnapshotOptions = {}): PageSnapshot {
    const previousSnapshot = this.snapshotHistory.get(this.revision);
    const previousElements =
      previousSnapshot &&
      previousSnapshot.url === this.document.location.href &&
      this.elements.size > 0
        ? new Set(this.elements.values())
        : undefined;
    this.revision += 1;
    const result = createDomSnapshot(this.document, this.documentId, this.revision, {
      ...options,
      ...(previousElements ? { previousElements } : {}),
    });
    this.elements = result.elements;
    const entries = new Map<number, { element: Element; fingerprint: ElementFingerprint }>();
    for (const [idx, element] of result.elements.entries()) {
      entries.set(idx, { element, fingerprint: elementFingerprint(element) });
    }
    this.snapshotHistory.set(this.revision, {
      url: this.document.location.href,
      entries,
    });
    while (this.snapshotHistory.size > 4) {
      const oldest = this.snapshotHistory.keys().next().value;
      if (oldest === undefined) break;
      this.snapshotHistory.delete(oldest);
    }
    const observedJsonApis = this.network.summarizeObservedJsonApis(5);
    return observedJsonApis.length > 0 ? { ...result.snapshot, observedJsonApis } : result.snapshot;
  }

  dispose(): void {
    this.releasePageUi();
    this.lifetime.abort(new PageControlError("STALE_TARGET", "页面执行器已关闭"));
    closeAllSandboxVerifications(this.document);
    this.pageAutomation?.dispose("executor_dispose");
    this.lifecycleHooks?.dispose("executor_dispose");
    this.mouseActivity.dispose();
    this.network.dispose();
    this.researchAnchorRenderer.clear();
    this.pageAnnotationRenderer.dispose();
    this.pageAnnotations.clear();
    this.pendingPageAnnotationReconcile = undefined;
    this.researchAnchors.clear();
    for (const release of this.pageResourceLeases.values()) release();
    this.pageResourceLeases.clear();
    this.pendingUploadTargets.clear();
    this.pageContent.dispose();
    this.stopScriptObserver?.();
    this.stopScriptObserver = undefined;
    this.pendingClickDiff?.dispose();
    this.pendingClickDiff = undefined;
    this.clearFrameOperationPointerTimer();
    this.operationPointer?.dispose();
    this.operationPointer = undefined;
    this.humanTakeoverGuard?.dispose();
    this.humanTakeoverGuard = undefined;
    this.coachOverlay?.dispose();
    this.coachOverlay = undefined;
    this.skillRecordingBar?.dispose();
    this.skillRecordingBar = undefined;
    this.skillRecording?.dispose();
    this.skillRecording = undefined;
  }

  setPageAnnotationHighlightEngine(engine: "mark" | "highlight"): void {
    this.pageAnnotationRenderer.setHighlightEngine(engine);
  }

  setOperationPointerEnabled(enabled: boolean): void {
    this.operationPointerEnabled = enabled;
    if (!enabled) {
      this.clearFrameOperationPointerTimer();
      this.operationPointer?.dispose();
      this.operationPointer = undefined;
      return;
    }
    this.operationPointer?.setEnabled(true);
    this.operationPointer?.setAgentActivity(this.operationPointerActivity);
  }

  setOperationPointerPace(pace: "normal" | "demo"): void {
    this.operationPointerPace = pace === "demo" ? "demo" : "normal";
    this.operationPointer?.setPace(this.operationPointerPace);
  }

  initializeOperationPointer(): void {
    const pointer = this.getOperationPointer();
    pointer?.initialize();
  }

  showOperationPointerFromFrame(
    rect: FrameOperationPointerAction["rect"],
    action: string,
    point?: FrameOperationPointerAction["point"],
  ): boolean {
    const pointer = this.getOperationPointer();
    if (!pointer) return false;
    const parentRunExists = this.operationPointerActivity.runId !== undefined;
    const parentRunActive = parentRunExists && this.operationPointerActivity.active;
    pointer.setAgentActivity(
      parentRunExists
        ? this.operationPointerActivity
        : {
            phase: "tool",
            surface: "main",
            active: true,
          },
    );
    const shown = pointer.showForRect(rect, action, point);
    if (!shown || parentRunActive) return shown;
    this.clearFrameOperationPointerTimer();
    this.frameOperationPointerTimer = setTimeout(() => {
      this.frameOperationPointerTimer = undefined;
      if (this.operationPointer !== pointer) return;
      pointer.setAgentActivity(this.operationPointerActivity);
      pointer.hideNow();
    }, 4_000);
    return true;
  }

  private clearFrameOperationPointerTimer(): void {
    if (this.frameOperationPointerTimer === undefined) return;
    clearTimeout(this.frameOperationPointerTimer);
    this.frameOperationPointerTimer = undefined;
  }

  setTrajectoryObservers(observers: typeof this.trajectoryObservers): void {
    this.trajectoryObservers = observers;
    this.network.observe(observers?.network);
  }
  private getOperationPointer(): AgentOperationPointer | undefined {
    if (
      !this.operationPointerEnabled ||
      this.lifetime.signal.aborted ||
      pageUiStateFor(this.document).snapshot()
    )
      return undefined;
    if (this.operationPointer && !this.operationPointer.root.isConnected) {
      this.operationPointer.dispose();
      this.operationPointer = undefined;
    }
    if (this.operationPointer === undefined) {
      const options = { document: this.document, enabled: true } as const;
      this.operationPointer = createAgentOperationPointer({
        ...options,
        pace: this.operationPointerPace,
        onActivity: (data) => this.trajectoryObservers?.pointer(data),
        onHideCommit: () => this.operationPointerActions.hide?.() ?? Promise.resolve(false),
        ...(this.document.defaultView === null ? {} : { window: this.document.defaultView }),
      });
      this.operationPointer.setAgentActivity(this.operationPointerActivity);
    }
    return this.operationPointer;
  }

  private stopScriptObserver: (() => void) | undefined;
  private pendingClickDiff: CausalDeltaCapture | undefined;

  private startClickDiffObserver(targetElement?: Element): void {
    this.pendingClickDiff?.dispose();
    this.pendingClickDiff = undefined;
    if (this.document.visibilityState === "hidden") return;
    const capture = startCausalDeltaCapture(this.document, this.network, {
      targetElement,
      quietMs: 60,
      maxLifetimeMs: 5_000,
    });
    this.pendingClickDiff = {
      dispose: () => {
        capture.dispose();
        if (this.pendingClickDiff?.dispose === capture.dispose) {
          this.pendingClickDiff = undefined;
        }
      },
      collect: async (settleMs) => {
        try {
          return await capture.collect(settleMs);
        } finally {
          if (this.pendingClickDiff) {
            this.pendingClickDiff = undefined;
          }
        }
      },
    };
  }

  private finishScriptPointerObserver(action?: string): void {
    const finish = this.stopScriptObserver;
    this.stopScriptObserver = undefined;
    if (finish) {
      finish();
      return;
    }
    if (action) {
      if (
        this.operationPointerActivity.runId !== undefined &&
        !this.operationPointerActivity.active
      ) {
        return;
      }
      this.getOperationPointer()?.triggerScanSweep(action);
    }
  }

  private startScriptPointerObserver(action: string): void {
    this.stopScriptObserver?.();
    this.stopScriptObserver = undefined;
    if (!this.operationPointerEnabled || this.lifetime.signal.aborted) return;

    const doc = this.document;
    const view = doc.defaultView;
    let observedInteraction = false;
    let lastCueAt = 0;
    let lastMutatedElement: Element | undefined;
    let lastScrollY = view?.scrollY ?? 0;

    const now = () => Date.now();
    const canEmit = () => {
      const t = now();
      if (t - lastCueAt < 120) return false;
      lastCueAt = t;
      return true;
    };

    const isVisiblePageTarget = (node: Node | null): node is Element => {
      if (!(node instanceof Element) || !node.isConnected || isExtensionMutationTarget(node))
        return false;
      const rect = node.getBoundingClientRect();
      const vw = view?.innerWidth || 1024;
      const vh = view?.innerHeight || 768;
      return (
        rect.width >= 12 &&
        rect.height >= 10 &&
        rect.width < vw * 0.96 &&
        rect.bottom > 0 &&
        rect.top < vh &&
        rect.right > 0 &&
        rect.left < vw
      );
    };

    const onInteraction = (event: Event) => {
      // Only visualize script-synthesized events; never hijack the user's own mouse/keyboard.
      if (event.isTrusted) return;
      const target = event.target;
      if (!(target instanceof Element) || !isVisiblePageTarget(target)) return;
      observedInteraction = true;
      if (!canEmit()) return;
      const pointer = this.getOperationPointer();
      if (!pointer) return;
      if (event.type === "contextmenu") {
        pointer.showForElement(target, "脚本右键", { effect: "right-click", detail: "JS 右键" });
        pointer.pulse("right-click", "JS 右键");
      } else if (event.type === "dblclick") {
        pointer.showForElement(target, "脚本双击", { effect: "double-click", detail: "2× JS" });
        pointer.pulse("double-click", "2× JS");
      } else if (event.type === "click") {
        pointer.showForElement(target, "脚本点击", { effect: "script", detail: "点击" });
        pointer.pulse("script", "点击");
      } else if (event.type === "input" || event.type === "change") {
        pointer.showForElement(target, "脚本输入", { effect: "type", detail: "JS 输入" });
      } else if (event.type === "focusin") {
        pointer.showForElement(target, "脚本聚焦", { effect: "script", detail: "聚焦" });
      }
    };

    const onScroll = (event: Event) => {
      // Ignore scrolls driven by the user's own recent wheel/pointer/keyboard input so manual
      // scrolling during run_js never wakes up the agent pointer or ambient glow.
      if (this.humanTakeoverGuard?.hasRecentHumanActivity(500)) return;
      observedInteraction = true;
      if (!canEmit()) return;
      const pointer = this.getOperationPointer();
      if (!pointer) return;
      const currentY = view?.scrollY ?? 0;
      const effect: PointerEffect = currentY < lastScrollY ? "scroll-up" : "scroll-down";
      lastScrollY = currentY;
      const scrollLabel = effect === "scroll-up" ? "↑ 脚本上滚" : "↓ 脚本下滚";
      const target = event.target;
      if (
        target instanceof Element &&
        target !== doc.documentElement &&
        target !== doc.body &&
        isVisiblePageTarget(target)
      ) {
        pointer.showForElement(target, scrollLabel, { effect });
      } else if (view) {
        pointer.moveTo(Math.round(view.innerWidth * 0.52), Math.round(view.innerHeight * 0.6), {
          action: scrollLabel,
          activate: true,
          effect,
        });
      }
    };

    const eventTypes = ["click", "dblclick", "contextmenu", "input", "change", "focusin"] as const;
    for (const type of eventTypes) {
      doc.addEventListener(type, onInteraction, true);
    }
    doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
    view?.addEventListener("scroll", onScroll, { capture: true, passive: true });

    let observer: MutationObserver | undefined;
    if (typeof MutationObserver === "function" && doc.body) {
      observer = new MutationObserver((records) => {
        for (const record of records) {
          if (record.type === "childList") {
            for (const added of record.addedNodes) {
              if (isVisiblePageTarget(added)) {
                lastMutatedElement = added;
                return;
              }
            }
          }
          if (isVisiblePageTarget(record.target)) {
            lastMutatedElement = record.target;
          }
        }
      });
      observer.observe(doc.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "aria-expanded", "aria-selected", "open", "checked"],
      });
    }

    let cleaned = false;
    const safetyTimer = setTimeout(() => {
      if (!cleaned) this.finishScriptPointerObserver();
    }, 30_000);

    this.stopScriptObserver = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(safetyTimer);
      for (const type of eventTypes) {
        doc.removeEventListener(type, onInteraction, true);
      }
      doc.removeEventListener("scroll", onScroll, true);
      view?.removeEventListener("scroll", onScroll, true);
      observer?.disconnect();

      if (!observedInteraction) {
        if (
          this.operationPointerActivity.runId !== undefined &&
          !this.operationPointerActivity.active
        ) {
          return;
        }
        const pointer = this.getOperationPointer();
        if (!pointer) return;
        if (lastMutatedElement && isVisiblePageTarget(lastMutatedElement)) {
          pointer.showForElement(lastMutatedElement, action, {
            effect: "script",
            detail: "已更新",
          });
        } else {
          pointer.triggerScanSweep(action);
        }
      }
    };
  }

  private showOperationPointer(
    element: Element,
    action: string,
    pulse = false,
    point?: FrameOperationPointerAction["point"],
    effect?: PointerEffect,
    detail?: string,
  ): void {
    // Hidden background tabs cannot display visual pointer animations; skip DOM overlay work & reflows.
    if (this.document.visibilityState === "hidden") return;
    if (!this.operationPointerEnabled) {
      const rect = element.getBoundingClientRect();
      const view = this.document.defaultView;
      if (rect.width > 0 && rect.height > 0 && view) {
        this.relayFrameOperationPointer?.({
          action,
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          ...(point ? { point } : {}),
          viewportWidth: view.innerWidth,
          viewportHeight: view.innerHeight,
        });
      }
      return;
    }
    const pointer = this.getOperationPointer();
    const pointerOpts = {
      ...(effect === undefined ? {} : { effect }),
      ...(detail === undefined ? {} : { detail }),
    };
    if (pointer?.showForElement(element, action, pointerOpts) && pulse) {
      pointer.pulse(effect, detail);
    }
  }

  private operationSignal(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
  }

  private async dwellForDemoPointer(signal?: AbortSignal): Promise<void> {
    if (
      !this.operationPointerEnabled ||
      this.operationPointerPace !== "demo" ||
      this.operationPointer?.reducedMotion ||
      this.document.visibilityState === "hidden"
    ) {
      return;
    }
    const opSignal = this.operationSignal(signal);
    if (opSignal.aborted) throw abortError(opSignal);
    await new Promise<void>((resolve, reject) => {
      const view = this.document.defaultView;
      const onAbort = () => {
        if (view) view.clearTimeout(timer);
        else globalThis.clearTimeout(timer);
        reject(abortError(opSignal));
      };
      const done = () => {
        opSignal.removeEventListener("abort", onAbort);
        resolve();
      };
      const timer = view ? view.setTimeout(done, 260) : globalThis.setTimeout(done, 260);
      opSignal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private async waitForScrollTargetStable(target: Element, signal: AbortSignal): Promise<void> {
    const view = this.document.defaultView;
    if (!view) return;
    if (signal.aborted) {
      throw abortError(signal);
    }
    // Chrome pauses requestAnimationFrame in background tabs; avoid stalling 2.5s per click/scroll.
    if (this.document.visibilityState === "hidden") {
      if (!target.isConnected) {
        throw new PageControlError("STALE_TARGET", "点击前页面目标已失效");
      }
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const started = view.performance.now();
      let previous: DOMRect | undefined;
      let stableFrames = 0;
      let animationFrame: number | undefined;
      let timeout: number | undefined;
      let rafStallTimer: number | undefined;
      let settled = false;
      const cleanup = () => {
        if (animationFrame !== undefined) view.cancelAnimationFrame(animationFrame);
        if (timeout !== undefined) view.clearTimeout(timeout);
        if (rafStallTimer !== undefined) view.clearTimeout(rafStallTimer);
        signal.removeEventListener("abort", onAbort);
      };
      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const finishOnRafStall = () => {
        if (settled) return;
        if (!target.isConnected) {
          settled = true;
          cleanup();
          reject(new PageControlError("STALE_TARGET", "点击前页面目标已失效"));
          return;
        }
        finish();
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(abortError(signal));
      };
      const sample = () => {
        animationFrame = undefined;
        if (rafStallTimer !== undefined) {
          view.clearTimeout(rafStallTimer);
          rafStallTimer = undefined;
        }
        if (signal.aborted) {
          onAbort();
          return;
        }
        if (!target.isConnected) {
          settled = true;
          cleanup();
          reject(new PageControlError("STALE_TARGET", "点击前页面目标已失效"));
          return;
        }
        const rect = target.getBoundingClientRect();
        if (
          previous &&
          Math.abs(rect.left - previous.left) < 0.5 &&
          Math.abs(rect.top - previous.top) < 0.5
        ) {
          stableFrames += 1;
        } else {
          stableFrames = 0;
        }
        previous = rect;
        if (
          (stableFrames >= 4 && view.performance.now() - started >= 80) ||
          view.performance.now() - started >= 2500
        ) {
          finish();
          return;
        }
        rafStallTimer = view.setTimeout(finishOnRafStall, 150);
        animationFrame = view.requestAnimationFrame(sample);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }
      timeout = view.setTimeout(finish, 2500);
      // Chrome pauses rAF in occluded/background windows even when visibilityState === "visible";
      // bail out quickly if rAF stops ticking instead of blocking 2.5s per click/scroll.
      rafStallTimer = view.setTimeout(finishOnRafStall, 150);
      animationFrame = view.requestAnimationFrame(sample);
    });
  }

  private hideOperationPointer(): void {
    if (!this.operationPointerEnabled) this.operationPointer?.hideNow();
  }

  private getHumanTakeoverGuard(): HumanTakeoverGuard | undefined {
    if (this.lifetime.signal.aborted) return undefined;
    if (!this.humanTakeoverGuard) {
      this.humanTakeoverGuard = createHumanTakeoverGuard({
        document: this.document,
        ...(this.document.defaultView === null ? {} : { window: this.document.defaultView }),
        onEmergencyStop: () => {
          void this.operationPointerActions.cancel?.();
        },
      });
    }
    return this.humanTakeoverGuard;
  }

  private getCoachOverlay(): CoachOverlay {
    if (!this.coachOverlay) {
      this.coachOverlay = createCoachOverlay({
        document: this.document,
        ...(this.document.defaultView === null ? {} : { window: this.document.defaultView }),
      });
    }
    return this.coachOverlay;
  }

  private async waitIfExclusivePromptOpen(signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw abortError(signal);
    const guard = this.humanTakeoverGuard;
    if (!guard || this.document.visibilityState === "hidden") return;
    await guard.waitIfPaused(signal);
  }

  async click(command: ClickCommand, signal?: AbortSignal): Promise<ClickOutcome> {
    const operationSignal = this.operationSignal(signal);
    if (operationSignal.aborted) throw abortError(operationSignal);
    const parsed = ClickCommandSchema.parse({ type: "click", ...command });
    const target = this.resolve(parsed.index, parsed.revision);
    // Fail closed: submit/commit clicks run only when the background vouches for approval.
    if (!parsed.commitApproved && clickTargetRisk(target) === "page-commit") {
      throw new PageControlError(
        "PERMISSION_DENIED",
        "该点击可能提交表单或产生不可撤销操作，需要用户批准后执行",
      );
    }
    target.scrollIntoView?.({ block: "center", inline: "center" });
    await this.waitForScrollTargetStable(target, operationSignal);
    if (operationSignal.aborted) throw abortError(operationSignal);
    const bounds = target.getBoundingClientRect();
    const x = bounds.left + bounds.width / 2;
    const y = bounds.top + bounds.height / 2;
    const link = target.closest("a[href]") as HTMLAnchorElement | null;
    const href = link?.href ?? "";
    const clickEffect: PointerEffect =
      parsed.button === "right"
        ? "right-click"
        : (parsed.clickCount ?? 1) >= 2
          ? "double-click"
          : "click";
    const clickAction =
      clickEffect === "right-click" ? "右键点击" : clickEffect === "double-click" ? "双击" : "点击";
    await this.waitIfExclusivePromptOpen(operationSignal);
    this.showOperationPointer(target, clickAction, true, undefined, clickEffect);
    await this.dwellForDemoPointer(operationSignal);
    try {
      if (!clickTargetStillMatches(this.document, target, x, y, link, href)) {
        throw new PageControlError(
          "STALE_TARGET",
          "点击前目标位置或链接已变化，请重新获取页面快照后重试",
        );
      }
      (target as Element & { focus?: () => void }).focus?.();
      if (!clickTargetStillMatches(this.document, target, x, y, link, href)) {
        throw new PageControlError(
          "STALE_TARGET",
          "聚焦后点击目标已变化，请重新获取页面快照后重试",
        );
      }
      const label = elementDisplayLabel(target);
      const outcome = await this.observeClickEffect(
        target,
        () => clickElementAt(target, x, y, parsed),
        undefined,
        mayNavigateCurrentTab(target, parsed),
      );
      return label ? { ...outcome, label } : outcome;
    } finally {
      this.hideOperationPointer();
    }
  }

  private resolveActiveInputTarget(): Element {
    let focused = this.document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    if (
      !focused ||
      ((focused === this.document.body || focused === this.document.documentElement) &&
        !textEditable(focused))
    ) {
      throw new PageControlError(
        "STALE_TARGET",
        "当前页面没有聚焦的可输入元素，请先用 idx 指定或点击输入框后重试",
      );
    }
    return focused;
  }

  async input(command: InputCommand): Promise<void> {
    const resolved =
      command.index === undefined
        ? this.resolveActiveInputTarget()
        : this.resolve(command.index, command.revision);
    const target = editableIframeTarget(resolved) ?? resolved;
    const detail = isSensitiveField(target)
      ? "••••"
      : command.value.length > 0
        ? `${command.value.length} 字符`
        : undefined;
    this.showOperationPointer(resolved, "输入", false, undefined, "type", detail);
    try {
      inputElement(target, command.value, {
        ...(command.allowSensitive === undefined ? {} : { allowSensitive: command.allowSensitive }),
        ...(command.mode === undefined ? {} : { mode: command.mode }),
      });
    } finally {
      this.hideOperationPointer();
    }
  }

  async execute(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const command = PageCommandSchema.parse(input);
    if (EXCLUSIVE_PROMPT_GATED_COMMANDS.has(command.type) && this.humanTakeoverGuard?.isPaused()) {
      await this.waitIfExclusivePromptOpen(this.operationSignal(signal));
    }
    if (
      ["snapshot", "getPageText", "getPageHtml", "resolveText", "extractReadableContent"].includes(
        command.type,
      )
    ) {
      await waitForDocumentReady(this.document, this.lifetime.signal);
    }
    try {
      const result = await this.executeCommand(command, input, signal);
      if (command.type === "batchActions") {
        const outcome = result as BatchActionsOutcome;
        const failedStep = outcome.steps.find((step) => !step.ok);
        if (failedStep) {
          this.humanTakeoverGuard?.recordActionFailure({
            action: `batch:${failedStep.action}`,
            ...(failedStep.error === undefined ? {} : { message: failedStep.error }),
          });
        } else if (outcome.completedCount > 0) {
          this.humanTakeoverGuard?.recordActionSuccess();
        }
      } else if (
        WRITE_SUCCESS_COMMANDS.has(command.type) ||
        (command.type === "observeClickDiff" && command.phase === "collect")
      ) {
        this.humanTakeoverGuard?.recordActionSuccess();
      }
      return result;
    } catch (error) {
      if (
        FAILURE_MONITORED_COMMANDS.has(command.type) &&
        !(error instanceof DOMException && error.name === "AbortError")
      ) {
        const code = error instanceof PageControlError ? error.code : undefined;
        const message = error instanceof Error ? error.message : String(error ?? "");
        // Page-owned overlays/modals occluding clicks (e.g. site login dialogs) are NOT human
        // interference; never open the blocking human-takeover modal for occlusion errors.
        const isPageOcclusion =
          code === "STALE_TARGET" && /遮挡|covered by|视口高度/u.test(message);
        const outcome = isPageOcclusion
          ? undefined
          : this.humanTakeoverGuard?.recordActionFailure({
              action: command.type,
              ...(code === undefined ? {} : { code }),
              message,
            });
        if (error instanceof PageControlError && outcome) {
          if (outcome.promptOpened) {
            throw new PageControlError(
              error.code,
              `${error.message}（已弹出页面独占请求弹窗，正在等待用户确认将页面交给 Agent）`,
            );
          }
          if (outcome.humanInterference) {
            throw new PageControlError(
              error.code,
              `${error.message}（检测到页面同时有用户操作，可能影响了本次执行）`,
            );
          }
        }
      }
      throw error;
    }
  }

  private async executeCommand(
    command: PageCommand,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    switch (command.type) {
      case "snapshot":
        return this.snapshot({
          ...(command.viewportOnly === undefined ? {} : { viewportOnly: command.viewportOnly }),
          ...(command.selector === undefined ? {} : { selector: command.selector }),
        });
      case "classifyTarget": {
        const target =
          command.index === undefined
            ? (this.document.activeElement ?? this.document.body)
            : this.resolve(command.index, command.revision);
        const risk =
          command.key === undefined
            ? clickTargetRisk(target)
            : keyTargetRisk(target, command.key, command.modifiers);
        return {
          risk,
          hit: hitDescription(target).slice(0, 200),
          ...(risk === "page-commit" ? commitTargetFacts(target) : {}),
        };
      }
      case "click":
        return this.click(command, signal);
      case "clickAt":
        return this.clickAt(command, signal);
      case "resolveClickAt": {
        const resolution = this.resolveClickAt(command).resolution;
        if (
          command.expectedTargetToken !== undefined &&
          command.expectedTargetToken !== resolution.targetToken
        ) {
          throw new PageControlError("STALE_TARGET", "The coordinate target has changed");
        }
        return resolution;
      }
      case "input": {
        const operationSignal = this.operationSignal(signal);
        await this.waitIfExclusivePromptOpen(operationSignal);
        await this.input(command);
        let label: string | undefined;
        let readback: { value: string; length: number } | undefined;
        try {
          const el =
            command.index === undefined
              ? this.resolveActiveInputTarget()
              : this.resolve(command.index, command.revision);
          label = elementDisplayLabel(el);
          const iframeEditable = editableIframeTarget(el);
          const readableTarget = iframeEditable ?? el;
          if (!isSensitiveField(readableTarget)) {
            const raw = iframeEditable
              ? (iframeEditable.innerText || iframeEditable.textContent || "").trim()
              : fieldValue(el);
            if (typeof raw === "string") {
              readback = {
                value: raw.length > 500 ? `${raw.slice(0, 500)}…` : raw,
                length: raw.length,
              };
            }
          }
        } catch {
          label = undefined;
        }
        return {
          input: true,
          ...(label ? { label } : {}),
          ...(readback ? readback : {}),
        };
      }
      case "pressKey": {
        const target =
          command.index === undefined
            ? (this.document.activeElement ?? this.document.body)
            : this.resolve(command.index, command.revision);
        // Fail closed: a submitting key needs the background to vouch for approval.
        if (
          !command.commitApproved &&
          keyTargetRisk(target, command.key, command.modifiers) === "page-commit"
        ) {
          throw new PageControlError(
            "PERMISSION_DENIED",
            "该按键可能提交表单或发送内容，需要用户批准后执行",
          );
        }
        const keyCombo = command.modifiers?.length
          ? `${command.modifiers.map((mod) => mod.toUpperCase()).join("+")}+${command.key}`
          : command.key;
        const keyLabel = `⌨ ${keyCombo}`;
        if (command.index !== undefined) {
          this.showOperationPointer(target, keyLabel, true, undefined, "key", keyCombo);
        } else {
          const pointer = this.getOperationPointer();
          pointer?.setAction(keyLabel, { effect: "key", detail: keyCombo });
          pointer?.pulse("key", keyCombo);
        }
        try {
          pressElementKey(target, command.key, command.modifiers);
          return {
            pressed: command.key,
            ...(this.document.visibilityState === "hidden" ? { backgroundTab: true } : {}),
          };
        } finally {
          this.hideOperationPointer();
        }
      }
      case "selectOption": {
        const operationSignal = this.operationSignal(signal);
        const target = this.resolve(command.index, command.revision);
        await this.waitIfExclusivePromptOpen(operationSignal);
        this.showOperationPointer(target, "选择");
        try {
          const outcome = selectElementOptions(target, command.values);
          return {
            selected: outcome.selected,
            selectedLabels: outcome.selectedLabels,
            ...(outcome.multiple ? { multiple: true } : {}),
          };
        } finally {
          this.hideOperationPointer();
        }
      }
      case "hover": {
        const target = this.resolve(command.index, command.revision);
        this.humanTakeoverGuard?.suppressFor(1_500);
        this.showOperationPointer(target, "悬停");
        try {
          hoverElement(target);
          return { hovered: true };
        } finally {
          this.hideOperationPointer();
        }
      }
      case "hoverAt": {
        const { target, clientX, clientY } = this.resolveClickAt({
          type: "resolveClickAt",
          x: command.x,
          y: command.y,
          space: command.space,
          ...(command.originX === undefined ? {} : { originX: command.originX }),
          ...(command.originY === undefined ? {} : { originY: command.originY }),
        });
        this.humanTakeoverGuard?.suppressFor(1_500);
        const pointer = this.getOperationPointer();
        if (pointer) {
          pointer.moveTo(clientX, clientY, { action: "悬停", activate: false });
        }
        try {
          hoverElement(target);
          return {
            hovered: true,
            hit: hitDescription(target).slice(0, 200),
            coordinates: { x: Math.round(clientX), y: Math.round(clientY) },
          };
        } finally {
          this.hideOperationPointer();
        }
      }
      case "check": {
        const operationSignal = this.operationSignal(signal);
        const target = this.resolve(command.index, command.revision);
        await this.waitIfExclusivePromptOpen(operationSignal);
        this.showOperationPointer(target, command.checked ? "勾选" : "切换", true);
        try {
          return { checked: checkElement(target, command.checked) };
        } finally {
          this.hideOperationPointer();
        }
      }
      case "drag":
        this.showOperationPointerForDrag(command);
        try {
          this.drag(command);
          return { dragged: true };
        } finally {
          this.hideOperationPointer();
        }
      case "getVisionMasks":
        return this.getVisionMasks();
      case "getVisualMarks":
        return this.getVisualMarks({
          ...(command.level === undefined ? {} : { level: command.level }),
          ...(command.maxMarks === undefined ? {} : { maxMarks: command.maxMarks }),
          ...(command.refresh === undefined ? {} : { refresh: command.refresh }),
          ...(command.regionId === undefined ? {} : { regionId: command.regionId }),
          ...(command.region === undefined ? {} : { region: command.region }),
        });
      case "dragPath":
        return this.dragPath(command, signal);
      case "sendKeys":
      case "cdpScroll":
      case "cdpBatch":
        throw new PageControlError(
          "PERMISSION_DENIED",
          `${command.type} requires trusted CDP execution on the top-level document`,
        );
      case "prepareUploadTarget": {
        this.prunePendingUploadTargets();
        if (this.pendingUploadTargets.size >= 10) {
          throw new PageControlError("PERMISSION_DENIED", "待处理的文件上传过多，请稍后重试");
        }
        const element = this.resolveUploadInput(command);
        if (element.matches(":disabled")) {
          throw new PageControlError("PERMISSION_DENIED", "上传控件当前处于禁用状态");
        }
        const uploadTargetToken = crypto.randomUUID();
        this.pendingUploadTargets.set(uploadTargetToken, {
          element,
          expiresAt: Date.now() + 120_000,
        });
        return { uploadTargetToken };
      }
      case "releaseUploadTarget": {
        this.pendingUploadTargets.delete(command.uploadTargetToken);
        return { released: true };
      }
      case "uploadFiles": {
        this.prunePendingUploadTargets();
        const pending = command.uploadTargetToken
          ? this.pendingUploadTargets.get(command.uploadTargetToken)
          : undefined;
        if (command.uploadTargetToken) this.pendingUploadTargets.delete(command.uploadTargetToken);
        const target = command.uploadTargetToken
          ? pending?.element
          : this.resolveUploadInput(command);
        if (!target) {
          throw new PageControlError("NOT_FOUND", "上传控件状态已过期，请刷新页面快照后重试");
        }
        if (!this.document.contains(target) || target.type.toLowerCase() !== "file") {
          throw new PageControlError("NOT_FOUND", "上传控件已被移除或失效，请刷新页面快照后重试");
        }
        if (target.matches(":disabled")) {
          throw new PageControlError("PERMISSION_DENIED", "上传控件已禁用，请刷新页面快照后重试");
        }
        if (!target.multiple && command.files.length > 1) {
          throw new PageControlError(
            "PERMISSION_DENIED",
            "上传控件不支持多个文件，或控件状态已变化",
          );
        }
        const files = command.files.map((file) => {
          const size = base64ByteLength(file.base64);
          if (!uploadAccepts(target, file)) {
            throw new PageControlError(
              "PERMISSION_DENIED",
              `文件 ${file.name} 不符合当前上传控件 accept=${target.accept || "(未指定)"}`,
            );
          }
          return { ...file, size };
        });
        const sizeViolation = uploadFileSizeViolation(
          files.map(({ name, size }) => ({ name, bytes: size })),
        );
        if (sizeViolation) throw new PageControlError("PERMISSION_DENIED", sizeViolation);
        this.showOperationPointer(target, "上传", true);
        try {
          uploadElementFiles(target, command.files);
          const names = files.map(({ name }) => name);
          return {
            status: "control_filled",
            serverConfirmed: false,
            fileCount: files.length,
            files: files.map(({ name, size, fileRef, revision }) => ({
              name,
              bytes: size,
              ...(fileRef === undefined ? {} : { fileRef }),
              ...(revision === undefined ? {} : { revision }),
            })),
            message: `已将 ${files.length} 个文件填入上传控件：${names.join(", ")}。网站是否已完成上传尚未确认；结果不明确时不要自动重复上传。`,
          };
        } finally {
          this.hideOperationPointer();
        }
      }
      case "scroll": {
        const view = this.document.defaultView;
        const docEl = this.document.documentElement;
        const isScrollableElement = (candidate: Element | null): candidate is HTMLElement => {
          if (!view || !(candidate instanceof HTMLElement)) return false;
          if (candidate === docEl || candidate === this.document.body) return false;
          if (isExtensionMutationTarget(candidate)) return false;
          if (candidate.scrollHeight <= candidate.clientHeight + 4) return false;
          const style = view.getComputedStyle(candidate);
          return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            ["auto", "scroll", "overlay"].includes(style.overflowY)
          );
        };
        const findScrollableForElement = (element: Element): HTMLElement | undefined => {
          if (isScrollableElement(element)) return element;
          let bestChild: HTMLElement | undefined;
          let bestChildArea = 0;
          for (const descendant of element.querySelectorAll("*")) {
            if (!isScrollableElement(descendant)) continue;
            const rect = descendant.getBoundingClientRect();
            const area = Math.max(1, rect.width * rect.height);
            if (area > bestChildArea) {
              bestChildArea = area;
              bestChild = descendant;
            }
          }
          if (bestChild) return bestChild;
          let current: Element | null = element.parentElement;
          while (current) {
            if (isScrollableElement(current)) return current;
            const root = current.getRootNode();
            current = current.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
          }
          return undefined;
        };
        const findScrollableAtPoint = (x: number, y: number): HTMLElement | undefined => {
          const vw = view?.innerWidth || docEl.clientWidth || 0;
          const vh = view?.innerHeight || docEl.clientHeight || 0;
          const px = x > 0 && x <= 1 && y > 0 && y <= 1 && vw > 0 && vh > 0 ? x * vw : x;
          const py = x > 0 && x <= 1 && y > 0 && y <= 1 && vw > 0 && vh > 0 ? y * vh : y;
          let current: Element | null = deepElementFromPoint(this.document, px, py);
          while (current) {
            if (isScrollableElement(current)) return current;
            const root = current.getRootNode();
            current = current.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
          }
          return undefined;
        };
        const visibleViewportArea = (
          element: HTMLElement,
        ): { area: number; left: number; top: number; right: number; bottom: number } => {
          const rect = element.getBoundingClientRect();
          const vw = view?.innerWidth || docEl.clientWidth || 0;
          const vh = view?.innerHeight || docEl.clientHeight || 0;
          if (vw <= 0 || vh <= 0) {
            return {
              area: Math.max(0, rect.width * rect.height),
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
            };
          }
          const left = Math.max(0, rect.left);
          const top = Math.max(0, rect.top);
          const right = Math.min(vw, rect.right);
          const bottom = Math.min(vh, rect.bottom);
          const width = Math.max(0, right - left);
          const height = Math.max(0, bottom - top);
          return { area: width * height, left, top, right, bottom };
        };
        const isContainerVisuallyReachable = (container: HTMLElement): boolean => {
          if (typeof this.document.elementFromPoint !== "function") return true;
          const vw = view?.innerWidth || docEl.clientWidth || 0;
          const vh = view?.innerHeight || docEl.clientHeight || 0;
          if (vw <= 0 || vh <= 0) return true;
          const vis = visibleViewportArea(container);
          const visW = vis.right - vis.left;
          const visH = vis.bottom - vis.top;
          if (visW < 16 || visH < 16) return false;
          const probes: Array<[number, number]> = [
            [vis.left + visW * 0.5, vis.top + visH * 0.5],
            [vis.left + visW * 0.25, vis.top + visH * 0.5],
            [vis.left + visW * 0.75, vis.top + visH * 0.5],
            [vis.left + visW * 0.5, vis.top + visH * 0.25],
            [vis.left + visW * 0.5, vis.top + visH * 0.75],
          ];
          let sawAnyHit = false;
          for (const [px, py] of probes) {
            const hit = deepElementFromPoint(
              this.document,
              Math.min(vw - 1, Math.max(0, px)),
              Math.min(vh - 1, Math.max(0, py)),
            );
            if (!hit) continue;
            sawAnyHit = true;
            if (hit === container || container.contains(hit)) return true;
          }
          // In non-layout test environments (e.g. JSDOM), elementFromPoint may always return null.
          return !sawAnyHit;
        };
        const scrollContainerSync = (
          container: HTMLElement,
          direction: "up" | "down" | "left" | "right" | "top" | "bottom" | undefined,
          stepY: number | undefined,
        ) => {
          const occluded = !isContainerVisuallyReachable(container);
          const beforeTop = container.scrollTop;
          const beforeLeft = container.scrollLeft;
          const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
          const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth);
          let nextTop = beforeTop;
          if (direction === "left" || direction === "right") {
            const amount =
              stepY ?? Math.round((container.clientWidth || view?.innerWidth || 400) * 0.6);
            const nextLeft = Math.max(
              0,
              Math.min(maxLeft, Math.round(beforeLeft + (direction === "left" ? -amount : amount))),
            );
            container.scrollLeft = nextLeft;
          } else if (direction === "top") {
            nextTop = 0;
          } else if (direction === "bottom") {
            nextTop = maxTop;
          } else if (direction) {
            const amount =
              stepY ?? Math.round((container.clientHeight || view?.innerHeight || 400) * 0.8);
            nextTop = beforeTop + (direction === "up" ? -amount : amount);
          } else {
            container.scrollLeft += command.x ?? 0;
            nextTop = beforeTop + (command.y ?? 0);
          }
          const clamped = Math.max(0, Math.min(maxTop, Math.round(nextTop)));
          container.scrollTop = clamped;
          const afterTop = container.scrollTop;
          const afterLeft = container.scrollLeft;
          return {
            target: hitDescription(container),
            moved: Math.abs(afterTop - beforeTop) > 1 || Math.abs(afterLeft - beforeLeft) > 1,
            scrollTop: Math.round(afterTop),
            maxScrollTop: Math.round(maxTop),
            atTop: afterTop <= 1,
            atBottom: afterTop >= maxTop - 1,
            ...(occluded
              ? {
                  occluded: true,
                  hint: "该滚动容器当前被上层弹窗/遮罩覆盖，屏幕上可能看不到变化；请调用 page_snapshot({ viewportOnly: true }) 定位前台可见区域元素，或调用 scroll({ direction, x, y }) 直接传入目标区域的屏幕坐标",
                }
              : {}),
          };
        };

        let containerReceipt:
          | {
              target: string;
              moved: boolean;
              scrollTop: number;
              maxScrollTop: number;
              atTop: boolean;
              atBottom: boolean;
              occluded?: boolean;
              hint?: string;
            }
          | undefined;
        if (command.index !== undefined) {
          const element = this.resolve(command.index, command.revision);
          const operationSignal = this.operationSignal(signal);
          if (operationSignal.aborted) throw abortError(operationSignal);
          const explicitStepY =
            command.y !== undefined && Number.isFinite(command.y) && Math.abs(command.y) > 0
              ? Math.abs(command.y)
              : undefined;
          const innerTarget =
            command.direction !== undefined ? findScrollableForElement(element) : undefined;
          if (innerTarget) {
            containerReceipt = scrollContainerSync(innerTarget, command.direction, explicitStepY);
            this.showOperationPointer(innerTarget, "滚动");
          } else {
            if ("scrollIntoView" in element && typeof element.scrollIntoView === "function") {
              const beforeRect = element.getBoundingClientRect();
              const vw = view?.innerWidth || docEl.clientWidth || 0;
              const vh = view?.innerHeight || docEl.clientHeight || 0;
              const alreadyInViewport =
                vw > 0 &&
                vh > 0 &&
                beforeRect.width > 0 &&
                beforeRect.height > 0 &&
                beforeRect.top >= 0 &&
                beforeRect.left >= 0 &&
                beforeRect.bottom <= vh &&
                beforeRect.right <= vw;
              if (!alreadyInViewport) {
                element.scrollIntoView({ block: "center", inline: "center" });
                await this.waitForScrollTargetStable(element, operationSignal);
              }
            }
            this.showOperationPointer(element, "滚动");
          }
        } else {
          const pointTarget =
            command.direction !== undefined &&
            command.x !== undefined &&
            command.y !== undefined &&
            command.x > 0 &&
            command.y > 0
              ? findScrollableAtPoint(command.x, command.y)
              : undefined;
          if (pointTarget) {
            containerReceipt = scrollContainerSync(pointTarget, command.direction, undefined);
            this.showOperationPointer(pointTarget, "滚动");
          } else {
            const docScrollable =
              view !== null &&
              view !== undefined &&
              docEl.scrollHeight > (view.innerHeight || 0) + 4;
            const findInnerScrollable = (
              root: ParentNode = this.document,
            ): HTMLElement | undefined => {
              if (!view) return undefined;
              let bestVisible: HTMLElement | undefined;
              let bestVisibleArea = 0;
              let bestFallback: HTMLElement | undefined;
              let bestFallbackArea = 0;
              const candidates = root.querySelectorAll("*");
              for (const candidate of candidates) {
                if (!isScrollableElement(candidate)) continue;
                const vis = visibleViewportArea(candidate);
                if (isContainerVisuallyReachable(candidate)) {
                  if (vis.area >= bestVisibleArea) {
                    bestVisibleArea = vis.area;
                    bestVisible = candidate;
                  }
                } else {
                  const rect = candidate.getBoundingClientRect();
                  const area = rect.width * rect.height;
                  if (area > bestFallbackArea) {
                    bestFallbackArea = area;
                    bestFallback = candidate;
                  }
                }
              }
              return bestVisible ?? bestFallback;
            };
            const findForegroundModalScrollable = (): HTMLElement | undefined => {
              if (!view || typeof this.document.elementFromPoint !== "function") return undefined;
              const vw = view.innerWidth || docEl.clientWidth || 0;
              const vh = view.innerHeight || docEl.clientHeight || 0;
              if (vw <= 0 || vh <= 0) return undefined;
              let current: Element | null = deepElementFromPoint(this.document, vw * 0.5, vh * 0.5);
              while (current && current !== this.document.body && current !== docEl) {
                if (current instanceof HTMLElement && !isExtensionMutationTarget(current)) {
                  const style = view.getComputedStyle(current);
                  const isModalLayer =
                    current.getAttribute("role") === "dialog" ||
                    current.getAttribute("aria-modal") === "true" ||
                    (style.position === "fixed" &&
                      visibleViewportArea(current).area >= vw * vh * 0.25);
                  if (isModalLayer) {
                    if (isScrollableElement(current) && isContainerVisuallyReachable(current)) {
                      return current;
                    }
                    const modalScrollable = findInnerScrollable(current);
                    if (modalScrollable && isContainerVisuallyReachable(modalScrollable)) {
                      return modalScrollable;
                    }
                    return undefined;
                  }
                }
                current = current.parentElement;
              }
              return undefined;
            };
            const scrollTarget =
              findForegroundModalScrollable() ??
              (docScrollable ? undefined : findInnerScrollable());
            const pointerForScroll = this.getOperationPointer();
            const scrollBehavior: ScrollBehavior =
              pointerForScroll?.reducedMotion || this.document.visibilityState === "hidden"
                ? "auto"
                : "smooth";
            const explicitStepY =
              command.y !== undefined && Number.isFinite(command.y) && Math.abs(command.y) > 0
                ? Math.abs(command.y)
                : undefined;
            if (scrollTarget) {
              containerReceipt = scrollContainerSync(
                scrollTarget,
                command.direction,
                explicitStepY,
              );
            } else {
              const beforeTop = Math.round(view?.scrollY ?? docEl.scrollTop ?? 0);
              const viewportH = view?.innerHeight || docEl.clientHeight || 0;
              const maxTop = Math.max(0, Math.round(docEl.scrollHeight - viewportH));
              if (command.direction === "left" || command.direction === "right") {
                const amount =
                  Math.abs(command.x ?? 0) > 0
                    ? Math.abs(command.x)
                    : Math.round((view?.innerWidth ?? 600) * 0.6);
                view?.scrollBy({
                  left: command.direction === "left" ? -amount : amount,
                  behavior: scrollBehavior,
                });
              } else if (command.direction === "top") {
                view?.scrollTo({ top: 0, behavior: scrollBehavior });
              } else if (command.direction === "bottom") {
                view?.scrollTo({
                  top: docEl.scrollHeight,
                  behavior: scrollBehavior,
                });
              } else if (command.direction) {
                const amount = explicitStepY ?? Math.round((view?.innerHeight ?? 0) * 0.8);
                view?.scrollBy({
                  top: command.direction === "up" ? -amount : amount,
                  behavior: scrollBehavior,
                });
              } else {
                view?.scrollBy({ left: command.x, top: command.y, behavior: scrollBehavior });
              }
              if (docScrollable && view) {
                let afterTop = Math.round(view.scrollY ?? docEl.scrollTop ?? 0);
                if (
                  scrollBehavior === "smooth" &&
                  this.document.visibilityState !== "hidden" &&
                  !signal?.aborted
                ) {
                  let lastMeasured = afterTop;
                  let stagnantCount = 0;
                  for (let step = 0; step < 6 && !signal?.aborted; step += 1) {
                    await new Promise<void>((resolve) => setTimeout(resolve, 45));
                    const nextMeasured = Math.round(view.scrollY ?? docEl.scrollTop ?? 0);
                    if (nextMeasured === lastMeasured) {
                      stagnantCount += 1;
                      if (nextMeasured !== beforeTop || stagnantCount >= 2) {
                        afterTop = nextMeasured;
                        break;
                      }
                    } else {
                      stagnantCount = 0;
                      lastMeasured = nextMeasured;
                      afterTop = nextMeasured;
                    }
                  }
                }
                const refreshedMaxTop = Math.max(
                  0,
                  Math.round(docEl.scrollHeight - (view.innerHeight || docEl.clientHeight || 0)),
                );
                containerReceipt = {
                  target: "window",
                  moved: Math.abs(afterTop - beforeTop) > 1,
                  scrollTop: afterTop,
                  maxScrollTop: refreshedMaxTop || maxTop,
                  atTop: afterTop <= 1,
                  atBottom:
                    (refreshedMaxTop || maxTop) > 0 && afterTop >= (refreshedMaxTop || maxTop) - 1,
                };
              }
            }
          }
        }
        if (command.index === undefined && !containerReceipt) {
          const scrollEffect: PointerEffect =
            command.direction === "top"
              ? "scroll-top"
              : command.direction === "bottom"
                ? "scroll-bottom"
                : command.direction === "up" ||
                    (command.direction === undefined && (command.y ?? 0) < 0)
                  ? "scroll-up"
                  : "scroll-down";
          const scrollLabel =
            command.direction === "top"
              ? "⤒ 回到顶部"
              : command.direction === "bottom"
                ? "⤓ 滚到底部"
                : scrollEffect === "scroll-up"
                  ? "↑ 向上滚动"
                  : "↓ 向下滚动";
          const pointer = this.getOperationPointer();
          if (pointer && view) {
            const goingUp = scrollEffect === "scroll-up" || scrollEffect === "scroll-top";
            this.scrollGlideStep = (this.scrollGlideStep + 1) % 2;
            const targetYRatio = goingUp
              ? this.scrollGlideStep === 0
                ? 0.44
                : 0.36
              : this.scrollGlideStep === 0
                ? 0.6
                : 0.68;
            pointer.moveTo(
              Math.round(view.innerWidth * 0.52),
              Math.round(view.innerHeight * targetYRatio),
              { action: scrollLabel, activate: true, effect: scrollEffect },
            );
          } else {
            pointer?.setAction(scrollLabel, { effect: scrollEffect });
          }
        }
        return {
          scrolled: true,
          ...(containerReceipt ?? {}),
          ...(this.document.visibilityState === "hidden" ? { backgroundTab: true } : {}),
        };
      }
      case "getElementText":
        return { text: elementText(this.resolve(command.index, command.revision)) };
      case "getElementRect": {
        const element = this.resolve(command.index, command.revision);
        if (command.pointerAction) this.showOperationPointer(element, command.pointerAction);
        const localRect = element.getBoundingClientRect();
        const rect = elementTopViewportRect(element, this.document);
        if (rect.width <= 0 || rect.height <= 0) {
          this.humanTakeoverGuard?.recordActionFailure({
            action: "getElementRect",
            code: "NOT_FOUND",
            message: "目标元素不可见或已移出视口",
          });
        }
        const offsetX = rect.left - localRect.left;
        const offsetY = rect.top - localRect.top;
        const rawHitPoint =
          element.ownerDocument === this.document
            ? resolveUnobstructedHitPoint(this.document, element, localRect)
            : resolveUnobstructedHitPoint(element.ownerDocument, element, localRect);
        const hitPoint = rawHitPoint
          ? { x: rawHitPoint.x + offsetX, y: rawHitPoint.y + offsetY }
          : undefined;
        const view = this.document.defaultView;
        const docEl = this.document.documentElement;
        const vw = view?.innerWidth || docEl?.clientWidth || 0;
        const vh = view?.innerHeight || docEl?.clientHeight || 0;
        const inViewport =
          vw > 0 &&
          vh > 0 &&
          rect.width > 0 &&
          rect.height > 0 &&
          rect.top >= 0 &&
          rect.left >= 0 &&
          rect.bottom <= vh &&
          rect.right <= vw;
        return {
          x: rect.left + (view?.scrollX ?? 0),
          y: rect.top + (view?.scrollY ?? 0),
          viewportX: rect.left,
          viewportY: rect.top,
          width: rect.width,
          height: rect.height,
          ...(hitPoint ? { hitX: hitPoint.x, hitY: hitPoint.y } : {}),
          ...(inViewport ? { inViewport: true } : {}),
          disabled:
            ("disabled" in element && Boolean((element as HTMLButtonElement).disabled)) ||
            element.matches(":disabled") ||
            element.getAttribute("aria-disabled") === "true",
          readOnly:
            (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
            element.readOnly,
          sensitive: isSensitiveField(element),
          editable: textEditable(element),
          constrainedInput:
            element instanceof HTMLInputElement &&
            ["date", "time", "datetime-local", "month", "week", "range", "color"].includes(
              element.type.toLowerCase(),
            ),
          combobox: element.getAttribute("role") === "combobox",
          ...(this.document.visibilityState === "hidden" ? { backgroundTab: true } : {}),
        };
      }
      case "pointerCue": {
        this.humanTakeoverGuard?.suppressFor(3_000);
        if (command.scriptPhase === "start") {
          this.startScriptPointerObserver(command.action);
          return { shown: true };
        }
        if (command.scriptPhase === "end") {
          this.finishScriptPointerObserver(command.action);
          return { shown: true };
        }
        if (this.document.visibilityState === "hidden") {
          return { shown: false, backgroundTab: true };
        }
        const pointer = this.getOperationPointer();
        if (command.index !== undefined) {
          const element = this.resolve(command.index, command.revision);
          this.showOperationPointer(
            element,
            command.action,
            command.pulse,
            undefined,
            command.effect,
            command.detail,
          );
        } else if (command.x !== undefined && command.y !== undefined) {
          let hitStack: Element[] = [];
          try {
            hitStack = this.document.elementsFromPoint?.(command.x, command.y) ?? [];
          } catch {
            hitStack = [];
          }
          if (hitStack.length === 0) {
            const topTarget = this.document.elementFromPoint?.(command.x, command.y);
            if (topTarget) hitStack.push(topTarget);
          }
          const target = hitStack.find((element) => !isExtensionMutationTarget(element));
          if (pointer) {
            const cueOpts = {
              ...(command.effect === undefined ? {} : { effect: command.effect }),
              ...(command.detail === undefined ? {} : { detail: command.detail }),
            };
            pointer.moveTo(command.x, command.y, {
              action: command.action,
              activate: true,
              ...cueOpts,
            });
            if (target) {
              pointer.highlightElement(target, command.action, command.effect);
            } else {
              pointer.showForRect(
                { left: command.x - 16, top: command.y - 16, width: 32, height: 32 },
                command.action,
                { x: command.x, y: command.y },
                cueOpts,
              );
            }
            if (command.pulse) pointer.pulse(command.effect, command.detail);
          } else if (target) {
            this.showOperationPointer(
              target,
              command.action,
              command.pulse,
              {
                x: command.x,
                y: command.y,
              },
              command.effect,
              command.detail,
            );
          }
        } else {
          pointer?.setAction(command.action, {
            ...(command.effect === undefined ? {} : { effect: command.effect }),
            ...(command.detail === undefined ? {} : { detail: command.detail }),
          });
          if (command.pulse) pointer?.pulse(command.effect, command.detail);
        }
        if (command.dwell) await this.dwellForDemoPointer(signal);
        return { shown: true };
      }
      case "verifyElementHit": {
        const element = this.resolve(command.index, command.revision);
        const hitDoc = element.ownerDocument;
        const localRect = element.getBoundingClientRect();
        const topRect = elementTopViewportRect(element, this.document);
        const hitX =
          hitDoc === this.document ? command.x : command.x - (topRect.left - localRect.left);
        const hitY =
          hitDoc === this.document ? command.y : command.y - (topRect.top - localRect.top);
        let hit = deepElementFromPoint(hitDoc, hitX, hitY);
        if (!isAcceptableElementHit(element, hit) && command.dismissActiveInput === true) {
          const active = this.document.activeElement;
          const isModalBlocker =
            hit !== null &&
            (hit.tagName === "IFRAME" ||
              hit.closest(
                "[aria-modal='true'], [role='alertdialog'], [role='dialog'], dialog[open]",
              ) !== null);
          if (
            !isModalBlocker &&
            active instanceof HTMLElement &&
            active !== element &&
            !active.contains(element) &&
            !element.contains(active) &&
            (active instanceof HTMLInputElement ||
              active instanceof HTMLTextAreaElement ||
              active.getAttribute("role") === "combobox")
          ) {
            active.blur();
            hit = deepElementFromPoint(this.document, command.x, command.y);
          }
        }
        if (!isAcceptableElementHit(element, hit)) {
          if (hit && !isExtensionMutationTarget(hit)) {
            const blockerDesc = hitDescription(hit);
            const blockerText = (hit.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 60);
            const detail = blockerText ? `${blockerDesc} ("${blockerText}")` : blockerDesc;
            throw new PageControlError(
              "STALE_TARGET",
              `目标元素被 ${detail} 遮挡（covered by ${detail}）；请先关闭遮挡层或刷新页面快照后重试`,
            );
          }
          throw new PageControlError(
            "STALE_TARGET",
            "The target is covered or changed; refresh the page snapshot before retrying",
          );
        }
        return { verified: true };
      }
      case "verifyElementFocus": {
        let focused = this.document.activeElement;
        while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
        if (command.index === undefined) {
          if (
            !focused ||
            ((focused === this.document.body || focused === this.document.documentElement) &&
              !textEditable(focused))
          ) {
            throw new PageControlError(
              "STALE_TARGET",
              "当前页面没有聚焦的可输入元素，请先用 idx 指定或点击输入框后重试",
            );
          }
          const frameEditable = editableIframeTarget(focused);
          const effectiveTarget = frameEditable ?? focused;
          if (
            command.allowSensitive !== true &&
            (isSensitiveField(focused) || isSensitiveField(effectiveTarget))
          ) {
            throw new PageControlError("PERMISSION_DENIED", "敏感字段需要用户直接输入");
          }
          if (frameEditable) {
            const frameActive = (focused as HTMLIFrameElement).contentDocument?.activeElement;
            if (frameActive !== frameEditable && !frameEditable.contains(frameActive ?? null)) {
              frameEditable.focus();
            }
            return { verified: true };
          }
          if (isCrossOriginIframe(focused)) {
            return { verified: true };
          }
          if (
            !textEditable(focused) ||
            focused.matches(":disabled") ||
            focused.getAttribute("aria-disabled") === "true" ||
            ((isInputElementCrossRealm(focused) || isTextAreaElementCrossRealm(focused)) &&
              focused.readOnly)
          ) {
            throw new PageControlError("PERMISSION_DENIED", "目标不是可编辑文本控件");
          }
          return { verified: true };
        }
        const element = this.resolve(command.index, command.revision);
        const frameEditable = editableIframeTarget(element);
        if (
          !focused ||
          (command.allowSensitive !== true &&
            (isSensitiveField(focused) ||
              isSensitiveField(element) ||
              (frameEditable ? isSensitiveField(frameEditable) : false)))
        )
          throw new PageControlError("PERMISSION_DENIED", "敏感字段需要用户直接输入");
        if (frameEditable && focused === element) {
          const frameActive = (element as HTMLIFrameElement).contentDocument?.activeElement;
          if (frameActive !== frameEditable && !frameEditable.contains(frameActive ?? null)) {
            frameEditable.focus();
          }
          return { verified: true };
        }
        const withinEditor =
          element instanceof HTMLElement &&
          element.isContentEditable &&
          focused instanceof HTMLElement &&
          focused.isContentEditable &&
          element.contains(focused);
        const comboboxAssociated = (() => {
          if (element.getAttribute("role") !== "combobox") return false;
          if (element.contains(focused)) return true;
          const ownedIds = [
            element.getAttribute("aria-controls"),
            element.getAttribute("aria-owns"),
          ]
            .filter((v): v is string => Boolean(v))
            .flatMap((v) => v.trim().split(/\s+/u));
          for (const id of ownedIds) {
            const controlled = this.document.getElementById(id);
            if (controlled && (controlled === focused || controlled.contains(focused))) {
              return true;
            }
          }
          const parent = element.parentElement;
          if (
            parent &&
            parent !== this.document.body &&
            parent !== this.document.documentElement &&
            parent.tagName !== "MAIN" &&
            parent.contains(focused)
          ) {
            return true;
          }
          return false;
        })();
        const comboboxRedirected =
          comboboxAssociated &&
          textEditable(focused) &&
          !focused.matches(":disabled") &&
          focused.getAttribute("aria-disabled") !== "true" &&
          !(
            (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) &&
            focused.readOnly
          );
        if (focused !== element && !withinEditor && !comboboxRedirected)
          throw new PageControlError("STALE_TARGET", "输入焦点已变化，请重新读取页面");
        if (
          (!comboboxRedirected && !textEditable(element)) ||
          element.matches(":disabled") ||
          element.getAttribute("aria-disabled") === "true" ||
          ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
            element.readOnly)
        )
          throw new PageControlError("PERMISSION_DENIED", "目标不是可编辑文本控件");
        return { verified: true };
      }
      case "observeClickDiff": {
        let targetEl: Element | undefined;
        if (command.index !== undefined) {
          try {
            targetEl = this.resolve(command.index, command.revision);
          } catch {
            targetEl = undefined;
          }
        }
        const formatClickDiff = (delta: ActionCausalDelta) => ({
          added: delta.added,
          ...(delta.targetState ? { targetState: delta.targetState } : {}),
          ...(delta.toasts ? { toasts: delta.toasts } : {}),
          ...(delta.validationErrors ? { validationErrors: delta.validationErrors } : {}),
          ...(delta.network ? { network: delta.network } : {}),
          ...(delta.urlChanged ? { urlChanged: delta.urlChanged } : {}),
          ...(delta.focusMovedTo ? { focusMovedTo: delta.focusMovedTo } : {}),
        });
        if (command.phase === "start") {
          this.humanTakeoverGuard?.suppressFor(3_000);
          this.operationPointer?.root.setAttribute("data-passthrough", "1");
          this.startClickDiffObserver(targetEl);
          return { started: true };
        }
        if (command.phase === "collect") {
          this.humanTakeoverGuard?.endSuppression(350);
          this.operationPointer?.root.removeAttribute("data-passthrough");
          if (this.document.visibilityState === "hidden") {
            this.pendingClickDiff?.dispose();
            this.pendingClickDiff = undefined;
            return { added: [] };
          }
          const active = this.pendingClickDiff;
          if (!active) return { added: [] };
          return formatClickDiff(await active.collect(command.settleMs));
        }
        if (this.document.visibilityState === "hidden") {
          return { added: [] };
        }
        this.startClickDiffObserver(targetEl);
        const active = this.pendingClickDiff;
        return active ? formatClickDiff(await active.collect(command.settleMs)) : { added: [] };
      }
      case "getPageText": {
        if (
          typeof input === "object" &&
          input !== null &&
          Object.keys(input).every((key) => key === "type" || key === "maxChars")
        ) {
          return pageText(this.document, command.maxChars ?? 12_000);
        }
        return this.pageContent.read(command);
      }
      case "resolveText":
        return this.pageContent.resolve(command);
      case "extractReadableContent": {
        const targetElement =
          command.scope === "element" && command.index !== undefined
            ? this.resolve(command.index, command.revision)
            : undefined;
        return extractReadablePageContent(this.document, {
          scope: command.scope,
          ...(command.selector === undefined ? {} : { selector: command.selector }),
          ...(targetElement === undefined ? {} : { targetElement }),
          embedImages: command.embedImages,
          maxPendingImages: command.maxPendingImages,
        });
      }
      case "getPageHtml":
        return pageHtml(this.document, command.selector, command.maxLength, command.offset);
      case "getMouseActivity":
        return this.mouseActivity.snapshot(command.limit);
      case "resolveTextQuote":
        return createTextQuoteForText(command.text, this.document.body);
      case "retainPageResource": {
        if (!command.authorizedResourceRefs.includes(command.ref)) {
          throw new PageControlError("PERMISSION_DENIED", "页面资源未被主 Agent 授权");
        }
        const release = this.pageContent.retain(command.ref, {
          ownerConvId: command.ownerConvId,
          ...(command.pageKey === undefined ? {} : { pageKey: command.pageKey }),
        });
        const leaseId = `page_lease_${crypto.randomUUID()}`;
        this.pageResourceLeases.set(leaseId, release);
        return { leaseId };
      }
      case "releasePageResource": {
        const release = this.pageResourceLeases.get(command.leaseId);
        if (!release) return { released: false };
        this.pageResourceLeases.delete(command.leaseId);
        release();
        return { released: true };
      }
      case "resolveAnnotationTarget":
        return this.pageContent.resolveAnnotationTarget({
          kind: command.kind,
          ref: command.ref,
          ownerConvId: command.ownerConvId,
          ...(command.pageKey === undefined ? {} : { pageKey: command.pageKey }),
          authorizedResourceRefs: command.authorizedResourceRefs,
        });
      case "renderPageAnnotations": {
        if (command.action === "beginReconcile") {
          this.pendingPageAnnotationReconcile = {
            batchId: command.batchId as string,
            records: new Map(),
          };
          return { staged: true };
        }
        if (command.action === "appendReconcile") {
          const pending = this.pendingPageAnnotationReconcile;
          if (!pending || pending.batchId !== command.batchId) {
            throw new PageControlError("STALE_TARGET", "页面标注加载已被更新任务取代");
          }
          for (const record of command.records ?? []) {
            pending.records.set(record.id, record);
          }
          return { staged: true, count: pending.records.size };
        }
        if (command.action === "commitReconcile") {
          const pending = this.pendingPageAnnotationReconcile;
          if (!pending || pending.batchId !== command.batchId) {
            throw new PageControlError("STALE_TARGET", "页面标注加载已被更新任务取代");
          }
          this.pageAnnotations.clear();
          for (const [id, record] of pending.records) {
            this.pageAnnotations.set(id, record);
          }
          this.pendingPageAnnotationReconcile = undefined;
          const results = this.pageAnnotationRenderer.render(
            [...this.pageAnnotations.values()],
            this.document.body,
          );
          return { coverage: { storage: true, dom: true }, results };
        }
        if (command.action === "clear") {
          this.pendingPageAnnotationReconcile = undefined;
          if (command.id === undefined) {
            this.pageAnnotations.clear();
          } else {
            this.pageAnnotations.delete(command.id);
          }
        } else if (command.action === "reconcile") {
          this.pendingPageAnnotationReconcile = undefined;
          this.pageAnnotations.clear();
          for (const record of command.records ?? []) this.pageAnnotations.set(record.id, record);
        }
        if (command.action === "verify") {
          return {
            ok: true,
            coverage: { storage: true, dom: true },
            results: this.pageAnnotationRenderer.verify(command.records ?? [], this.document.body),
          };
        }
        const recordsToRender =
          command.action === "reveal" && command.records !== undefined
            ? command.records
            : [...this.pageAnnotations.values()];
        const results = this.pageAnnotationRenderer.render(recordsToRender, this.document.body);
        if (command.action === "reveal") {
          const record =
            command.id === undefined
              ? undefined
              : (command.records?.find((candidate) => candidate.id === command.id) ??
                this.pageAnnotations.get(command.id));
          const mark = record
            ? [...this.document.querySelectorAll<HTMLElement>("[data-duoflow-annotation-v3]")].find(
                (candidate) => candidate.dataset.duoflowAnnotationV3 === record.id,
              )
            : undefined;
          mark?.scrollIntoView?.({
            block: "center",
            behavior: preferredScrollBehavior(this.document.defaultView),
          });
          return {
            ok: true,
            revealed: Boolean(mark),
            coverage: { storage: true, dom: true },
            results,
          };
        }
        return { ok: true, coverage: { storage: true, dom: true }, results };
      }
      case "renderReadingAid": {
        this.researchAnchors.set(command.record.id, command.record);
        const unresolved = this.researchAnchorRenderer.render(
          [...this.researchAnchors.values()],
          this.document.body,
        );
        if (unresolved.some(({ id }) => id === command.record.id)) {
          this.researchAnchors.delete(command.record.id);
          this.researchAnchorRenderer.render(
            [...this.researchAnchors.values()],
            this.document.body,
          );
          throw new PageControlError("NOT_FOUND", "The reading aid text could not be located");
        }
        notifyReadingAidChange(this.document, { action: "upsert", record: command.record });
        return { rendered: true, count: this.researchAnchors.size };
      }
      case "clearReadingAid": {
        let removed = 0;
        for (const id of command.ids) {
          if (this.researchAnchors.delete(id)) removed += 1;
        }
        this.researchAnchorRenderer.render([...this.researchAnchors.values()], this.document.body);
        notifyReadingAidChange(this.document, { action: "remove", ids: command.ids });
        return { removed };
      }
      case "revealResearchAnchor": {
        const detail: { id: string; revealed: boolean } = { id: command.id, revealed: false };
        this.document.defaultView?.dispatchEvent(new CustomEvent("__wa_rar", { detail }));
        return { revealed: detail.revealed };
      }
      case "wait":
        await new Promise((resolve) => setTimeout(resolve, command.milliseconds));
        return { waited: command.milliseconds };
      case "observeMonitor":
        return observeMonitor(this.document, command.selector);
      case "validatePasswordTarget": {
        const inputs = command.selectors.map((selector) =>
          resolveUserPasswordTarget(this.document, selector),
        );
        if (new Set(inputs).size !== inputs.length) throw new Error("多个密码字段不能填写同一目标");
        return { valid: true };
      }
      case "waitFor": {
        const started = Date.now();
        const matches = () => {
          let element: Element | null;
          try {
            element = this.document.querySelector(command.selector);
          } catch {
            throw new PageControlError("NOT_FOUND", "The wait selector is invalid");
          }
          if (command.state === "present") return element !== null;
          if (command.state === "gone") return element === null;
          if (command.state === "visible") return element !== null && isVisible(element);
          if (command.state === "hidden") return element !== null && !isVisible(element);
          return element !== null && isClickableTargetReady(this.document, element);
        };
        while (!matches() && Date.now() - started < command.timeout) {
          await abortableDelay(
            Math.min(command.poll, Math.max(0, command.timeout - (Date.now() - started))),
            this.lifetime.signal,
          );
        }
        const elapsed = Date.now() - started;
        return {
          matched: matches(),
          state: command.state,
          elapsed: command.timeout === 0 ? 0 : elapsed,
        };
      }
      case "storage": {
        if (command.area === "cookie") {
          const entries = cookieEntries(this.document);
          if (command.action === "list") {
            return { area: command.area, count: entries.length, entries };
          }
          if (command.action === "get") {
            return {
              area: command.area,
              key: command.key,
              exists: entries.some(({ key }) => key === command.key),
            };
          }
          if (command.action === "set") {
            this.document.cookie = `${encodeURIComponent(command.key ?? "")}=${encodeURIComponent(command.value ?? "")}; path=/; max-age=31536000; SameSite=Lax`;
            return { area: command.area, set: command.key };
          }
          const targets =
            command.action === "clear" ? entries.map(({ key }) => key) : [command.key];
          for (const key of targets) {
            if (key) {
              this.document.cookie = `${encodeURIComponent(key)}=; path=/; max-age=0; SameSite=Lax`;
            }
          }
          return command.action === "clear"
            ? { area: command.area, cleared: targets.length }
            : { area: command.area, removed: command.key };
        }
        const storage =
          command.area === "sessionStorage"
            ? this.document.defaultView?.sessionStorage
            : this.document.defaultView?.localStorage;
        if (!storage) throw new PageControlError("NOT_FOUND", "Page storage is unavailable");
        if (command.action === "list") {
          const entries = storageEntries(storage, command.reveal === true);
          return { area: command.area, count: entries.length, entries };
        }
        if (command.action === "get") {
          const key = command.key ?? "";
          const value = storage.getItem(key);
          const exposed =
            value === null
              ? { value: null }
              : redactStorageValue(key, value, command.reveal === true);
          return {
            area: command.area,
            key: command.key,
            value: exposed.value,
            ...("redacted" in exposed ? { redacted: exposed.redacted } : {}),
          };
        }
        if (command.action === "set") {
          storage.setItem(command.key ?? "", command.value ?? "");
          return { area: command.area, set: command.key };
        }
        if (command.action === "remove") {
          storage.removeItem(command.key ?? "");
          return { area: command.area, removed: command.key };
        }
        const count = storage.length;
        storage.clear();
        return { area: command.area, cleared: count };
      }
      case "addElement": {
        const reference =
          command.parentIndex === undefined
            ? undefined
            : this.resolve(command.parentIndex, command.revision);
        return {
          modificationId: this.modifications.addElement(
            command.ownerId,
            reference,
            command.position,
            command.element,
          ),
        };
      }
      case "addHtml": {
        let anchor: Element | undefined;
        if (command.anchorIndex !== undefined) {
          anchor = this.resolve(command.anchorIndex, command.revision);
        } else if (command.anchorSelector !== undefined) {
          try {
            anchor = this.document.querySelector(command.anchorSelector) ?? undefined;
          } catch {
            throw new PageControlError("NOT_FOUND", "The HTML anchor selector is invalid");
          }
          if (!anchor) throw new PageControlError("NOT_FOUND", "The HTML anchor was not found");
        }
        return {
          modificationId: this.modifications.addHtml(
            command.ownerId,
            anchor,
            command.position,
            command.html,
          ),
        };
      }
      case "removeElement":
        return {
          modificationId: this.modifications.removeElement(
            command.ownerId,
            this.resolve(command.index, command.revision),
          ),
        };
      case "setStyle":
        return {
          modificationId: this.modifications.setStyle(
            command.ownerId,
            this.resolve(command.index, command.revision),
            command.styles,
          ),
        };
      case "injectCss":
        return { modificationId: this.modifications.injectCss(command.ownerId, command.css) };
      case "createUi": {
        let anchor: Element | undefined;
        if (command.anchorIndex !== undefined && command.revision !== undefined) {
          anchor = this.resolve(command.anchorIndex, command.revision);
        } else if (command.anchorSelector !== undefined) {
          try {
            anchor = this.document.querySelector(command.anchorSelector) ?? undefined;
          } catch {
            throw new PageControlError("NOT_FOUND", "The UI anchor selector is invalid");
          }
          if (!anchor) throw new PageControlError("NOT_FOUND", "The UI anchor was not found");
        }
        return {
          modificationId: this.modifications.createUi(
            command.ownerId,
            command.spec,
            anchor,
            command.position,
            command.ownerConversationId,
            command.ownerRunId,
          ),
        };
      }
      case "cleanupModifications":
        return { removed: this.modifications.cleanup(command.ownerId) };
      case "networkLog":
        if (command.action === "clear") return this.network.clear();
        if (command.action === "inspect") {
          if (!command.networkId) {
            throw new PageControlError("NOT_FOUND", "inspect 操作需要指定 networkId");
          }
          return this.network.inspect({
            networkId: command.networkId,
            ...(command.jsonPath === undefined ? {} : { jsonPath: command.jsonPath }),
            ...(command.fields === undefined ? {} : { fields: command.fields }),
            ...(command.sampleLimit === undefined ? {} : { sampleLimit: command.sampleLimit }),
            ...(command.includeFullProjected === undefined
              ? {}
              : { includeFullProjected: command.includeFullProjected }),
          });
        }
        return this.network.read({
          ...(command.entryType === undefined ? {} : { type: command.entryType }),
          limit: command.limit,
          ...(command.urlIncludes === undefined ? {} : { urlIncludes: command.urlIncludes }),
          ...(command.method === undefined ? {} : { method: command.method }),
          ...(command.statusRange === undefined ? {} : { statusRange: command.statusRange }),
          ...(command.sinceMs === undefined ? {} : { sinceMs: command.sinceMs }),
          ...(command.hasJsonBody === undefined ? {} : { hasJsonBody: command.hasJsonBody }),
        });
      case "replayObservedGet":
        try {
          return await this.network.replayObservedGet(
            {
              networkId: command.networkId,
              queryVariants: command.queryVariants,
              ...(command.jsonPath === undefined ? {} : { jsonPath: command.jsonPath }),
              ...(command.fields === undefined ? {} : { fields: command.fields }),
              maxConcurrency: command.maxConcurrency,
              ...(command.includeFullMerged === undefined
                ? {}
                : { includeFullMerged: command.includeFullMerged }),
            },
            this.operationSignal(signal),
          );
        } catch (error) {
          if (error instanceof NetworkReplayError) {
            throw new PageControlError(error.code, error.message);
          }
          throw error;
        }
      case "verifyCode":
        return verifyInSandbox(this.document, {
          signal: signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
          kind: command.kind,
          source: command.source,
          timeout: command.timeout,
          visual: command.visual,
          ...(command.width === undefined ? {} : { width: command.width }),
          ...(command.height === undefined ? {} : { height: command.height }),
        });
      case "closeVerification":
        return { closed: closeSandboxVerification(this.document, command.id) };
      case "scrollVerification":
        return scrollSandboxVerification(
          this.document,
          command.id,
          command.left,
          command.top,
          signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
        ).then(({ left, top }) => ({ scrolled: true, left, top }));
      case "managePageAutomations":
        return (
          this.pageAutomation?.manage(command.command as PageAutomationCommand, {
            ...(command.command.confirmed === undefined
              ? {}
              : { confirmed: command.command.confirmed }),
          }) ?? { ok: false, code: "unavailable", error: "页面自动化未在当前文档启用" }
        );
      case "manageLifecycleHooks":
        return (
          this.lifecycleHooks?.manage(command.command as LifecycleHookCommand, {
            ...(command.command.confirmed === undefined
              ? {}
              : { confirmed: command.command.confirmed }),
          }) ?? { ok: false, code: "unavailable", error: "生命周期 Hook 未在当前文档启用" }
        );
      case "manageSkillRecording":
        return this.manageSkillRecording(command);
      case "batchActions":
        return this.executeBatchActions(command, signal);
      case "guideOverlay": {
        const overlay = this.getCoachOverlay();
        if (command.action === "clear") {
          return overlay.clear();
        }
        const resolvedSteps = (command.steps ?? []).map((step, i) => ({
          number: i + 1,
          idx: step.idx,
          element: this.resolve(step.idx, step.revision ?? command.revision),
          label: step.label,
          note: step.note,
          allowExecute: step.allowExecute,
        }));
        return overlay.show(resolvedSteps, command.title);
      }
      case "exclusiveControl": {
        if (command.action === "reportFailure") {
          const outcome = this.humanTakeoverGuard?.recordActionFailure({
            ...(command.actionName === undefined ? {} : { action: command.actionName }),
            ...(command.code === undefined ? {} : { code: command.code }),
            ...(command.detail === undefined ? {} : { message: command.detail }),
          });
          return (
            outcome ?? {
              humanInterference: false,
              promptOpened: false,
              mode: "coexisting",
            }
          );
        }
        const guard = this.getHumanTakeoverGuard();
        if (!guard) {
          return {
            granted: false,
            mode: "coexisting",
            reason: command.reason ?? "agent_requested",
          };
        }
        return guard.requestExclusiveControl({
          ...(command.reason === undefined ? {} : { reason: command.reason }),
          ...(command.detail === undefined ? {} : { detail: command.detail }),
          signal: this.operationSignal(signal),
        });
      }
    }
  }

  private async executeBatchActions(
    command: BatchActionsCommand,
    signal?: AbortSignal,
  ): Promise<BatchActionsOutcome> {
    return runBatchActions(
      {
        document: this.document,
        network: this.network,
        humanTakeoverGuard: this.humanTakeoverGuard,
        operationSignal: (sig) => this.operationSignal(sig),
        input: (cmd) => this.input(cmd),
        click: (cmd, sig) => this.click(cmd, sig),
        execute: (inp, sig) => this.execute(inp, sig),
        resolve: (idx, rev) => this.resolve(idx, rev),
        resolveActiveInputTarget: () => this.resolveActiveInputTarget(),
        getOperationPointer: () => this.getOperationPointer(),
        showOperationPointer: (el, act, pulse, pt, eff, det) =>
          this.showOperationPointer(el, act, pulse, pt, eff, det),
        hideOperationPointer: () => this.hideOperationPointer(),
      },
      command,
      signal,
    );
  }

  private drag(command: DragCommand): void {
    const source = this.resolve(command.sourceIndex, command.revision);
    if (command.targetIndex !== undefined) {
      const target = this.resolve(command.targetIndex, command.revision);
      if (this.operationPointer) this.operationPointer.highlightElement(target, "拖拽");
      else this.showOperationPointer(target, "拖拽");
      dragElement(source, target, command.mode);
      return;
    }
    const bounds = source.getBoundingClientRect();
    const target = this.document.elementFromPoint?.(
      bounds.left + bounds.width / 2 + command.deltaX,
      bounds.top + bounds.height / 2 + command.deltaY,
    );
    if (!target) throw new PageControlError("NOT_FOUND", "The drag destination is unavailable");
    if (this.operationPointer) this.operationPointer.highlightElement(target, "拖拽");
    else this.showOperationPointer(target, "拖拽");
    dragElement(source, target, command.mode);
  }

  private showOperationPointerForDrag(command: DragCommand): void {
    const source = this.resolve(command.sourceIndex, command.revision);
    this.showOperationPointer(source, "拖拽");
  }

  private visualGroundingHost(): VisualGroundingHost {
    return {
      document: this.document,
      documentId: this.documentId,
      getRevision: () => this.revision,
      getElements: () => this.elements,
      getSnapshotHistory: () => this.snapshotHistory,
      lastVisualRegions: this.lastVisualRegions,
      setLastVisualGroundingViewport: (vp) => {
        this.lastVisualGroundingViewport = vp;
      },
      refreshSnapshot: (opts) => {
        this.snapshot(opts);
      },
    };
  }

  private pointerActionsHost(): PointerActionsHost {
    return {
      document: this.document,
      network: this.network,
      coordinateTargetTokens: this.coordinateTargetTokens,
      getLastVisualGroundingViewport: () => this.lastVisualGroundingViewport,
      operationSignal: (sig) => this.operationSignal(sig),
      getOperationPointer: () => this.getOperationPointer(),
      showOperationPointer: (el, act, pulse, pt, eff, det) =>
        this.showOperationPointer(el, act, pulse, pt, eff, det),
      hideOperationPointer: () => this.hideOperationPointer(),
      dwellForDemoPointer: (sig) => this.dwellForDemoPointer(sig),
      findNearbyInteractiveCandidates: (x, y, r) => this.findNearbyInteractiveCandidates(x, y, r),
    };
  }

  private getVisionMasks() {
    return computeVisionMasks(this.document);
  }

  private getVisualMarks(
    options: {
      level?: "overview" | "detail";
      maxMarks?: number;
      refresh?: "always" | "auto";
      regionId?: string;
      region?: { x: number; y: number; width: number; height: number };
    } = {},
  ) {
    return computeVisualMarks(this.visualGroundingHost(), options);
  }

  private findNearbyInteractiveCandidates(
    clientX: number,
    clientY: number,
    maxRadiusPx = 72,
  ): NearbyInteractiveCandidate[] {
    return findNearbyInteractiveCandidatesHelper(
      this.visualGroundingHost(),
      clientX,
      clientY,
      maxRadiusPx,
    );
  }

  private async dragPath(
    command: DragPathCommand,
    signal?: AbortSignal,
  ): Promise<{ dragged: true; dispatchedPoints: number }> {
    return executeDragPath(this.pointerActionsHost(), command, signal);
  }

  private async clickAt(command: ClickAtCommand, signal?: AbortSignal): Promise<ClickOutcome> {
    return executeClickAt(this.pointerActionsHost(), command, signal);
  }

  private resolveClickAt(command: ResolveClickAtCommand): {
    target: Element;
    actionTarget: Element;
    clientX: number;
    clientY: number;
    resolution: ClickAtTargetResolution;
  } {
    return resolveClickAtTarget(this.pointerActionsHost(), command);
  }

  private async observeClickEffect(
    target: Element,
    dispatch: () => boolean | undefined,
    hit?: string,
    canNavigateCurrentTab = false,
  ): Promise<ClickOutcome> {
    return observeElementClickEffect(
      this.document,
      this.network,
      target,
      dispatch,
      hit,
      canNavigateCurrentTab,
    );
  }

  private resolveUploadInput(
    command:
      | Extract<PageCommand, { type: "uploadFiles" }>
      | Extract<PageCommand, { type: "prepareUploadTarget" }>,
  ): HTMLInputElement {
    let candidate: Element | null = null;
    if (command.target?.selector) {
      let matches: Element[];
      try {
        matches = [...this.document.querySelectorAll(command.target.selector)];
      } catch {
        throw new PageControlError("NOT_FOUND", "上传控件 selector 无效");
      }
      if (matches.length !== 1) {
        throw new PageControlError("NOT_FOUND", "上传控件 selector 必须唯一匹配一个元素");
      }
      candidate = matches[0] ?? null;
    } else if (command.index !== undefined) {
      candidate = this.resolve(command.index, command.revision);
    } else if (command.target) {
      const label = command.target.label?.replace(/\s+/gu, " ").trim().toLowerCase();
      const name = command.target.name?.trim().toLowerCase();
      const accept = command.target.accept?.replace(/\s+/gu, "").toLowerCase();
      const matches = [...this.document.querySelectorAll('input[type="file"]')].filter(
        (element) => {
          const input = element as HTMLInputElement;
          const accessibleName = uploadInputName(input).toLowerCase();
          const inputName = (input.getAttribute("name") ?? "").trim().toLowerCase();
          const inputAccept = (input.getAttribute("accept") ?? "")
            .replace(/\s+/gu, "")
            .toLowerCase();
          return (
            (!label || accessibleName.includes(label)) &&
            (!name || inputName === name) &&
            (!accept || inputAccept === accept)
          );
        },
      );
      if (matches.length > 1) {
        throw new PageControlError(
          "NOT_FOUND",
          "匹配到多个上传控件，请提供更精确的 target.selector 或 target.name",
        );
      }
      candidate = matches[0] ?? null;
    }
    const input = asUploadInput(candidate);
    if (!input || !this.document.contains(input)) {
      throw new PageControlError("NOT_FOUND", "找不到当前文档中的 input[type=file]");
    }
    return input;
  }

  private prunePendingUploadTargets(): void {
    const now = Date.now();
    for (const [token, pending] of this.pendingUploadTargets) {
      if (pending.expiresAt <= now || !this.document.contains(pending.element)) {
        this.pendingUploadTargets.delete(token);
      }
    }
  }

  private manageSkillRecording(command: Extract<PageCommand, { type: "manageSkillRecording" }>) {
    this.skillRecordingConversationId = command.conversationId;
    if (!this.skillRecording) {
      const view = this.document.defaultView;
      if (!view) throw new PageControlError("PERMISSION_DENIED", "当前文档不支持演示录制");
      try {
        this.skillRecordingBar = createSkillRecordingBar({
          document: this.document,
          onPause: () => {
            this.skillRecording?.pause();
          },
          onResume: () => {
            this.skillRecording?.resume();
          },
          onFinish: (state) => {
            this.skillRecording?.pause();
            const detail: SkillRecordingFinishDetail = {
              conversationId: state.conversationId,
              recordingId: state.id,
              goal: state.goal,
              stepCount: state.steps.length,
            };
            view.dispatchEvent(new CustomEvent(SKILL_RECORDING_FINISH_EVENT, { detail }));
          },
          onCancel: () => {
            this.skillRecording?.cancel();
          },
        });
        this.skillRecording = createSkillRecordingController({
          document: this.document,
          window: view,
          storage: view.sessionStorage,
          getActiveConversationId: () => this.skillRecordingConversationId,
          onChange: (state) => this.skillRecordingBar?.update(state),
        });
        this.skillRecordingBar.update(this.skillRecording.state());
      } catch {
        this.skillRecordingBar?.dispose();
        this.skillRecordingBar = undefined;
        throw new PageControlError("PERMISSION_DENIED", "当前文档无法访问录制状态存储");
      }
    }
    this.skillRecording.conversationChanged(command.conversationId);
    const current = this.skillRecording.state();
    if (current && current.conversationId !== command.conversationId) {
      return {
        ok: false,
        code: "recording_session_mismatch",
        error: "演示录制属于另一个会话；请切回原会话后继续管理",
      };
    }
    if (command.action === "setArtifact") {
      if (!command.artifact) throw new PageControlError("PERMISSION_DENIED", "缺少录制文件信息");
      return this.skillRecording.setArtifact(command.artifact);
    }
    if (command.action === "cancel") {
      const expectedState = command.expectedState;
      if (
        !expectedState ||
        expectedState.recordingId !== (typeof current?.id === "string" ? current.id : null) ||
        expectedState.updatedAt !==
          (typeof current?.updatedAt === "number" ? current.updatedAt : null)
      ) {
        return {
          ok: false,
          code: "recording_changed",
          error: "演示录制状态在取消期间发生变化，请刷新状态后重试",
        };
      }
      return this.skillRecording.cancel();
    }
    if (command.action === "start") {
      return this.skillRecording.start({
        goal: command.goal ?? "",
        conversationId: command.conversationId,
      });
    }
    if (command.action === "status") return { ok: true, state: current };
    return this.skillRecording[command.action]();
  }

  private resolve(index: number, revision?: number): Element {
    const requestedRevision = revision ?? this.revision;
    const snapshotRecord = this.snapshotHistory.get(requestedRevision);
    const sameUrl =
      snapshotRecord !== undefined && this.document.location.href === snapshotRecord.url;

    if (revision !== undefined && revision !== this.revision) {
      // Safe element-level rebase across recent revisions when URL and element identity are unchanged.
      const historical = sameUrl ? snapshotRecord.entries.get(index) : undefined;
      if (
        historical?.element.isConnected &&
        historical.element.ownerDocument === this.document &&
        !historical.fingerprint.sensitive &&
        fingerprintsMatch(elementFingerprint(historical.element), historical.fingerprint)
      ) {
        return historical.element;
      }
      if (historical && sameUrl) {
        const rebound = findUniqueReboundElement(this.document, historical.fingerprint);
        if (rebound) {
          historical.element = rebound;
          return rebound;
        }
      }
      throw new PageControlError("STALE_TARGET", "The page snapshot is stale");
    }

    const element = this.elements.get(index);
    if (!element) throw new PageControlError("NOT_FOUND", "The page target index does not exist");
    if (!isOwnedByDocumentTree(element, this.document)) {
      // Safe React/Vue re-render rebind: only when same URL and strictly 1 unique semantic match exists.
      const currentEntry = sameUrl ? snapshotRecord.entries.get(index) : undefined;
      if (currentEntry) {
        const rebound = findUniqueReboundElement(this.document, currentEntry.fingerprint);
        if (rebound) {
          currentEntry.element = rebound;
          this.elements.set(index, rebound);
          return rebound;
        }
      }
      throw new PageControlError("STALE_TARGET", "The page target is no longer attached");
    }
    return element;
  }
}
