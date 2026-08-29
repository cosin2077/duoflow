import { Code2, ListChecks, Settings } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { OptionsApp } from "./OptionsApp";

export type ExtensionView = "settings" | "runs" | "source";

export function ExtensionShell({
  defaultView = "settings",
  requestedView,
  runs,
  source,
}: {
  defaultView?: ExtensionView;
  requestedView?: ExtensionView;
  runs: ReactNode;
  source: ReactNode;
}) {
  const [view, setView] = useState<ExtensionView>(defaultView);
  useEffect(() => {
    if (requestedView) setView(requestedView);
  }, [requestedView]);
  return (
    <main className={`wa-extension-shell is-${view}`}>
      <nav className="wa-extension-nav" aria-label="Web Assist 导航">
        <button
          type="button"
          className={view === "settings" ? "is-active" : undefined}
          aria-label="设置"
          title="设置"
          onClick={() => setView("settings")}
        >
          <Settings aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          className={view === "runs" ? "is-active" : undefined}
          aria-label="任务"
          title="任务"
          onClick={() => setView("runs")}
        >
          <ListChecks aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          className={view === "source" ? "is-active" : undefined}
          aria-label="源码"
          title="源码"
          onClick={() => setView("source")}
        >
          <Code2 aria-hidden="true" size={16} />
        </button>
      </nav>
      {view === "settings" ? (
        <OptionsApp surface="sidepanel" onClose={() => setView("runs")} />
      ) : view === "runs" ? (
        runs
      ) : (
        source
      )}
    </main>
  );
}
