import type { AgentContextReference, CanonicalMessage } from "@duoflow/contracts";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { type LivePageSelection, normalizeSelectionText } from "../../platform/page-selection";
import type { ComposerContextReference } from "../chat/Composer";
import type { Toast } from "../notifications/page-toasts";
import { isPdfViewerUrl } from "../pdf/url";
import type { ActiveTabSource, FollowedTab } from "./active-tab";
import { chromePageSelectionSource, type PageSelectionSource } from "./chrome-panel-sources";
import {
  buildTextFragmentUrl,
  liveSelectionKey,
  MAX_CONTEXT_REFERENCES,
  truncateLabel,
} from "./sidepanel-chat-helpers";

export function useSidePanelPageSelection({
  hasChrome,
  tabSource,
  pageSelectionSource,
  browsedTabId,
  browsedTabUrl,
  browsedTabReadable,
  browsedTabRef,
  attachCurrentPage,
  toastPush,
}: {
  hasChrome: boolean;
  tabSource?: ActiveTabSource | undefined;
  pageSelectionSource?: PageSelectionSource | undefined;
  browsedTabId: number | undefined;
  browsedTabUrl: string | undefined;
  browsedTabReadable: boolean;
  browsedTabRef: RefObject<FollowedTab | undefined>;
  attachCurrentPage: boolean;
  toastPush: RefObject<((toast: Omit<Toast, "id">) => void) | undefined>;
}) {
  const { t } = useI18n();
  const [contextReferences, setContextReferences] = useState<ComposerContextReference[]>([]);
  const [liveSelection, setLiveSelection] = useState<LivePageSelection | undefined>(undefined);
  const dismissedSelectionKeyRef = useRef<string | undefined>(undefined);
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);

  const resolvedPageSelectionSource =
    pageSelectionSource ?? (hasChrome && !tabSource ? chromePageSelectionSource : undefined);

  useEffect(() => {
    if (!resolvedPageSelectionSource) {
      setLiveSelection(undefined);
      return;
    }
    return resolvedPageSelectionSource.subscribe((incoming) => {
      if (browsedTabRef.current?.id !== incoming.tabId) return;
      if (!incoming.text.trim()) {
        dismissedSelectionKeyRef.current = undefined;
        setLiveSelection((current) => (current?.tabId === incoming.tabId ? undefined : current));
        return;
      }
      const key = liveSelectionKey(incoming);
      if (dismissedSelectionKeyRef.current === key) return;
      setLiveSelection(incoming);
    });
  }, [browsedTabRef, resolvedPageSelectionSource]);

  useEffect(() => {
    if (!resolvedPageSelectionSource || browsedTabId === undefined || !browsedTabReadable) {
      setLiveSelection(undefined);
      return;
    }
    let cancelled = false;
    setLiveSelection((current) =>
      current && current.tabId === browsedTabId && current.url === browsedTabUrl
        ? current
        : undefined,
    );
    void resolvedPageSelectionSource.read(browsedTabId).then((snapshot) => {
      if (cancelled || browsedTabRef.current?.id !== browsedTabId) return;
      if (!snapshot?.text.trim()) {
        setLiveSelection(undefined);
        return;
      }
      const next: LivePageSelection = { tabId: browsedTabId, ...snapshot };
      if (dismissedSelectionKeyRef.current === liveSelectionKey(next)) {
        setLiveSelection(undefined);
        return;
      }
      setLiveSelection(next);
    });
    return () => {
      cancelled = true;
    };
  }, [browsedTabId, browsedTabReadable, browsedTabRef, browsedTabUrl, resolvedPageSelectionSource]);

  const activeLiveSelection =
    attachCurrentPage &&
    browsedTabReadable &&
    liveSelection &&
    liveSelection.tabId === browsedTabId &&
    liveSelection.text.trim().length > 0 &&
    !contextReferences.some(
      (item) =>
        item.kind === "selection" &&
        item.text !== undefined &&
        normalizeSelectionText(item.text) === normalizeSelectionText(liveSelection.text),
    )
      ? liveSelection
      : undefined;

  const liveSelectionReference: ComposerContextReference | undefined = useMemo(
    () =>
      activeLiveSelection
        ? {
            id: `live-selection:${activeLiveSelection.tabId}`,
            kind: "selection",
            label: t("chat.ref.selection", {
              text: truncateLabel(activeLiveSelection.text, 34),
            }),
            text: activeLiveSelection.text,
            ...(activeLiveSelection.prefix ? { prefix: activeLiveSelection.prefix } : {}),
            ...(activeLiveSelection.suffix ? { suffix: activeLiveSelection.suffix } : {}),
            sourceUrl: activeLiveSelection.url,
            ...(activeLiveSelection.title ? { sourceTitle: activeLiveSelection.title } : {}),
          }
        : undefined,
    [activeLiveSelection, t],
  );

  const displayedContextReferences = useMemo(
    () =>
      liveSelectionReference ? [...contextReferences, liveSelectionReference] : contextReferences,
    [contextReferences, liveSelectionReference],
  );

  const dismissLiveSelection = useCallback((selection: LivePageSelection) => {
    dismissedSelectionKeyRef.current = liveSelectionKey(selection);
    setLiveSelection(undefined);
  }, []);

  const onRemoveContextReference = useCallback(
    (id: string) => {
      if (liveSelectionReference && id === liveSelectionReference.id && activeLiveSelection) {
        dismissLiveSelection(activeLiveSelection);
        return;
      }
      setContextReferences((current) => current.filter((item) => item.id !== id));
    },
    [activeLiveSelection, dismissLiveSelection, liveSelectionReference],
  );

  const onQuoteReply = useCallback(
    ({ messageId, text }: { messageId: CanonicalMessage["id"]; text: string }) => {
      const normalized = normalizeSelectionText(text);
      if (!normalized) return;
      const reference: ComposerContextReference = {
        id: `reply:${messageId}:${crypto.randomUUID()}`,
        kind: "reply",
        label: t("chat.ref.reply", { text: truncateLabel(normalized, 34) }),
        text: normalized,
        sourceMessageId: messageId,
      };
      setContextReferences((current) => {
        const withoutDup = current.filter(
          (item) =>
            !(
              item.kind === "reply" &&
              item.sourceMessageId === messageId &&
              item.text !== undefined &&
              normalizeSelectionText(item.text) === normalized
            ),
        );
        return [...withoutDup, reference].slice(-MAX_CONTEXT_REFERENCES);
      });
      setComposerFocusRequest((count) => count + 1);
    },
    [t],
  );

  const onLocateReference = useCallback(
    (reference: AgentContextReference) => {
      const targetUrl = reference.sourceUrl || reference.url;
      if (!targetUrl || typeof chrome === "undefined") return;
      const normalizedTarget = (() => {
        try {
          const u = new URL(targetUrl);
          if (!["http:", "https:", "file:"].includes(u.protocol)) return undefined;
          u.hash = "";
          return u.href;
        } catch {
          return undefined;
        }
      })();
      if (!normalizedTarget) return;
      const revealText = reference.text?.trim();
      void (async () => {
        const openTabs = chrome.tabs?.query ? await chrome.tabs.query({}).catch(() => []) : [];
        const match =
          openTabs.find((item) => item.id !== undefined && item.url === targetUrl) ??
          openTabs.find((item) => {
            if (item.id === undefined || !item.url) return false;
            try {
              const u = new URL(item.url);
              u.hash = "";
              return u.href === normalizedTarget;
            } catch {
              return false;
            }
          });
        if (match?.id !== undefined && chrome.tabs?.update) {
          if (match.windowId !== undefined && chrome.windows?.update) {
            await chrome.windows.update(match.windowId, { focused: true }).catch(() => undefined);
          }
          await chrome.tabs.update(match.id, { active: true }).catch(() => undefined);
          if (revealText && chrome.tabs?.sendMessage && !isPdfViewerUrl(match.url ?? targetUrl)) {
            const payload = {
              type: "duoflow.shell.reveal-text",
              text: revealText,
              ...(reference.prefix ? { prefix: reference.prefix } : {}),
              ...(reference.suffix ? { suffix: reference.suffix } : {}),
            };
            const readFound = (response: unknown): boolean =>
              typeof response === "object" &&
              response !== null &&
              "found" in response &&
              (response as { found?: unknown }).found === true;
            let found = readFound(
              await chrome.tabs
                .sendMessage(match.id, payload, { frameId: 0 })
                .catch(() => undefined),
            );
            if (!found && chrome.webNavigation?.getAllFrames) {
              const frames = await chrome.webNavigation
                .getAllFrames({ tabId: match.id })
                .catch(() => []);
              for (const frame of frames ?? []) {
                if (frame.frameId === 0) continue;
                const frameResponse = await chrome.tabs
                  .sendMessage(match.id, payload, { frameId: frame.frameId })
                  .catch(() => undefined);
                if (readFound(frameResponse)) {
                  found = true;
                  break;
                }
              }
            }
            if (!found) {
              toastPush.current?.({
                kind: "info",
                title: t("chat.quoteTag.notFound"),
              });
            }
          }
          return;
        }
        if (chrome.tabs?.create) {
          const openUrl = revealText ? buildTextFragmentUrl(targetUrl, revealText) : targetUrl;
          await chrome.tabs.create({ url: openUrl, active: true }).catch(() => undefined);
        }
      })();
    },
    [t, toastPush],
  );

  return {
    contextReferences,
    setContextReferences,
    activeLiveSelection,
    liveSelectionReference,
    displayedContextReferences,
    dismissLiveSelection,
    composerFocusRequest,
    setComposerFocusRequest,
    onRemoveContextReference,
    onQuoteReply,
    onLocateReference,
  };
}
