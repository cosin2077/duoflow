import { Sparkles, X } from "lucide-react";

export function SettingsHeader({
  surface,
  version,
  density,
  onDensityChange,
  onClose,
}: {
  surface: "options" | "sidepanel";
  version: string;
  density: "compact" | "medium" | "spacious";
  onDensityChange(value: "compact" | "medium" | "spacious"): void;
  onClose?: () => void;
}) {
  return (
    <header className="wa-settings-header">
      <div className="wa-brand-mark" aria-hidden="true">
        <Sparkles size={22} />
      </div>
      <h1>Web Assist</h1>
      <span className="wa-settings-page-name">插件设置</span>
      <span className="wa-version">v{version}</span>
      <fieldset className="wa-density-toolbar">
        <legend className="wa-sr-only">设置布局</legend>
        {(
          [
            ["compact", "紧凑"],
            ["medium", "中等"],
            ["spacious", "宽松"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={density === value}
            onClick={() => onDensityChange(value)}
          >
            {label}
          </button>
        ))}
      </fieldset>
      {surface === "sidepanel" ? (
        <button type="button" className="wa-icon-command" aria-label="关闭设置" onClick={onClose}>
          <X aria-hidden="true" size={20} />
        </button>
      ) : null}
    </header>
  );
}
