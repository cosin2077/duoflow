import type { ShortcutSettings } from "@web-assist/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Select } from "../../platform/ui/Select";

import { useUiRoot } from "../../platform/ui/ui-root";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import { extensionVersion } from "./model";
import { PageDismissConfirmation } from "./PageDismissConfirmation";
import {
  applyPublicSettingsSnapshotPatch,
  chromePublicSettingsSource,
  type PublicSettingsPatch,
  type PublicSettingsSnapshot,
  type PublicSettingsSource,
} from "./public";
import { SettingsCloseConfirmation } from "./SettingsCloseConfirmation";
import { SettingsHeader } from "./SettingsHeader";
import { ShortcutsView } from "./ShortcutsView";

const LOAD_ERROR = "无法读取页面设置，请重试";
const SAVE_ERROR = "页面设置保存失败，请重试";
const TRUSTED_SETTINGS_ERROR = "无法打开完整设置，请重试";

function applyPendingPatches(
  settings: PublicSettingsSnapshot,
  patches: readonly PublicSettingsPatch[],
): PublicSettingsSnapshot {
  let current = settings;
  for (const patch of patches) {
    current = applyPublicSettingsSnapshotPatch(current, patch);
  }
  return current;
}

function publicShortcutSettings(settings: PublicSettingsSnapshot["shortcuts"]): ShortcutSettings {
  return {
    ...settings,
    hostSelectionBySite: {},
  };
}

function safeShortcutPatch(settings: ShortcutSettings): PublicSettingsPatch["shortcuts"] {
  return {
    panel: settings.panel,
    maximizePanel: settings.maximizePanel,
    translate: settings.translate,
    highlight: settings.highlight,
    note: settings.note,
    screenshot: settings.screenshot,
    screenshotMode: settings.screenshotMode,
    highlightEngine: settings.highlightEngine,
    highlightColor: settings.highlightColor,
    noteColor: settings.noteColor,
  };
}

export function SettingsShell({
  source = chromePublicSettingsSource,
  onClose,
  onOpenTrustedSettings,
  trigger,
  onDismissPage,
  onOpacityPreview,
}: {
  source?: PublicSettingsSource;
  onClose(): void;
  onOpenTrustedSettings?: () => void | Promise<void>;
  trigger?: HTMLElement | null;
  onDismissPage?: () => void;
  onOpacityPreview?: (value: number) => void;
}) {
  const uiRoot = useUiRoot();
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);
  const [settings, setSettings] = useState<PublicSettingsSnapshot>();
  const [opacityPreview, setOpacityPreview] = useState<number>();
  const [loadError, setLoadError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [trustedSettingsError, setTrustedSettingsError] = useState<string>();
  const [closeConfirmation, setCloseConfirmation] = useState(false);
  const [dismissConfirmation, setDismissConfirmation] = useState(false);
  const [dismissRequested, setDismissRequested] = useState(false);
  const dismissAfterSave = useRef(false);
  const dismissRef = useRef(onDismissPage);
  dismissRef.current = onDismissPage;
  const closeAfterSave = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const confirmedSettings = useRef<PublicSettingsSnapshot | undefined>(undefined);
  const currentSettings = useRef<PublicSettingsSnapshot | undefined>(undefined);
  const pendingPatches = useRef<PublicSettingsPatch[]>([]);
  const failedPatch = useRef<PublicSettingsPatch | undefined>(undefined);
  const saveInFlight = useRef(false);
  const lifecycleRevision = useRef(0);
  const loadRevision = useRef(0);

  useEffect(() => {
    setPortalContainer(uiRoot.getOverlayContainer());
  }, [uiRoot]);

  const load = useCallback(() => {
    const lifecycle = lifecycleRevision.current;
    const revision = ++loadRevision.current;
    setLoadError(undefined);
    void Promise.resolve()
      .then(() => source.load())
      .then((next) => {
        if (lifecycle !== lifecycleRevision.current || revision !== loadRevision.current) {
          return;
        }
        confirmedSettings.current = next;
        currentSettings.current = next;
        setOpacityPreview(next.agent.panelOpacity);
        setSettings(next);
      })
      .catch(() => {
        if (lifecycle !== lifecycleRevision.current || revision !== loadRevision.current) {
          return;
        }
        setLoadError(LOAD_ERROR);
      });
  }, [source]);

  useEffect(() => {
    confirmedSettings.current = undefined;
    currentSettings.current = undefined;
    pendingPatches.current = [];
    failedPatch.current = undefined;
    closeAfterSave.current = false;
    dismissAfterSave.current = false;
    setCloseConfirmation(false);
    setDismissConfirmation(false);
    setDismissRequested(false);
    saveInFlight.current = false;
    setSettings(undefined);
    setSaveError(undefined);
    setSaveState("idle");
    load();
    return () => {
      lifecycleRevision.current += 1;
      loadRevision.current += 1;
      pendingPatches.current = [];
      closeAfterSave.current = false;
      failedPatch.current = undefined;
      saveInFlight.current = false;
    };
  }, [load]);

  const dialogRef = useManagedDialog<HTMLDivElement>(onClose, "[data-settings-shell-close]", {
    enabled: portalContainer !== null,
    modal: true,
    onEscape: (event) => {
      const editor = event
        .composedPath()
        .find(
          (node): node is HTMLElement =>
            node instanceof HTMLElement &&
            node.matches("input,textarea,select,[role='combobox'],[contenteditable='true']") &&
            node.closest(".wa-settings-shell") !== null,
        );
      if (editor) {
        editor.blur();
        return;
      }
      if (currentSettings.current?.agent.skipSettingsCloseConfirmation) {
        closeAfterSave.current = true;
        if (!saveInFlight.current && pendingPatches.current.length === 0 && !failedPatch.current)
          onClose();
        else setCloseConfirmation(true);
      } else setCloseConfirmation(true);
    },
    ...(trigger === undefined ? {} : { trigger }),
  });

  const processSaveQueue = useCallback(() => {
    const runNext = () => {
      if (saveInFlight.current || failedPatch.current !== undefined) return;
      const nextPatch = pendingPatches.current[0];
      if (nextPatch === undefined) {
        setSaveState((current) => (current === "saving" ? "saved" : current));
        return;
      }

      saveInFlight.current = true;
      const lifecycle = lifecycleRevision.current;
      void Promise.resolve()
        .then(() => source.patch(nextPatch))
        .then((next) => {
          if (lifecycle !== lifecycleRevision.current) return;
          if (pendingPatches.current[0] !== nextPatch) return;
          pendingPatches.current.shift();
          confirmedSettings.current = next;
          saveInFlight.current = false;
          const optimistic = applyPendingPatches(next, pendingPatches.current);
          currentSettings.current = optimistic;
          setSettings(optimistic);
          if (nextPatch.agent?.panelOpacity !== undefined) {
            setOpacityPreview(optimistic.agent.panelOpacity);
            onOpacityPreview?.(optimistic.agent.panelOpacity);
          }
          if (pendingPatches.current.length > 0) {
            setSaveState("saving");
            runNext();
          } else {
            setSaveState("saved");
            if (dismissAfterSave.current) {
              dismissAfterSave.current = false;
              dismissRef.current?.();
            } else if (closeAfterSave.current) {
              closeAfterSave.current = false;
              closeRef.current();
            }
          }
        })
        .catch(() => {
          if (lifecycle !== lifecycleRevision.current) return;
          if (pendingPatches.current[0] === nextPatch) {
            pendingPatches.current.shift();
          }
          saveInFlight.current = false;
          failedPatch.current = nextPatch;
          closeAfterSave.current = false;
          dismissAfterSave.current = false;
          setDismissRequested(false);
          const confirmed = confirmedSettings.current;
          if (confirmed !== undefined) {
            const optimistic = applyPendingPatches(confirmed, pendingPatches.current);
            currentSettings.current = optimistic;
            setSettings(optimistic);
            setOpacityPreview(optimistic.agent.panelOpacity);
            onOpacityPreview?.(optimistic.agent.panelOpacity);
          }
          setSaveState("error");
          setSaveError(SAVE_ERROR);
        });
    };

    runNext();
  }, [source, onOpacityPreview]);

  const patch = (nextPatch: PublicSettingsPatch) => {
    const previous = currentSettings.current;
    if (previous === undefined) return;
    const optimistic = applyPublicSettingsSnapshotPatch(previous, nextPatch);
    pendingPatches.current.push(nextPatch);
    currentSettings.current = optimistic;
    setSettings(optimistic);
    if (failedPatch.current === undefined) {
      setSaveError(undefined);
      setSaveState("saving");
      processSaveQueue();
    }
  };

  const retryFailedPatch = () => {
    const retry = failedPatch.current;
    if (retry === undefined) return;
    failedPatch.current = undefined;
    pendingPatches.current.unshift(retry);
    setSaveError(undefined);
    setSaveState("saving");
    processSaveQueue();
  };

  const openTrustedSettings = () => {
    setTrustedSettingsError(undefined);
    const operation = onOpenTrustedSettings ?? source.openTrustedSettings;
    if (operation === undefined) {
      setTrustedSettingsError(TRUSTED_SETTINGS_ERROR);
      return;
    }
    void Promise.resolve()
      .then(() => operation())
      .catch(() => {
        setTrustedSettingsError(TRUSTED_SETTINGS_ERROR);
      });
  };

  if (portalContainer === null) return null;
  return createPortal(
    <div
      ref={dialogRef}
      className="wa-settings-shell"
      role="dialog"
      aria-modal="true"
      aria-label="页面设置"
      data-settings-shell
    >
      {dismissConfirmation ? (
        <PageDismissConfirmation
          onCancel={() => {
            dismissAfterSave.current = false;
            setDismissRequested(false);
            setDismissConfirmation(false);
          }}
          onConfirm={() => {
            dismissAfterSave.current = true;
            setDismissRequested(true);
            closeAfterSave.current = false;
            if (failedPatch.current) retryFailedPatch();
            else if (!saveInFlight.current && pendingPatches.current.length === 0)
              dismissRef.current?.();
          }}
          saving={dismissRequested && saveState === "saving"}
          error={saveError}
        />
      ) : null}
      {closeConfirmation ? (
        <SettingsCloseConfirmation
          onCancel={() => {
            closeAfterSave.current = false;
            setCloseConfirmation(false);
          }}
          onConfirm={() => {
            closeAfterSave.current = true;
            if (
              !saveInFlight.current &&
              pendingPatches.current.length === 0 &&
              !failedPatch.current
            )
              closeRef.current();
          }}
          onDontRemind={() => {
            closeAfterSave.current = true;
            patch({ agent: { skipSettingsCloseConfirmation: true } });
          }}
          onRetry={() => {
            closeAfterSave.current = true;
            retryFailedPatch();
          }}
          saving={saveState === "saving"}
          error={saveError}
          canRemember={settings !== undefined}
        />
      ) : null}
      <div className="wa-settings-card">
        <SettingsHeader version={extensionVersion()} onClose={onClose} />
        {settings === undefined ? (
          <div className="wa-settings-shell-state">
            {loadError ? (
              <>
                <p role="alert">{loadError}</p>
                <button type="button" onClick={load}>
                  重试读取
                </button>
              </>
            ) : (
              <p role="status">正在读取页面设置</p>
            )}
          </div>
        ) : (
          <>
            <div className="wa-settings-shell-body">
              <section className="wa-settings-shell-status" aria-label="配置状态">
                <strong>{settings.status.providerConfigured ? "模型已配置" : "模型未配置"}</strong>
                <span>
                  {settings.status.enhancedControlEnabled ? "增强页面控制已启用" : "基础页面控制"}
                </span>
                <span>
                  {settings.status.companionEnabled
                    ? "Native Companion 已授权"
                    : "未授权 Companion"}
                </span>
              </section>

              <section className="wa-settings-shell-section" aria-labelledby="page-settings-title">
                <header className="wa-section-heading">
                  <WebAssistIcon name="settings" aria-hidden="true" />
                  <h2 id="page-settings-title">当前页面设置</h2>
                </header>
                <fieldset className="wa-settings-shell-density">
                  <legend>界面模式</legend>
                  {(["full", "mini"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={settings.agent.uiMode === mode}
                      onClick={() => patch({ agent: { uiMode: mode } })}
                    >
                      {mode === "full" ? "完整面板" : "迷你助手"}
                    </button>
                  ))}
                  {settings.agent.uiMode === "mini" ? <span>所有网页都改用这种界面</span> : null}
                </fieldset>
                <label className="wa-settings-opacity">
                  <span>面板不透明度：{opacityPreview ?? settings.agent.panelOpacity}%</span>
                  <input
                    type="range"
                    min="20"
                    max="100"
                    step="5"
                    aria-label="面板不透明度"
                    value={opacityPreview ?? settings.agent.panelOpacity}
                    onChange={(event) => {
                      const value = Number(event.currentTarget.value);
                      setOpacityPreview(value);
                      onOpacityPreview?.(value);
                    }}
                    onPointerUp={(event) =>
                      patch({ agent: { panelOpacity: Number(event.currentTarget.value) } })
                    }
                    onKeyUp={(event) => {
                      if (
                        [
                          "ArrowLeft",
                          "ArrowRight",
                          "ArrowUp",
                          "ArrowDown",
                          "Home",
                          "End",
                          "PageUp",
                          "PageDown",
                        ].includes(event.key)
                      )
                        patch({ agent: { panelOpacity: Number(event.currentTarget.value) } });
                    }}
                    onBlur={(event) => {
                      const value = Number(event.currentTarget.value);
                      if (value !== currentSettings.current?.agent.panelOpacity)
                        patch({ agent: { panelOpacity: value } });
                    }}
                  />
                  <small>仅对完整面板生效，拖动时实时预览。</small>
                </label>
                <label className="wa-settings-shell-field" htmlFor="wa-shell-running-send-mode">
                  <span>运行中发送消息</span>
                  <Select
                    id="wa-shell-running-send-mode"
                    aria-label="运行中发送消息"
                    value={settings.agent.runningSendMode}
                    onChange={(value) =>
                      patch({ agent: { runningSendMode: value as "queue" | "steer" } })
                    }
                  >
                    <option value="queue">默认排队</option>
                    <option value="steer">默认插话</option>
                  </Select>
                  <small>运行时按 Ctrl+Enter 或 ⌘+Enter 可直接插话。</small>
                </label>
                <label className="wa-settings-shell-field" htmlFor="wa-shell-history-display">
                  <span>历史消息显示</span>
                  <Select
                    id="wa-shell-history-display"
                    aria-label="历史消息显示"
                    value={settings.agent.historyDisplayMode}
                    onChange={(value) =>
                      patch({
                        agent: {
                          historyDisplayMode: value as "context" | "full",
                        },
                      })
                    }
                  >
                    <option value="context">上下文摘要</option>
                    <option value="full">完整消息</option>
                  </Select>
                </label>
                <label className="wa-settings-shell-check">
                  <input
                    type="checkbox"
                    aria-label="显示使用统计"
                    checked={settings.capabilities.showUsageStats}
                    onChange={(event) =>
                      patch({ capabilities: { showUsageStats: event.currentTarget.checked } })
                    }
                  />
                  <span>显示使用统计</span>
                </label>
                <label className="wa-settings-shell-check">
                  <input
                    type="checkbox"
                    aria-label="显示 Agent 操作指针"
                    checked={settings.capabilities.agentOperationPointerEnabled}
                    onChange={(event) =>
                      patch({
                        capabilities: {
                          agentOperationPointerEnabled: event.currentTarget.checked,
                        },
                      })
                    }
                  />
                  <span>显示 Agent 操作指针</span>
                </label>
                <label className="wa-settings-shell-check">
                  <input
                    type="checkbox"
                    aria-label="桌面通知"
                    checked={settings.agent.desktopNotifications}
                    onChange={(event) =>
                      patch({ agent: { desktopNotifications: event.currentTarget.checked } })
                    }
                  />
                  <span>桌面通知</span>
                </label>
              </section>

              <ShortcutsView
                settings={publicShortcutSettings(settings.shortcuts)}
                onSave={(next) => patch({ shortcuts: safeShortcutPatch(next) })}
              />

              {onDismissPage ? (
                <section className="wa-settings-shell-section" aria-label="本页界面">
                  <button
                    type="button"
                    className="wa-settings-button"
                    onClick={() => {
                      closeAfterSave.current = false;
                      setDismissConfirmation(true);
                    }}
                  >
                    关闭本页 Web Assist
                  </button>
                  <p>仅本页暂时隐藏，刷新后恢复；正在运行的任务继续执行。</p>
                </section>
              ) : null}
            </div>
            <footer className={`wa-settings-shell-footer is-${saveState}`} role="status">
              <span>
                {saveState === "saving"
                  ? "正在保存"
                  : saveState === "error"
                    ? "保存失败"
                    : saveState === "saved"
                      ? "已保存"
                      : "即时保存"}
              </span>
              {saveError ? <strong role="alert">{saveError}</strong> : null}
              {trustedSettingsError ? <strong role="alert">{trustedSettingsError}</strong> : null}
              {saveState === "error" && failedPatch.current !== undefined ? (
                <button type="button" onClick={retryFailedPatch}>
                  重试保存
                </button>
              ) : null}
              <button type="button" onClick={openTrustedSettings}>
                打开完整设置
              </button>
              <button type="button" data-settings-shell-close onClick={onClose}>
                关闭
              </button>
            </footer>
          </>
        )}
      </div>
    </div>,
    portalContainer,
  );
}
