import { Sparkles, X } from "lucide-react";

export function SettingsHeader({
  surface,
  version,
}: {
  surface: "options" | "sidepanel";
  version: string;
}) {
  return (
    <header className="wa-settings-header">
      <div className="wa-brand-mark" aria-hidden="true">
        <Sparkles size={22} />
      </div>
      <h1>Web Assist</h1>
      <span className="wa-settings-page-name">插件设置</span>
      <span className="wa-version">v{version}</span>
      {surface === "sidepanel" ? (
        <button
          type="button"
          className="wa-icon-command"
          aria-label="关闭设置"
          onClick={() => window.close()}
        >
          <X aria-hidden="true" size={20} />
        </button>
      ) : null}
    </header>
  );
}
