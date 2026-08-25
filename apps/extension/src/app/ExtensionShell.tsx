import { ListChecks, Settings } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { OptionsApp } from "./OptionsApp";

export type ExtensionView = "settings" | "runs";

export function ExtensionShell({
  defaultView = "settings",
  requestedView,
  runs,
}: {
  defaultView?: ExtensionView;
  requestedView?: ExtensionView;
  runs: ReactNode;
}) {
  const [view, setView] = useState<ExtensionView>(defaultView);
  useEffect(() => {
    if (requestedView) setView(requestedView);
  }, [requestedView]);
  return (
    <main className={`wa-extension-shell is-${view}`}>
      <nav className="wa-extension-nav" aria-label="Web Assist 导航">
        {view === "settings" ? (
          <button type="button" aria-label="任务" title="任务" onClick={() => setView("runs")}>
            <ListChecks aria-hidden="true" size={16} />
          </button>
        ) : (
          <button type="button" aria-label="设置" title="设置" onClick={() => setView("settings")}>
            <Settings aria-hidden="true" size={16} />
          </button>
        )}
      </nav>
      {view === "settings" ? (
        <OptionsApp surface="sidepanel" onClose={() => setView("runs")} />
      ) : (
        runs
      )}
    </main>
  );
}
