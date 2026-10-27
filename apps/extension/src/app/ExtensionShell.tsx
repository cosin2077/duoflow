import { Code2, Ellipsis, ListChecks, MessageSquare, Settings } from "lucide-react";
import { createContext, type ReactNode, useEffect, useRef, useState } from "react";
import { chromePublicSettingsSource } from "../features/settings/public";

import { OptionsApp } from "./OptionsApp";

export type ExtensionView = "chat" | "settings" | "runs" | "source";
export const ExtensionViewContext = createContext<ExtensionView>("chat");

export function ExtensionShell({
  defaultView = "settings",
  requestedView,
  runs,
  source,
  chat,
  renderSettings,
  onViewChange,
}: {
  defaultView?: ExtensionView;
  requestedView?: ExtensionView;
  runs: ReactNode;
  source: ReactNode;
  chat?: ReactNode;
  renderSettings?: (close: () => void) => ReactNode;
  onViewChange?: (view: ExtensionView) => void;
}) {
  const [view, setViewState] = useState<ExtensionView>(
    defaultView === "chat" && !chat ? "runs" : defaultView,
  );
  const returnView = useRef<ExtensionView>(chat ? "chat" : "runs");
  const [moreOpen, setMoreOpen] = useState(false);
  const [extensionEnabled, setExtensionEnabled] = useState(true);
  const [extensionPending, setExtensionPending] = useState(false);
  useEffect(() => {
    const source = chromePublicSettingsSource;
    let active = true;
    void source
      .load()
      .then((snapshot) => {
        if (active) setExtensionEnabled(snapshot.agent.extensionEnabled);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  const toggleExtension = () => {
    if (extensionPending) return;
    const next = !extensionEnabled;
    setExtensionPending(true);
    setExtensionEnabled(next);
    void chromePublicSettingsSource
      .patch({ agent: { extensionEnabled: next } })
      .then((snapshot) => setExtensionEnabled(snapshot.agent.extensionEnabled))
      .catch(() => setExtensionEnabled(!next))
      .finally(() => setExtensionPending(false));
  };
  const setView = (next: ExtensionView) => {
    if (next === "settings" && view !== "settings") returnView.current = view;
    setMoreOpen(false);
    setViewState(next);
    onViewChange?.(next);
  };
  useEffect(() => {
    if (requestedView) {
      setMoreOpen(false);
      setViewState((current) => {
        if (requestedView === "settings" && current !== "settings") returnView.current = current;
        return requestedView === "chat" && !chat ? "runs" : requestedView;
      });
    }
  }, [requestedView, chat]);
  useEffect(() => {
    if (!moreOpen) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") setMoreOpen(false);
        return;
      }
      const target = event.target;
      if (target instanceof Element && target.closest(".wa-extension-more")) return;
      setMoreOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [moreOpen]);
  return (
    <ExtensionViewContext.Provider value={view}>
      <main className={`wa-root wa-extension-shell is-${view}`}>
        <nav className="wa-extension-nav" aria-label="Web Assist 导航">
          {chat ? (
            <button
              type="button"
              className={view === "chat" ? "is-active" : undefined}
              aria-label="对话"
              title="对话"
              onClick={() => setView("chat")}
            >
              <MessageSquare aria-hidden="true" size={15} />
              <span>对话</span>
            </button>
          ) : null}
          <button
            type="button"
            className={view === "settings" ? "is-active" : undefined}
            aria-label="设置"
            title="设置"
            onClick={() => setView("settings")}
          >
            <Settings aria-hidden="true" size={15} />
            <span>设置</span>
          </button>
          <button
            type="button"
            className={view === "runs" ? "is-active" : undefined}
            aria-label="任务"
            title="任务"
            onClick={() => setView("runs")}
          >
            <ListChecks aria-hidden="true" size={15} />
            <span>任务</span>
          </button>
          <div
            className="wa-extension-more"
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (next instanceof Node && event.currentTarget.contains(next)) return;
              setMoreOpen(false);
            }}
          >
            <button
              type="button"
              className={view === "source" || moreOpen ? "is-active" : undefined}
              aria-label="更多"
              title="更多"
              aria-expanded={moreOpen}
              aria-haspopup="true"
              onClick={() => setMoreOpen((open) => !open)}
            >
              <Ellipsis aria-hidden="true" size={15} />
              <span>更多</span>
            </button>
            {moreOpen ? (
              <div className="wa-extension-more-menu">
                <button
                  type="button"
                  className={view === "source" ? "is-active" : undefined}
                  aria-label="源码"
                  title="源码"
                  onClick={() => setView("source")}
                >
                  <Code2 aria-hidden="true" size={15} />
                  <span>源码</span>
                </button>
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="wa-extension-power"
            role="switch"
            aria-checked={extensionEnabled}
            aria-label={extensionEnabled ? "关闭 Web Assist" : "打开 Web Assist"}
            title={extensionEnabled ? "关闭页面上的 Web Assist" : "打开页面上的 Web Assist"}
            disabled={extensionPending}
            onClick={toggleExtension}
          >
            <span className="wa-extension-power-label">{extensionEnabled ? "开" : "关"}</span>
          </button>
        </nav>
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
        ) : null}
      </main>
    </ExtensionViewContext.Provider>
  );
}
