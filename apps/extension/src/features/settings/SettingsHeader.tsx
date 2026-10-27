import { WebAssistIcon } from "../chat/WebAssistIcon";

function webAssistLogoUrl(): string {
  return typeof chrome !== "undefined" && chrome.runtime?.getURL
    ? chrome.runtime.getURL("icons/web-assist-logo.png")
    : "/icons/web-assist-logo.png";
}

export function SettingsHeader({
  version,
  onClose,
  surface = "options",
}: {
  version: string;
  onClose?: () => void;
  surface?: "options" | "sidepanel";
}) {
  if (surface === "sidepanel") return null;
  return (
    <header className="wa-settings-header">
      {(
        <>
          <div className="wa-brand-mark" aria-hidden="true">
            <img src={webAssistLogoUrl()} alt="" width={128} height={128} draggable={false} />
          </div>
          <h1>Web Assist</h1>
        </>
      )}
      <span className="wa-settings-page-name">插件设置</span>
      <span className="wa-version">v{version}</span>
      <button
        type="button"
        className="wa-icon-command"
        aria-label="关闭设置"
        onClick={onClose ?? (() => window.close())}
      >
        <WebAssistIcon name="x" aria-hidden="true" />
      </button>
    </header>
  );
}
