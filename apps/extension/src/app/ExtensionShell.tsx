import { ListChecks, Settings } from "lucide-react";
import { type ReactNode, useState } from "react";

import { OptionsApp } from "./OptionsApp";

export type ExtensionView = "settings" | "runs";

export function ExtensionShell({
  defaultView = "settings",
  runs,
}: {
  defaultView?: ExtensionView;
  runs: ReactNode;
}) {
  const [view, setView] = useState<ExtensionView>(defaultView);
  return (
    <main className="wa-extension-shell">
      <nav className="wa-extension-nav" aria-label="Web Assist 导航">
        <button
          type="button"
          className={view === "settings" ? "is-active" : undefined}
          aria-current={view === "settings" ? "page" : undefined}
          onClick={() => setView("settings")}
        >
          <Settings aria-hidden="true" size={16} />
          设置
        </button>
        <button
          type="button"
          className={view === "runs" ? "is-active" : undefined}
          aria-current={view === "runs" ? "page" : undefined}
          onClick={() => setView("runs")}
        >
          <ListChecks aria-hidden="true" size={16} />
          任务
        </button>
      </nav>
      {view === "settings" ? <OptionsApp surface="sidepanel" /> : runs}
    </main>
  );
}
