import type { AgentSessionSnapshot, ConversationId, RunMode } from "@duoflow/contracts";
import type { RefObject } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { AgentSource } from "../agent/source";
import type { ChatShellProps } from "../chat/ChatShell";
import type { Toast } from "../notifications/page-toasts";
import type { FollowedTab } from "./active-tab";
import { chromePanelReadiness } from "./chrome-panel-sources";
import type { SidePanelChatProps } from "./SidePanelChat";

export function useSidePanelSessionControls({
  session,
  sessionRef,
  setSession,
  activeSource,
  source,
  historySource,
  attachCurrentPage,
  tabReadable,
  tab,
  providerConfigured,
  defaultModel,
  availableModels,
  defaultConversationMode,
  setDefaultConversationMode,
  inheritedExecutionMode,
  changingTask,
  editorBusy,
  readinessSource,
  currentReadVersion,
  permissionContext,
  createDraftSafely,
  applySessionReceipt,
  toastPush,
}: {
  session: AgentSessionSnapshot | undefined;
  sessionRef: RefObject<AgentSessionSnapshot | undefined>;
  setSession(next: AgentSessionSnapshot | undefined): void;
  activeSource: AgentSource | undefined;
  source: AgentSource | undefined;
  historySource: AgentSource | undefined;
  attachCurrentPage: boolean;
  tabReadable: boolean;
  tab: FollowedTab | undefined;
  providerConfigured: boolean | undefined;
  defaultModel: string | undefined;
  availableModels: readonly string[];
  defaultConversationMode: RunMode | undefined;
  setDefaultConversationMode(mode: RunMode | undefined): void;
  inheritedExecutionMode: RunMode | undefined;
  changingTask: boolean;
  editorBusy: boolean;
  readinessSource?: SidePanelChatProps["readinessSource"];
  currentReadVersion: RefObject<number>;
  permissionContext: RefObject<{ tabId: number | undefined; conversationId: ConversationId }>;
  createDraftSafely(
    targetSource: AgentSource,
    targetConversationId: ConversationId,
  ): Promise<AgentSessionSnapshot>;
  applySessionReceipt(updated: AgentSessionSnapshot): void;
  toastPush: RefObject<((toast: Omit<Toast, "id">) => void) | undefined>;
}): {
  permission: ChatShellProps["permission"];
  onModel: ChatShellProps["onModel"];
  modelControl: ChatShellProps["modelControl"];
  onAutoSteerPrompt: ChatShellProps["onAutoSteerPrompt"];
} {
  const { t } = useI18n();

  const resolveControlSource = () =>
    sessionRef.current
      ? (activeSource ?? source)
      : attachCurrentPage && tabReadable
        ? source
        : (historySource ?? source);

  const hasControlSource = Boolean(
    session
      ? (activeSource ?? source)
      : attachCurrentPage && tabReadable
        ? source
        : (historySource ?? source),
  );

  /**
   * Ensure a live conversation session exists before applying a conversation-level control
   * (permission, model, reasoning effort, or auto-steer prompt), guarding against tab/session
   * switches while the draft is being created.
   */
  const ensureConversationSession = async (
    targetSource: AgentSource,
  ): Promise<{ current: AgentSessionSnapshot; isCurrent: () => boolean } | undefined> => {
    const target = permissionContext.current;
    const isCurrent = () =>
      permissionContext.current.tabId === target.tabId &&
      permissionContext.current.conversationId === target.conversationId;
    let current = sessionRef.current;
    if (!current) {
      current = await createDraftSafely(targetSource, target.conversationId);
      if (!isCurrent()) return undefined;
      sessionRef.current = current;
      setSession(current);
    }
    return { current, isCurrent };
  };

  const permissionSource = activeSource ?? source;
  const permission: ChatShellProps["permission"] = permissionSource?.setConversationPermission
    ? {
        mode: session ? session.conversation.executionMode : defaultConversationMode,
        // effectiveMode 用于在悬停提示、可访问说明和菜单副标题中展示实际继承的全局模式；
        // 触发器本身始终与菜单中选中的选项保持一致（跟随时显示「跟随全局」+ 齿轮图标）。
        effectiveMode: session?.run.mode ?? defaultConversationMode ?? inheritedExecutionMode,
        disabled:
          providerConfigured !== true ||
          session?.run.activity?.phase === "steering" ||
          session?.run.activity?.phase === "compacting",
        ...(providerConfigured !== true
          ? {
              disabledDescription:
                providerConfigured === false
                  ? "请先连接模型后再设置会话权限。"
                  : "正在检查模型连接状态，请稍候。",
            }
          : {}),
        onChange: async (mode: RunMode | undefined) => {
          const targetSource = resolveControlSource();
          if (!targetSource?.setConversationPermission) return;
          currentReadVersion.current += 1;
          const ensured = await ensureConversationSession(targetSource);
          if (!ensured) throw new Error("当前标签页或会话已切换，请重新选择权限");
          const { current, isCurrent } = ensured;
          const publish = (updated: AgentSessionSnapshot) => {
            if (!isCurrent()) return;
            sessionRef.current = updated;
            setSession(updated);
          };
          try {
            publish(await targetSource.setConversationPermission(current.run.id, mode));
            if (isCurrent()) setDefaultConversationMode(mode);
          } catch (cause) {
            toastPush.current?.({ kind: "error", title: "会话权限保存失败，请重试" });
            const committed = await targetSource.get(current.run.id).catch(() => undefined);
            if (committed) publish(committed);
            throw cause;
          }
        },
      }
    : undefined;

  const onModel: ChatShellProps["onModel"] = hasControlSource
    ? async (command) => {
        const targetSource = resolveControlSource();
        if (!targetSource) throw new Error(t("chat.error.cannotSetModel"));
        const ensured = await ensureConversationSession(targetSource);
        if (!ensured) return true;
        const runId = ensured.current.run.id;
        if (command.kind === "get") {
          if (!targetSource.getConversationModel) throw new Error(t("chat.error.modelUnavailable"));
          const model = await targetSource.getConversationModel(runId);
          if (sessionRef.current?.run.id !== runId) return true;
          toastPush.current?.({
            kind: "info",
            persistent: true,
            title: t("chat.toast.sessionModel", {
              model: model.model,
              source:
                model.source === "default"
                  ? t("chat.toast.sessionModelDefault")
                  : t("chat.toast.sessionModelOverride"),
            }),
          });
          return true;
        }
        if (!targetSource.setConversationModel) throw new Error(t("chat.error.cannotSetModel"));
        const updated = await targetSource.setConversationModel(
          runId,
          command.kind === "clear" ? undefined : command.model,
        );
        if (sessionRef.current?.run.id !== runId) return true;
        applySessionReceipt(updated);
        toastPush.current?.({
          kind: "success",
          title:
            command.kind === "clear"
              ? t("chat.toast.modelRestored")
              : t("chat.toast.modelSwitched", { model: command.model ?? "" }),
        });
        return true;
      }
    : undefined;

  const listModels = (readinessSource ?? chromePanelReadiness).listModels;
  const modelControl: ChatShellProps["modelControl"] =
    providerConfigured !== false && hasControlSource
      ? {
          modelOverride: session?.conversation.modelOverride,
          defaultModel,
          availableModels,
          reasoningEffort: session?.conversation.reasoningEffort,
          disabled: changingTask || editorBusy,
          ...(listModels
            ? {
                onLoadModels: (options?: { refresh?: boolean }) => {
                  const effectiveSite =
                    session?.run.target?.url ??
                    (attachCurrentPage && tabReadable ? tab?.url : undefined);
                  return listModels({
                    ...(options?.refresh ? { refresh: true } : {}),
                    ...(effectiveSite ? { site: effectiveSite } : {}),
                  });
                },
              }
            : {}),
          providerScopeKey:
            session?.run.target?.url ??
            (attachCurrentPage && tabReadable ? tab?.url : undefined) ??
            defaultModel ??
            "default",
          onChangeModel: async (nextModel) => {
            const targetSource = resolveControlSource();
            if (!targetSource?.setConversationModel) {
              throw new Error(t("chat.error.cannotSetModel"));
            }
            const ensured = await ensureConversationSession(targetSource);
            if (!ensured) return;
            const runId = ensured.current.run.id;
            const updated = await targetSource.setConversationModel(runId, nextModel);
            if (sessionRef.current?.run.id !== runId) return;
            applySessionReceipt(updated);
          },
          onChangeReasoningEffort: async (nextEffort) => {
            const targetSource = resolveControlSource();
            if (!targetSource?.setConversationReasoningEffort) {
              throw new Error(t("chat.error.cannotSetModel"));
            }
            const ensured = await ensureConversationSession(targetSource);
            if (!ensured) return;
            const runId = ensured.current.run.id;
            const updated = await targetSource.setConversationReasoningEffort(runId, nextEffort);
            if (sessionRef.current?.run.id !== runId) return;
            applySessionReceipt(updated);
          },
        }
      : undefined;

  const onAutoSteerPrompt: ChatShellProps["onAutoSteerPrompt"] = hasControlSource
    ? async (command) => {
        const targetSource = resolveControlSource();
        if (!targetSource) return false;
        const ensured = await ensureConversationSession(targetSource);
        if (!ensured) return true;
        const runId = ensured.current.run.id;
        if (command.kind === "get") {
          const promptState = await targetSource.getAutoSteeringPrompt(runId);
          if (sessionRef.current?.run.id !== runId) return true;
          toastPush.current?.({
            kind: "info",
            persistent: true,
            title: t("chat.toast.autoSteerCurrent", {
              source: promptState.source,
              text: promptState.text || t("chat.toast.autoSteerUnset"),
            }),
          });
          return true;
        }
        const updated = await targetSource.setAutoSteeringPrompt(
          runId,
          command.kind === "clear" ? undefined : command.prompt,
        );
        if (sessionRef.current?.run.id !== runId) return true;
        applySessionReceipt(updated);
        toastPush.current?.({
          kind: "success",
          title:
            command.kind === "clear"
              ? t("chat.toast.autoSteerCleared")
              : t("chat.toast.autoSteerUpdated"),
        });
        return true;
      }
    : undefined;

  return { permission, onModel, modelControl, onAutoSteerPrompt };
}
