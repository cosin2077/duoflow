import { PRODUCT_NAME } from "@duoflow/brand";
import { Bookmark, Code2, ListChecks, MessageSquare, Settings } from "lucide-react";
import { createContext, type ReactNode, useEffect, useRef, useState } from "react";
import { SidePanelSubHeader } from "../features/sidepanel/SidePanelUI";
import { useI18n } from "../platform/i18n/I18nContext";
import { OptionsApp } from "./OptionsApp";
import { SidePanelActionsContext } from "./sidepanel-header-context";

export type ExtensionView = "chat" | "settings" | "runs" | "source" | "clips";
export const ExtensionViewContext = createContext<ExtensionView>("chat");

export function ExtensionShell({
  defaultView = "settings",
  requestedView,
  runs,
  source,
  clips,
  chat,
  renderSettings,
  notificationSlot,
  attentionSlot,
  onViewChange,
  extensionPaused = false,
  onResumeExtension,
}: {
  defaultView?: ExtensionView;
  requestedView?: ExtensionView;
  runs: ReactNode;
  source: ReactNode;
  clips?: ReactNode;
  chat?: ReactNode;
  notificationSlot?: ReactNode;
  attentionSlot?: ReactNode;
  renderSettings?: (close: () => void) => ReactNode;
  onViewChange?: (view: ExtensionView) => void;
  extensionPaused?: boolean;
  onResumeExtension?: () => void;
}) {
  const { t } = useI18n();
  const [actionsHost, setActionsHost] = useState<HTMLDivElement | null>(null);
  const [view, setViewState] = useState<ExtensionView>(
    defaultView === "chat" && !chat ? "runs" : defaultView,
  );
  const returnView = useRef<ExtensionView>(chat ? "chat" : "runs");
  const setView = (next: ExtensionView) => {
    if (next === "settings" && view !== "settings") returnView.current = view;
    setViewState(next);
    onViewChange?.(next);
  };
  useEffect(() => {
    if (requestedView) {
      setViewState((current) => {
        if (requestedView === "settings" && current !== "settings") returnView.current = current;
        return requestedView === "chat" && !chat ? "runs" : requestedView;
      });
    }
  }, [requestedView, chat]);
  return (
    <ExtensionViewContext.Provider value={view}>
      <SidePanelActionsContext.Provider value={actionsHost}>
        <main className={`wa-root wa-extension-shell is-${view}`}>
          {view === "runs" || view === "source" || view === "clips" ? (
            <SidePanelSubHeader
              title={
                view === "runs"
                  ? t("common.tasks")
                  : view === "clips"
                    ? t("shell.clips")
                    : t("chat.pageSource")
              }
              onBack={() => setView("chat")}
              actions={view === "source" ? <div data-r11-source-actions /> : undefined}
            />
          ) : null}
          <nav
            className="wa-extension-nav"
            aria-label={t("shell.navLabel", { product: PRODUCT_NAME })}
            hidden
          >
            {chat ? (
              <button
                type="button"
                aria-current={view === "chat" ? "page" : undefined}
                className={view === "chat" ? "is-active" : undefined}
                aria-label={t("shell.chat")}
                data-tip={t("shell.chat")}
                onClick={() => setView("chat")}
              >
                <MessageSquare aria-hidden="true" size={15} />
              </button>
            ) : null}
            <button
              type="button"
              aria-current={view === "settings" ? "page" : undefined}
              className={view === "settings" ? "is-active" : undefined}
              aria-label={t("chat.openSettings")}
              data-tip={t("common.settings")}
              onClick={() => setView("settings")}
            >
              <Settings aria-hidden="true" size={15} />
            </button>
            <button
              type="button"
              aria-current={view === "runs" ? "page" : undefined}
              className={view === "runs" ? "is-active" : undefined}
              aria-label={t("common.tasks")}
              data-tip={t("common.tasks")}
              onClick={() => setView("runs")}
            >
              <ListChecks aria-hidden="true" size={15} />
            </button>
            <button
              type="button"
              aria-current={view === "source" ? "page" : undefined}
              className={view === "source" ? "is-active" : undefined}
              aria-label={t("shell.source")}
              data-tip={t("shell.sourceWorkbench")}
              onClick={() => setView("source")}
            >
              <Code2 aria-hidden="true" size={15} />
            </button>
            {clips ? (
              <button
                type="button"
                aria-current={view === "clips" ? "page" : undefined}
                className={view === "clips" ? "is-active" : undefined}
                aria-label={t("shell.clips")}
                data-tip={t("chat.clipsAndHighlights")}
                onClick={() => setView("clips")}
              >
                <Bookmark aria-hidden="true" size={15} />
              </button>
            ) : null}
            {extensionPaused && onResumeExtension ? (
              <button
                type="button"
                className="wa-paused-capsule"
                aria-label={t("shell.pausedAria", { product: PRODUCT_NAME })}
                onClick={onResumeExtension}
              >
                {t("chat.paused")}
              </button>
            ) : null}
            <div
              className="wa-sidepanel-actions-host"
              ref={setActionsHost}
              hidden={view !== "chat"}
            />
          </nav>
          {notificationSlot ? (
            <div className="wa-toast-overlay-anchor">{notificationSlot}</div>
          ) : null}
          {attentionSlot ?? null}
          {chat ? (
            <div className="wa-extension-chat" hidden={view !== "chat"}>
              {chat}
            </div>
          ) : null}
          {view === "settings" ? (
            renderSettings ? (
              renderSettings(() => setView(returnView.current))
            ) : (
              <OptionsApp surface="sidepanel" onClose={() => setView(returnView.current)} />
            )
          ) : view === "runs" ? (
            runs
          ) : view === "source" ? (
            source
          ) : view === "clips" ? (
            clips
          ) : null}
        </main>
      </SidePanelActionsContext.Provider>
    </ExtensionViewContext.Provider>
  );
}
