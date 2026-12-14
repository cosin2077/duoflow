import type { AgentSessionSnapshot } from "@duoflow/contracts";
import { useCallback, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { FollowedTab } from "./active-tab";
import { matchTargetUrl, sameOrigin } from "./sidepanel-chat-helpers";

export interface FocusTargetInput {
  tabId?: number | undefined;
  windowId?: number | undefined;
  url?: string | undefined;
}

export function useSidePanelTabNavigation({
  hasLockedTask,
  session,
  browsedTab,
  onError,
}: {
  hasLockedTask: boolean;
  session: AgentSessionSnapshot | undefined;
  browsedTab: FollowedTab | undefined;
  onError(message: string): void;
}) {
  const { t } = useI18n();
  const reopenedTabsRef = useRef<Map<string, number>>(new Map());
  const [, setReopenedTabsVersion] = useState(0);

  const rememberReopenedTab = useCallback((url: string, tabId: number) => {
    if (reopenedTabsRef.current.get(url) === tabId) return;
    reopenedTabsRef.current.set(url, tabId);
    setReopenedTabsVersion((v) => v + 1);
  }, []);

  const focusOrOpenTarget = useCallback(
    (target: FocusTargetInput | undefined) => {
      if (
        !target ||
        typeof chrome === "undefined" ||
        (!chrome.tabs?.update && !chrome.tabs?.create)
      ) {
        onError(t("chat.error.focusTab"));
        return;
      }
      const isReopenableUrl = (url: string | undefined): url is string => {
        if (!url) return false;
        try {
          const parsed = new URL(url);
          return parsed.protocol === "http:" || parsed.protocol === "https:";
        } catch {
          return false;
        }
      };
      const focusTab = async (tabId: number, windowId?: number) => {
        if (windowId !== undefined && chrome.windows?.update) {
          await chrome.windows.update(windowId, { focused: true });
        }
        await chrome.tabs.update(tabId, { active: true });
      };
      const tryFocusTabId = async (
        tabId: number | undefined,
        fallbackWindowId?: number,
      ): Promise<boolean> => {
        if (tabId === undefined || !chrome.tabs?.update) return false;
        try {
          const liveTab = chrome.tabs.get ? await chrome.tabs.get(tabId) : undefined;
          const liveUrl = liveTab?.url || liveTab?.pendingUrl;
          const canFocusOriginal =
            liveTab === undefined
              ? !chrome.tabs.get
              : !target.url || sameOrigin(liveUrl, target.url);
          if (canFocusOriginal) {
            await focusTab(tabId, liveTab?.windowId ?? fallbackWindowId);
            return true;
          }
        } catch {
          // 原标签页已关闭或不可访问。
        }
        return false;
      };
      void (async () => {
        // 1. 优先聚焦任务记录的原标签页。
        if (await tryFocusTabId(target.tabId, target.windowId)) return;

        // 2. 若之前已为该任务 URL 重开过标签页，优先复用它，避免重复点一次开一个。
        const rememberedTabId = target.url ? reopenedTabsRef.current.get(target.url) : undefined;
        if (
          rememberedTabId !== undefined &&
          rememberedTabId !== target.tabId &&
          (await tryFocusTabId(rememberedTabId))
        ) {
          return;
        }
        if (target.url && rememberedTabId !== undefined) {
          reopenedTabsRef.current.delete(target.url);
        }

        // 3. 在当前已打开标签页中查找同 URL（或同搜索词）的标签页，避免重复打开。
        if (
          isReopenableUrl(target.url) &&
          typeof chrome.tabs?.query === "function" &&
          typeof chrome.tabs?.update === "function"
        ) {
          try {
            const openTabs = await chrome.tabs.query({});
            let canonicalMatch: chrome.tabs.Tab | undefined;
            let exactMatch: chrome.tabs.Tab | undefined;
            for (const candidate of openTabs) {
              if (candidate.id === undefined) continue;
              const kind = matchTargetUrl(candidate.url || candidate.pendingUrl, target.url);
              if (kind === "exact") {
                exactMatch = candidate;
                break;
              }
              if (kind === "canonical" && !canonicalMatch) {
                canonicalMatch = candidate;
              }
            }
            const matched = exactMatch ?? canonicalMatch;
            if (matched?.id !== undefined) {
              rememberReopenedTab(target.url, matched.id);
              await focusTab(matched.id, matched.windowId);
              return;
            }
          } catch {
            // 查询失败时回退到新建标签页。
          }
        }

        // 4. 确实没有对应页面时，按原 URL 打开新标签页并记住 tabId。
        if (isReopenableUrl(target.url) && chrome.tabs?.create) {
          const created = await chrome.tabs.create({ url: target.url, active: true });
          if (created?.id !== undefined) {
            rememberReopenedTab(target.url, created.id);
          }
          return;
        }
        throw new Error("tab-unavailable");
      })().catch(() => onError(t("chat.error.focusTab")));
    },
    [onError, rememberReopenedTab, t],
  );

  const focusPage = useCallback(
    (target: FollowedTab | undefined) => {
      focusOrOpenTarget(
        target ? { tabId: target.id, windowId: target.windowId, url: target.url } : undefined,
      );
    },
    [focusOrOpenTarget],
  );

  const completedTaskOrigin = (() => {
    if (hasLockedTask || !session || session.messages.length === 0) return undefined;
    const target = session.run.target;
    if (!target?.url || !browsedTab) return undefined;
    const rememberedTabId = reopenedTabsRef.current.get(target.url);
    const alreadyOnReplyTab =
      browsedTab.id === target.tabId ||
      (rememberedTabId !== undefined &&
        browsedTab.id === rememberedTabId &&
        sameOrigin(browsedTab.url, target.url)) ||
      matchTargetUrl(browsedTab.url, target.url) !== false;
    if (alreadyOnReplyTab) return undefined;
    try {
      const parsed = new URL(target.url);
      const label =
        parsed.hostname ||
        (parsed.protocol === "file:"
          ? decodeURIComponent(parsed.pathname.split("/").filter(Boolean).at(-1) ?? "") ||
            t("chat.localFile")
          : "");
      if (!label) return undefined;
      return {
        label,
        url: target.url,
        onOpen: () => focusOrOpenTarget(target),
      };
    } catch {
      return undefined;
    }
  })();

  const replyOriginPill =
    completedTaskOrigin && session?.messages.some((message) => message.role === "assistant")
      ? {
          ...completedTaskOrigin,
          tooltip: t("chat.jumpToReplyTab", { label: completedTaskOrigin.label }),
        }
      : undefined;

  return {
    focusOrOpenTarget,
    focusPage,
    completedTaskOrigin,
    replyOriginPill,
  };
}
