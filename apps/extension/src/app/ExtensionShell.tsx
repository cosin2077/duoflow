import { Code2, ListChecks, MessageSquare, Settings } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { OptionsApp } from "./OptionsApp";

export type ExtensionView = "chat" | "settings" | "runs" | "source";

export function ExtensionShell({
  defaultView = "settings",
  requestedView,
  runs,
  source,
  chat,
  onViewChange,
}: {
  defaultView?: ExtensionView;
  requestedView?: ExtensionView;
  runs: ReactNode;
  source: ReactNode;
  chat?: ReactNode;
  onViewChange?: (view: ExtensionView) => void;
}) {
  const [view, setViewState] = useState<ExtensionView>(
    defaultView === "chat" && !chat ? "runs" : defaultView,
  );
  const setView = (next: ExtensionView) => {
    setViewState(next);
    onViewChange?.(next);
  };
  useEffect(() => {
    if (requestedView) setViewState(requestedView === "chat" && !chat ? "runs" : requestedView);
  }, [requestedView, chat]);
  return (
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
      </nav>
      {view === "chat" && chat ? (
        chat
      ) : view === "settings" ? (
        <OptionsApp surface="sidepanel" onClose={() => setView(chat ? "chat" : "runs")} />
      ) : view === "runs" ? (
        runs
      ) : (
        source
      )}
    </main>
  );
}
