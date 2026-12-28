import { PRODUCT_NAME } from "@duoflow/brand";
import {
  type AgentRun,
  ConversationIdSchema,
  type SelectionToolbarOffset,
  SelectionToolbarOffsetSchema,
  type ShortcutSettings,
} from "@duoflow/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { COACH_STEP_EXECUTE_EVENT, type CoachStepExecuteDetail } from "../../content/coach-overlay";
import {
  SKILL_RECORDING_FINISH_EVENT,
  type SkillRecordingFinishDetail,
} from "../../content/skill-recording-bar";
import {
  type OperationPointerSessionSource,
  selectOperationPointerActivity,
} from "../../features/agent/operation-pointer-state";
import type { AgentSource, AgentStatusSummary } from "../../features/agent/source";
import {
  clampLauncher,
  createDefaultLauncher,
  type LauncherPosition,
  snapLauncher,
} from "../../features/chat/panel-geometry";
import {
  dismissToast,
  type PageToast,
  upsertToast,
} from "../../features/notifications/page-toasts";
import { forwardPageNotification } from "../../features/notifications/sidepanel-notifications";
import type { PublicSettingsSource } from "../../features/settings/public";
import type { ExtensionSource } from "../../features/shell/source";
import type { OpenSidePanelResult } from "../../platform/open-side-panel";
import type { SidePanelIntent } from "../../platform/side-panel-intent";
import { DEFAULT_SHORTCUTS, viewport } from "./overlay-helpers";

export interface UseOverlayShellStateOptions {
  agent: AgentSource | undefined;
  settings: PublicSettingsSource | undefined;
  extSource: ExtensionSource | undefined;
  operationPointerSource: OperationPointerSessionSource | undefined;
  openSidePanel: (intent?: SidePanelIntent) => Promise<OpenSidePanelResult>;
}

export function useOverlayShellState({
  agent,
  settings,
  extSource,
  operationPointerSource,
  openSidePanel,
}: UseOverlayShellStateOptions) {
  const [extensionEnabled, setExtensionEnabled] = useState(true);
  const [fabEnabled, setFabEnabled] = useState(true);
  const [configuredServerOrigin, setConfiguredServerOrigin] = useState<string | undefined>(
    undefined,
  );
  const [selectionToolbarEnabled, setSelectionToolbarEnabled] = useState(true);
  const [selectionToolbarOffset, setSelectionToolbarOffset] =
    useState<SelectionToolbarOffset | null>(null);
  const [holdToExplainEnabled, setHoldToExplainEnabled] = useState(true);
  const [shortcuts, setShortcuts] = useState<ShortcutSettings>(DEFAULT_SHORTCUTS);
  const [launcher, setLauncher] = useState<LauncherPosition>(() =>
    createDefaultLauncher(viewport()),
  );
  const launcherEdgeRef = useRef<"left" | "right">("right");
  const [pageViewportWidth, setPageViewportWidth] = useState(() => viewport().width);
  const [statusSummary, setStatusSummary] = useState<AgentStatusSummary>();
  const [toasts, setToasts] = useState<PageToast[]>([]);

  const pushPageToast = useCallback((kind: PageToast["kind"], title: string, key?: string) => {
    const toast: PageToast = {
      id: `page:${crypto.randomUUID()}`,
      ...(key ? { key } : {}),
      kind,
      title,
    };
    void forwardPageNotification(toast).then((delivered) => {
      if (!delivered) setToasts((current) => upsertToast(current, toast));
    });
  }, []);

  const dismissPageToast = useCallback((id: string) => {
    setToasts((current) => dismissToast(current, id));
  }, []);

  const clearPageToasts = useCallback(() => {
    setToasts([]);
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
      setConfiguredServerOrigin(loaded.status.serverOrigin);
      setSelectionToolbarEnabled(loaded.agent.selectionToolbarEnabled);
      setSelectionToolbarOffset(loaded.pageLayout.selectionToolbarOffset ?? null);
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
        const detail = event.detail as {
          extensionEnabled?: unknown;
          fabEnabled?: unknown;
          selectionToolbarEnabled?: unknown;
          selectionToolbarOffset?: unknown;
        };
        if (typeof detail.extensionEnabled === "boolean") {
          setExtensionEnabled(detail.extensionEnabled);
        }
        if (typeof detail.fabEnabled === "boolean") {
          setFabEnabled(detail.fabEnabled);
        }
        if (typeof detail.selectionToolbarEnabled === "boolean") {
          setSelectionToolbarEnabled(detail.selectionToolbarEnabled);
        }
        if ("selectionToolbarOffset" in detail) {
          if (detail.selectionToolbarOffset === null) {
            setSelectionToolbarOffset(null);
          } else {
            const parsedOffset = SelectionToolbarOffsetSchema.safeParse(
              detail.selectionToolbarOffset,
            );
            if (parsedOffset.success) {
              setSelectionToolbarOffset(parsedOffset.data);
            }
          }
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
    let ownerRunId: AgentRun["id"] | undefined;
    let ownerActive = false;
    let reconciling = false;
    let reconcileInterval: ReturnType<typeof setInterval> | undefined;
    const stopReconcileInterval = () => {
      if (reconcileInterval === undefined) return;
      clearInterval(reconcileInterval);
      reconcileInterval = undefined;
    };
    const clearOwnedPointer = () => {
      ownerRunId = undefined;
      ownerActive = false;
      stopReconcileInterval();
      operationPointerSource?.clear();
    };
    const ensureReconcileInterval = () => {
      if (reconcileInterval !== undefined || !operationPointerSource) return;
      reconcileInterval = setInterval(() => {
        if (document.visibilityState === "visible") {
          void reconcileOwnerRun();
        }
      }, 15_000);
    };
    const syncPointerForRun = (run: AgentRun | undefined) => {
      if (!operationPointerSource || !run) return;
      const localDocumentId = operationPointerSource.documentId;
      const matchesLocalDocument =
        localDocumentId === undefined || run.target?.documentId === localDocumentId;
      if (!matchesLocalDocument) {
        // The run owning this page's pointer switched tabs or rebound away: dismiss immediately
        // instead of leaving an orphaned pointer/glow on the previous tab.
        if (ownerRunId !== undefined && run.id === ownerRunId) {
          clearOwnedPointer();
        }
        return;
      }
      const activity = selectOperationPointerActivity({ main: run });
      // Do not let a historical completed run replay (e.g. after SW reconnect) clobber an active
      // run currently operating on this document.
      if (ownerActive && ownerRunId !== undefined && run.id !== ownerRunId && !activity.active) {
        return;
      }
      if (activity.active) {
        ownerRunId = run.id;
        ownerActive = true;
        ensureReconcileInterval();
      } else if (ownerRunId === undefined || run.id === ownerRunId) {
        ownerActive = false;
        stopReconcileInterval();
      }
      operationPointerSource.update(activity, {
        hide: hideOperationPointer,
        cancel: async () => {
          try {
            await agent.stop(run.id);
            return true;
          } catch {
            return false;
          }
        },
      });
    };
    const reconcileOwnerRun = async () => {
      if (cancelled || reconciling || !operationPointerSource || !ownerActive || !ownerRunId) {
        return;
      }
      const trackedRunId = ownerRunId;
      reconciling = true;
      try {
        if (typeof agent.get === "function") {
          const snapshot = await agent.get(trackedRunId);
          if (cancelled || ownerRunId !== trackedRunId || !ownerActive) return;
          if (!snapshot?.run) {
            clearOwnedPointer();
            return;
          }
          syncPointerForRun(snapshot.run);
          return;
        }
        if (typeof agent.current === "function") {
          const snapshot = await agent.current();
          if (cancelled || ownerRunId !== trackedRunId || !ownerActive) return;
          if (!snapshot?.run) {
            clearOwnedPointer();
            return;
          }
          if (snapshot.run.id === trackedRunId) {
            syncPointerForRun(snapshot.run);
          } else if (
            operationPointerSource.documentId !== undefined &&
            snapshot.run.target?.documentId !== operationPointerSource.documentId
          ) {
            clearOwnedPointer();
          }
        }
      } catch {
        if (!cancelled && ownerRunId === trackedRunId && ownerActive) {
          clearOwnedPointer();
        }
      } finally {
        reconciling = false;
      }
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
    const onPageHide = () => {
      if (ownerActive || ownerRunId !== undefined) clearOwnedPointer();
    };
    const onForegroundReconcile = () => {
      if (document.visibilityState === "visible") {
        void reconcileOwnerRun();
      }
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("focus", onForegroundReconcile);
    document.addEventListener("visibilitychange", onForegroundReconcile);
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
      stopReconcileInterval();
      if (summaryTimer !== undefined) clearTimeout(summaryTimer);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("focus", onForegroundReconcile);
      document.removeEventListener("visibilitychange", onForegroundReconcile);
      unsubscribe();
      if (ownerActive) operationPointerSource?.clear();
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

  useEffect(() => {
    if (!agent) return;
    const onCoachExecute = (event: Event) => {
      const detail = (event as CustomEvent<CoachStepExecuteDetail>).detail;
      if (!detail || typeof detail.label !== "string") return;
      const prompt = `请帮我执行刚才页面指引的第 ${detail.stepNumber} 步：「${detail.label}」（参考元素 idx=${detail.idx}，说明：${detail.note}）。只执行这一步并回报结果，执行后清除指引叠层。`;
      void agent.start(prompt).catch(() => undefined);
    };
    window.addEventListener(COACH_STEP_EXECUTE_EVENT, onCoachExecute);
    return () => window.removeEventListener(COACH_STEP_EXECUTE_EVENT, onCoachExecute);
  }, [agent]);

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

  const saveSelectionToolbarOffset = useCallback(
    (offset: SelectionToolbarOffset | null) => {
      setSelectionToolbarOffset(offset);
      void settings
        ?.patch({ pageLayout: { selectionToolbarOffset: offset } })
        .catch(() => undefined);
    },
    [settings],
  );

  const disableSelectionToolbar = useCallback(async () => {
    setSelectionToolbarEnabled(false);
    if (!settings?.patch) return true;
    try {
      await settings.patch({ agent: { selectionToolbarEnabled: false } });
      window.dispatchEvent(
        new CustomEvent("__wa_sc", { detail: { selectionToolbarEnabled: false } }),
      );
      return true;
    } catch {
      setSelectionToolbarEnabled(true);
      return false;
    }
  }, [settings]);

  return {
    extensionEnabled,
    fabEnabled,
    configuredServerOrigin,
    selectionToolbarEnabled,
    selectionToolbarOffset,
    holdToExplainEnabled,
    shortcuts,
    launcher,
    pageViewportWidth,
    statusSummary,
    toasts,
    pushPageToast,
    dismissPageToast,
    clearPageToasts,
    triggerOpenSidePanel,
    saveLauncherPosition,
    saveSelectionToolbarOffset,
    disableSelectionToolbar,
  };
}
