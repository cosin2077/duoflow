import { PRODUCT_NAME } from "@web-assist/brand";
import { Bookmark, Code2, ListChecks, MessageSquare, Settings } from "lucide-react";
import { createContext, type ReactNode, useEffect, useRef, useState } from "react";
import { SidePanelSubHeader } from "../features/sidepanel/SidePanelUI";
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
  renderSettings?: (close: () => void) => ReactNode;
  onViewChange?: (view: ExtensionView) => void;
  extensionPaused?: boolean;
  onResumeExtension?: () => void;
}) {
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
              title={view === "runs" ? "任务" : view === "clips" ? "摘录" : "页面源码"}
              onBack={() => setView("chat")}
              actions={view === "source" ? <div data-r11-source-actions /> : undefined}
            />
          ) : null}
          <nav className="wa-extension-nav" aria-label={`${PRODUCT_NAME} 导航`} hidden>
            {chat ? (
              <button
                type="button"
                aria-current={view === "chat" ? "page" : undefined}
                className={view === "chat" ? "is-active" : undefined}
                aria-label="对话"
                data-tip="对话"
                onClick={() => setView("chat")}
              >
                <MessageSquare aria-hidden="true" size={15} />
              </button>
            ) : null}
            <button
              type="button"
              aria-current={view === "settings" ? "page" : undefined}
              className={view === "settings" ? "is-active" : undefined}
              aria-label="打开设置"
              data-tip="设置"
              onClick={() => setView("settings")}
            >
              <Settings aria-hidden="true" size={15} />
            </button>
            <button
              type="button"
              aria-current={view === "runs" ? "page" : undefined}
              className={view === "runs" ? "is-active" : undefined}
              aria-label="任务"
              data-tip="任务"
              onClick={() => setView("runs")}
            >
              <ListChecks aria-hidden="true" size={15} />
            </button>
            <button
              type="button"
              aria-current={view === "source" ? "page" : undefined}
              className={view === "source" ? "is-active" : undefined}
              aria-label="源码"
              data-tip="页面源码工作台"
              onClick={() => setView("source")}
            >
              <Code2 aria-hidden="true" size={15} />
            </button>
            {clips ? (
              <button
                type="button"
                aria-current={view === "clips" ? "page" : undefined}
                className={view === "clips" ? "is-active" : undefined}
                aria-label="摘录"
                data-tip="摘录与高亮"
                onClick={() => setView("clips")}
              >
                <Bookmark aria-hidden="true" size={15} />
              </button>
            ) : null}
            {extensionPaused && onResumeExtension ? (
              <button
                type="button"
                className="wa-paused-capsule"
                aria-label={`${PRODUCT_NAME} 已暂停，点击开启`}
                onClick={onResumeExtension}
              >
                已暂停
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
