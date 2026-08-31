import { X } from "lucide-react";
import { WebAssistIcon } from "../chat/WebAssistIcon";

export function SettingsHeader({ version, onClose }: { version: string; onClose?: () => void }) {
  return (
    <header className="wa-settings-header">
      <div className="wa-brand-mark" aria-hidden="true">
        <WebAssistIcon name="sparkles" />
      </div>
      <h1>Web Assist</h1>
      <span className="wa-settings-page-name">插件设置</span>
      <span className="wa-version">v{version}</span>
      <button
        type="button"
        className="wa-icon-command"
        aria-label="关闭设置"
        onClick={onClose ?? (() => window.close())}
      >
        <X aria-hidden="true" size={20} />
      </button>
    </header>
  );
}
