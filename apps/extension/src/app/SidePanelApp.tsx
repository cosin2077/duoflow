import { PRODUCT_NAME } from "@duoflow/brand";
import type { AgentRun } from "@duoflow/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { createChromeAgentSource } from "../features/agent/source";
import { AttentionBanner } from "../features/notifications/AttentionBanner";
import {
  dismissToast,
  SidePanelToastContext,
  SidePanelToastDismissContext,
  type Toast,
  ToastViewport,
  upsertToast,
} from "../features/notifications/page-toasts";
import {
  BADGE_ATTENTION_ITEMS_STORAGE_KEY,
  type BadgeAttentionItem,
} from "../features/notifications/run-notifications";
import { subscribeSidePanelNotifications } from "../features/notifications/sidepanel-notifications";
import { PageSourceView } from "../features/page-source/PageSourceView";
import { RunsView, snapshotTaskTitle, visibleTaskRuns } from "../features/runs/RunsView";
import { chromeSettingsSource, type SettingsSource } from "../features/settings/source";
import {
  BadgeAttentionItemsSchema,
  chromeExtensionSource,
  type ExtensionSource,
} from "../features/shell/source";
import {
  SidePanelChat,
  type SidePanelChatProps,
  type SidePanelChatRequest,
} from "../features/sidepanel/SidePanelChat";
import { SidePanelClipsView } from "../features/sidepanel/SidePanelClipsView";
import { WideTabReadOnlyView } from "../features/sidepanel/WideTabReadOnlyView";
import { ChromeI18nProvider } from "../platform/i18n/I18nContext";
import {
  chromeSidePanelBrowserActions,
  type SidePanelBrowserActions,
} from "../platform/side-panel-actions";
import {
  chromeSidePanelIntentSource,
  type SidePanelIntent,
  type SidePanelIntentSource,
} from "../platform/side-panel-intent";
import { SETTINGS_STORAGE_KEY } from "../platform/storage/settings";
import { ExtensionShell, type ExtensionView } from "./ExtensionShell";
import { OptionsApp } from "./OptionsApp";

export { RunsView, snapshotTaskTitle, visibleTaskRuns };

export interface SidePanelAppProps {
  intentSource?: SidePanelIntentSource;
  browserActions?: SidePanelBrowserActions;
  chatProps?: SidePanelChatProps;
  extensionSource?: ExtensionSource;
  settingsSource?: SettingsSource;
}

export function SidePanelApp(props: SidePanelAppProps) {
  const searchParams =
    typeof window !== "undefined" ? new URLSearchParams(window.location.search) : undefined;
  if (searchParams?.get("mode") === "tab") {
    const requestedRunId = searchParams.get("runId") as AgentRun["id"] | null;
    return (
      <ChromeI18nProvider syncDocumentLang>
        <WideTabReadOnlyView
          initialRunId={requestedRunId ?? undefined}
          agentSource={props.chatProps?.agentSource}
        />
      </ChromeI18nProvider>
    );
  }
  return <SidePanelAppInner {...props} />;
}

function SidePanelAppInner({
  intentSource,
  browserActions = chromeSidePanelBrowserActions,
  chatProps,
  extensionSource = typeof chrome === "undefined" ? undefined : chromeExtensionSource,
  settingsSource = chromeSettingsSource,
}: SidePanelAppProps) {
  const [intent, setIntent] = useState<SidePanelIntent>();
  const [requestedView, setRequestedView] = useState<ExtensionView>();
  const [chatRequest, setChatRequest] = useState<SidePanelChatRequest>();
  const [readinessRevision, setReadinessRevision] = useState(0);
  const [extensionEnabled, setExtensionEnabled] = useState(true);
  const [attentionItems, setAttentionItems] = useState<BadgeAttentionItem[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const pushToast = useCallback((toast: Omit<Toast, "id"> & { id?: string }) => {
    setToasts((current) =>
      toast.id && current.some((item) => item.id === toast.id)
        ? current
        : upsertToast(current, toast),
    );
  }, []);
  useEffect(() => subscribeSidePanelNotifications(pushToast), [pushToast]);
  const extensionChangeInProgress = useRef(false);
  const nextChatRequest = useRef(0);

  useEffect(() => {
    if (!extensionSource) return;
    if (readinessRevision < 0) return;
    let active = true;
    const refresh = () => {
      extensionSource
        .readiness()
        .then((r) => {
          if (active && typeof r.extensionEnabled === "boolean") {
            setExtensionEnabled(r.extensionEnabled);
          }
        })
        .catch(() => {});
    };
    refresh();
    if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
      const listener = (changes: Record<string, unknown>, area: string) => {
        if (area === "local" && (SETTINGS_STORAGE_KEY in changes || "settings.v1" in changes)) {
          refresh();
        }
      };
      chrome.storage.onChanged.addListener(listener);
      return () => {
        active = false;
        chrome.storage.onChanged.removeListener(listener);
      };
    }
    return () => {
      active = false;
    };
  }, [extensionSource, readinessRevision]);

  useEffect(() => {
    if (!extensionSource?.listBadgeAttention) return;
    let active = true;
    const refreshAttention = () => {
      extensionSource
        .listBadgeAttention?.()
        .then((items) => {
          if (active) setAttentionItems(items);
        })
        .catch(() => undefined);
    };
    refreshAttention();
    if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
      const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
        if (area === "session" && BADGE_ATTENTION_ITEMS_STORAGE_KEY in changes) {
          const parsed = BadgeAttentionItemsSchema.safeParse(
            changes[BADGE_ATTENTION_ITEMS_STORAGE_KEY]?.newValue,
          );
          if (active) {
            if (parsed.success) {
              setAttentionItems(parsed.data as BadgeAttentionItem[]);
            } else {
              refreshAttention();
            }
          }
        }
      };
      chrome.storage.onChanged.addListener(listener);
      return () => {
        active = false;
        chrome.storage.onChanged.removeListener(listener);
      };
    }
    return () => {
      active = false;
    };
  }, [extensionSource]);

  useEffect(() => {
    const source =
      intentSource ?? (typeof chrome === "undefined" ? undefined : chromeSidePanelIntentSource);
    if (!source) return;
    let active = true;
    const applyIntent = (nextIntent: SidePanelIntent) => {
      if (!active) return;
      if (nextIntent.view === "chat") {
        setIntent(undefined);
        if (nextIntent.action === "compose_context") {
          setChatRequest({
            kind: "compose_context",
            requestId: ++nextChatRequest.current,
            intent: nextIntent,
          });
        } else {
          setChatRequest({
            kind: "focus_run",
            requestId: ++nextChatRequest.current,
            runId: nextIntent.runId,
          });
        }
        setRequestedView("chat");
        return;
      }
      setRequestedView(undefined);
      setIntent(nextIntent);
    };
    const unsubscribe = source.subscribe(applyIntent);
    void source.consume().then((pendingIntent) => {
      if (pendingIntent) applyIntent(pendingIntent);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [intentSource]);

  const pushExtensionToast = (toast: Omit<Toast, "id">) => {
    pushToast({ ...toast, key: "extension-state" });
  };

  const setExtensionEnabledFromHeader = async (enabled: boolean) => {
    if (extensionChangeInProgress.current) return false;
    extensionChangeInProgress.current = true;
    try {
      const settings = await settingsSource.load();
      await settingsSource.saveAgent({ ...settings.agent, extensionEnabled: enabled });
      setExtensionEnabled(enabled);
      pushExtensionToast(
        enabled
          ? {
              kind: "success",
              title: `${PRODUCT_NAME} 已开启`,
            }
          : { kind: "info", title: "已暂停" },
      );
      return true;
    } catch {
      pushExtensionToast({
        kind: "error",
        title: enabled ? "无法开启，请重试" : "无法暂停，请重试",
      });
      return false;
    } finally {
      extensionChangeInProgress.current = false;
    }
  };

  return (
    <ChromeI18nProvider syncDocumentLang>
      <SidePanelToastContext.Provider value={pushToast}>
        <SidePanelToastDismissContext.Provider
          value={(idOrKey) => setToasts((current) => dismissToast(current, idOrKey))}
        >
          <ExtensionShell
            defaultView="chat"
            notificationSlot={
              <ToastViewport
                toasts={toasts}
                onDismiss={(id) => setToasts((current) => dismissToast(current, id))}
                onClear={() => setToasts([])}
                placement="sidepanel"
              />
            }
            attentionSlot={
              attentionItems.length > 0 ? (
                <AttentionBanner
                  items={attentionItems}
                  onInspect={(item) => {
                    setAttentionItems((current) =>
                      current.filter((entry) => entry.runId !== item.runId),
                    );
                    void extensionSource
                      ?.dismissBadgeAttention?.({ runId: item.runId })
                      .then((remaining) => setAttentionItems(remaining))
                      .catch(() => undefined);
                    setChatRequest({
                      kind: "focus_run",
                      requestId: ++nextChatRequest.current,
                      runId: item.runId,
                    });
                    setRequestedView("chat");
                  }}
                  onViewAll={() => setRequestedView("runs")}
                  onDismiss={(item) => {
                    setAttentionItems((current) =>
                      current.filter((entry) => entry.runId !== item.runId),
                    );
                    void extensionSource
                      ?.dismissBadgeAttention?.({ runId: item.runId })
                      .then((remaining) => setAttentionItems(remaining))
                      .catch(() => undefined);
                  }}
                  onDismissAll={() => {
                    setAttentionItems([]);
                    void extensionSource
                      ?.dismissBadgeAttention?.({ all: true })
                      .then((remaining) => setAttentionItems(remaining))
                      .catch(() => undefined);
                  }}
                />
              ) : undefined
            }
            {...((requestedView ?? intent?.view) === undefined
              ? {}
              : { requestedView: (requestedView ?? intent?.view) as ExtensionView })}
            onViewChange={(view) => {
              setRequestedView(undefined);
              if (view === "chat") setReadinessRevision((current) => current + 1);
            }}
            extensionPaused={!extensionEnabled}
            onResumeExtension={() => void setExtensionEnabledFromHeader(true)}
            renderSettings={(close) => (
              <OptionsApp
                surface="sidepanel"
                settingsSource={settingsSource}
                onClose={close}
                onAskAgentConfig={(instruction) => {
                  close();
                  setChatRequest({
                    kind: "send_prompt",
                    requestId: ++nextChatRequest.current,
                    prompt: `请使用 agent_config 工具帮我处理以下 DuoFlow 配置需求（完成后简洁列出变更内容，并提示我可随时撤销）：\n${instruction}`,
                  });
                  setRequestedView("chat");
                }}
              />
            )}
            chat={
              typeof chrome === "undefined" && !chatProps ? undefined : (
                <div className="wa-sidepanel-chat-container">
                  <SidePanelChat
                    {...chatProps}
                    {...(chatRequest ? { request: chatRequest } : {})}
                    readinessRevision={readinessRevision}
                    onActivateChat={() => setRequestedView("chat")}
                    onOpenSettings={() => setRequestedView("settings")}
                    onOpenTasks={() => setRequestedView("runs")}
                    onOpenClips={() => setRequestedView("clips")}
                    onOpenPageSource={() => setRequestedView("source")}
                    extensionPaused={!extensionEnabled}
                    onResumeExtension={() => void setExtensionEnabledFromHeader(true)}
                  />
                </div>
              )
            }
            runs={
              <RunsView
                {...(intent && intent.view !== "chat" && intent.runId !== undefined
                  ? { requestedRunId: intent.runId }
                  : {})}
                onNewTask={() => {
                  setChatRequest({ kind: "new", requestId: ++nextChatRequest.current });
                  setRequestedView("chat");
                }}
                onOpenConversation={(run) => {
                  setChatRequest({ kind: "open", requestId: ++nextChatRequest.current, run });
                  setRequestedView("chat");
                }}
                onFocusTarget={(run) => browserActions.focusRunTarget(run)}
                onStop={(run) => createChromeAgentSource().stop(run.id)}
              />
            }
            clips={
              <SidePanelClipsView
                tabSource={chatProps?.tabSource}
                onAskInChat={(entry) => {
                  setChatRequest({
                    kind: "compose_context",
                    requestId: ++nextChatRequest.current,
                    intent: {
                      view: "chat",
                      action: "compose_context",
                      intentId: `clip-${entry.id}-${Date.now()}`,
                      createdAt: Date.now(),
                      sourceUrl: entry.pageKey,
                      context: { kind: "selection", text: entry.text },
                    },
                  });
                  setRequestedView("chat");
                }}
              />
            }
            source={
              <PageSourceView
                onOpenSettings={() => {
                  const operation = extensionSource?.openSettings({
                    focus: "page-source",
                    siteScope: true,
                  });
                  const reportError = () =>
                    pushToast({ kind: "error", title: "无法打开页面源码设置，请重试" });
                  if (operation) void operation.catch(reportError);
                  else reportError();
                }}
              />
            }
          />
        </SidePanelToastDismissContext.Provider>
      </SidePanelToastContext.Provider>
    </ChromeI18nProvider>
  );
}
