import {
  type AgentBehaviorSettings,
  type ShortcutSettings,
  ShortcutSettingsSchema,
} from "@web-assist/contracts";
import { useEffect, useState } from "react";
import { Select } from "../../platform/ui/Select";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import { SettingsSection } from "./SettingsDesign";
import { SettingsSelect } from "./SettingsSelect";
import { SiteOverrideButton } from "./SiteOverrideButton";
import { useDebouncedCommit } from "./use-debounced-commit";

type ChromeCommand = { name?: string; description?: string; shortcut?: string };

export function ShortcutsView({
  settings,
  agent,
  siteKey,
  siteAgentOverride,
  onSave,
  onAgentChange,
  onSiteAgentOverrideChange,
  resetSignal,
  commandsSource,
  onOpenChromeShortcuts,
}: {
  settings: ShortcutSettings;
  agent?: AgentBehaviorSettings;
  siteKey?: string;
  siteAgentOverride?: { holdToExplainEnabled?: boolean };
  onSave(settings: ShortcutSettings): void;
  onAgentChange?(settings: AgentBehaviorSettings): void;
  onSiteAgentOverrideChange?(override: { holdToExplainEnabled?: boolean } | undefined): void;
  resetSignal?: number;
  commandsSource?: { getAll(): Promise<ChromeCommand[]> };
  onOpenChromeShortcuts?: () => void;
}) {
  const { draft, setDraft, flush, commitNow } = useDebouncedCommit({
    value: settings,
    onCommit: onSave,
    isValid: (candidate) => ShortcutSettingsSchema.safeParse(candidate).success,
    resetSignal,
  });
  const validation = ShortcutSettingsSchema.safeParse(draft);
  const invalid = (field: keyof ShortcutSettings) =>
    !validation.success && validation.error.issues.some((issue) => issue.path[0] === field);
  const change = <K extends keyof ShortcutSettings>(key: K, value: ShortcutSettings[K]) => {
    setDraft({ ...draft, [key]: value });
  };
  const commit = <K extends keyof ShortcutSettings>(key: K, value: ShortcutSettings[K]) => {
    const next = { ...draft, [key]: value };
    commitNow(next);
  };
  const effectiveHoldToExplainEnabled =
    siteAgentOverride?.holdToExplainEnabled ?? agent?.holdToExplainEnabled ?? true;
  const [chromeCommands, setChromeCommands] = useState<ChromeCommand[]>([]);
  const [commandsHint, setCommandsHint] = useState<string>();
  useEffect(() => {
    let active = true;
    const source = commandsSource ?? {
      getAll: async () =>
        typeof chrome !== "undefined" && chrome.commands?.getAll
          ? await chrome.commands.getAll()
          : [],
    };
    source
      .getAll()
      .then((commands) => {
        if (active) setChromeCommands(commands);
      })
      .catch(() => {
        if (active)
          setCommandsHint("无法读取浏览器快捷键，请在 chrome://extensions/shortcuts 查看。");
      });
    return () => {
      active = false;
    };
  }, [commandsSource]);
  const openChromeShortcuts =
    onOpenChromeShortcuts ??
    (() => {
      void chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
    });
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="shortcuts-title"
      data-settings-section="shortcuts"
      title="快捷键与标注"
      heading={
        <header className="wa-section-heading">
          <WebAssistIcon name="keyboard" aria-hidden="true" />
          <h2 id="shortcuts-title">快捷键与标注</h2>
        </header>
      }
    >
      <div className="wa-shortcuts-layout">
        <div>
          <div className="wa-subtitle">面板快捷键</div>
          <div className="wa-shortcut-main">
            <input
              className="wa-input-f"
              type="text"
              aria-label="面板快捷键"
              placeholder="a 或 ctrl+shift+a"
              spellCheck={false}
              aria-invalid={invalid("panel")}
              value={draft.panel}
              onChange={(event) => change("panel", event.currentTarget.value)}
              onBlur={flush}
            />
            <span className="wa-shortcut-suffix">打开/关闭</span>
          </div>
        </div>
        <div>
          <div className="wa-subtitle">页面最大化</div>
          <div className="wa-shortcut-main">
            <input
              className="wa-input-f"
              type="text"
              aria-label="页面最大化快捷键"
              placeholder="alt+shift+m"
              spellCheck={false}
              aria-invalid={invalid("maximizePanel")}
              value={draft.maximizePanel}
              onChange={(event) => change("maximizePanel", event.currentTarget.value)}
              onBlur={flush}
            />
            <span className="wa-shortcut-suffix">最大化/还原</span>
          </div>
        </div>
        <div>
          <div className="wa-subtitle">截图识别</div>
          <div className="wa-shortcut-main">
            <input
              className="wa-input-f"
              type="text"
              aria-label="截图识别快捷键"
              placeholder="alt+s"
              spellCheck={false}
              aria-invalid={invalid("screenshot")}
              value={draft.screenshot}
              onChange={(event) => change("screenshot", event.currentTarget.value)}
              onBlur={flush}
            />
            <span className="wa-shortcut-suffix">选区截图</span>
          </div>
          <div className="wa-shot-mode">
            <SettingsSelect
              ariaLabel="截图识别模式"
              triggerClassName="wa-select-trigger"
              value={draft.screenshotMode}
              options={[
                { value: "page", label: "页面内选区" },
                { value: "screen", label: "屏幕级（需授权共享）" },
              ]}
              onChange={(value) =>
                commit("screenshotMode", value as ShortcutSettings["screenshotMode"])
              }
            />
          </div>
        </div>
        <div>
          <div className="wa-subtitle">选中文本后的快捷操作</div>
          <div className="wa-quick-grid">
            <label className="wa-quick-field">
              <span>翻译</span>
              <input
                className="wa-input-f"
                aria-label="翻译快捷键"
                placeholder="alt+t"
                spellCheck={false}
                aria-invalid={invalid("translate")}
                value={draft.translate}
                onChange={(event) => change("translate", event.currentTarget.value)}
                onBlur={flush}
              />
            </label>
            <label className="wa-quick-field">
              <span>高亮</span>
              <input
                className="wa-input-f"
                aria-label="高亮快捷键"
                placeholder="alt+y"
                spellCheck={false}
                aria-invalid={invalid("highlight")}
                value={draft.highlight}
                onChange={(event) => change("highlight", event.currentTarget.value)}
                onBlur={flush}
              />
            </label>
            <label className="wa-quick-field">
              <span>注释</span>
              <input
                className="wa-input-f"
                aria-label="注释快捷键"
                placeholder="alt+n"
                spellCheck={false}
                aria-invalid={invalid("note")}
                value={draft.note}
                onChange={(event) => change("note", event.currentTarget.value)}
                onBlur={flush}
              />
            </label>
          </div>
        </div>
      </div>
      <div className="wa-settings-chrome-commands">
        <div className="wa-subtitle">浏览器快捷键</div>
        {chromeCommands.length > 0 ? (
          <ul className="wa-settings-chrome-command-list">
            {chromeCommands.map((command) => (
              <li key={command.name}>
                <span>{command.description || command.name}</span>
                <code>{command.shortcut || "未设置"}</code>
              </li>
            ))}
          </ul>
        ) : (
          <small>
            {commandsHint ??
              "未读取到浏览器级快捷键；建议键被占用时 Chrome 会留空，可到 Chrome 中设置。"}
          </small>
        )}
        <div className="wa-settings-chrome-command-actions">
          <button type="button" onClick={() => openChromeShortcuts()}>
            在 Chrome 中修改快捷键
          </button>
          <small>打开 chrome://extensions/shortcuts，查看或修改浏览器级快捷键。</small>
        </div>
      </div>
      <div className="wa-shortcut-check-row" data-settings-level="advanced">
        <input
          id="wa-host-selection"
          type="checkbox"
          disabled={!siteKey}
          checked={siteKey ? Boolean(draft.hostSelectionBySite[siteKey]) : false}
          onChange={(event) =>
            commit("hostSelectionBySite", {
              ...draft.hostSelectionBySite,
              ...(siteKey ? { [siteKey]: event.currentTarget.checked } : {}),
            })
          }
        />
        <label htmlFor="wa-host-selection">
          当前站点自行实现选中文本交互
          <small>
            隐藏脚本的选中操作条，改用上方快捷键；适合微信读书等已有划线/笔记功能的站点。
          </small>
        </label>
      </div>
      {agent !== undefined && onAgentChange !== undefined ? (
        <div className="wa-capability-row">
          <label className="wa-capability-copy" htmlFor="wa-hold-to-explain">
            <strong>按住 Alt/Option 拖选后立即理解</strong>
            <span>松开鼠标后自动选择翻译或解释；与站点快捷键冲突时可仅对本站关闭。</span>
          </label>
          <div className="wa-field-control wa-site-agent-control">
            <label className="wa-switch" htmlFor="wa-hold-to-explain">
              <input
                id="wa-hold-to-explain"
                type="checkbox"
                role="switch"
                aria-label="按住 Alt/Option 拖选后立即理解"
                aria-checked={effectiveHoldToExplainEnabled}
                checked={effectiveHoldToExplainEnabled}
                onChange={(event) => {
                  const value = event.currentTarget.checked;
                  if (siteAgentOverride !== undefined && onSiteAgentOverrideChange !== undefined) {
                    onSiteAgentOverrideChange({
                      ...siteAgentOverride,
                      holdToExplainEnabled: value,
                    });
                  } else {
                    onAgentChange({ ...agent, holdToExplainEnabled: value });
                  }
                }}
              />
              <span className="wa-switch-track" aria-hidden="true" />
            </label>
            <SiteOverrideButton
              active={siteAgentOverride !== undefined}
              disabled={siteKey === undefined || onSiteAgentOverrideChange === undefined}
              label="按住 Alt/Option 拖选后立即理解"
              scopeKey="holdToExplainEnabled"
              onClick={() => {
                if (onSiteAgentOverrideChange === undefined) return;
                onSiteAgentOverrideChange(
                  siteAgentOverride === undefined
                    ? { holdToExplainEnabled: agent.holdToExplainEnabled }
                    : undefined,
                );
              }}
            />
          </div>
        </div>
      ) : null}
      <div className="wa-select-grid" data-settings-level="advanced">
        <div className="wa-select-field">
          <label htmlFor="wa-highlight-engine">高亮引擎</label>
          <Select
            id="wa-highlight-engine"
            className="wa-input-f"
            value={draft.highlightEngine}
            onChange={(value) =>
              commit("highlightEngine", value as ShortcutSettings["highlightEngine"])
            }
          >
            <option value="mark">mark 标记（兼容性最好）</option>
            <option value="highlight">CSS Highlight（零 DOM 污染）</option>
          </Select>
        </div>
        <div className="wa-select-field">
          <label htmlFor="wa-highlight-color">高亮颜色</label>
          <Select
            id="wa-highlight-color"
            className="wa-input-f"
            value={draft.highlightColor}
            onChange={(value) =>
              commit("highlightColor", value as ShortcutSettings["highlightColor"])
            }
          >
            <option value="yellow">柔黄</option>
            <option value="green">柔绿</option>
            <option value="blue">柔蓝</option>
            <option value="pink">柔粉</option>
          </Select>
        </div>
        <div className="wa-select-field">
          <label htmlFor="wa-note-color">注释默认颜色</label>
          <Select
            id="wa-note-color"
            className="wa-input-f"
            value={draft.noteColor}
            onChange={(value) => commit("noteColor", value as ShortcutSettings["noteColor"])}
          >
            <option value="yellow">柔黄</option>
            <option value="green">柔绿</option>
            <option value="blue">柔蓝</option>
            <option value="pink">柔粉</option>
          </Select>
        </div>
      </div>
    </SettingsSection>
  );
}
