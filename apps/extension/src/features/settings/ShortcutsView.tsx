import { type ShortcutSettings, ShortcutSettingsSchema } from "@web-assist/contracts";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import { useDebouncedCommit } from "./use-debounced-commit";

export function ShortcutsView({
  settings,
  siteKey,
  onSave,
  resetSignal,
}: {
  settings: ShortcutSettings;
  siteKey?: string;
  onSave(settings: ShortcutSettings): void;
  resetSignal?: number;
}) {
  const { draft, setDraft, flush, commitNow } = useDebouncedCommit({
    value: settings,
    onCommit: onSave,
    isValid: (candidate) => ShortcutSettingsSchema.safeParse(candidate).success,
    resetSignal,
  });
  const change = <K extends keyof ShortcutSettings>(key: K, value: ShortcutSettings[K]) => {
    setDraft({ ...draft, [key]: value });
  };
  const commit = <K extends keyof ShortcutSettings>(key: K, value: ShortcutSettings[K]) => {
    const next = { ...draft, [key]: value };
    commitNow(next);
  };
  return (
    <section
      className="wa-settings-section"
      aria-labelledby="shortcuts-title"
      data-settings-section="shortcuts"
    >
      <header className="wa-section-heading">
        <WebAssistIcon name="keyboard" aria-hidden="true" />
        <h2 id="shortcuts-title">快捷键与标注</h2>
      </header>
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
              value={draft.panel}
              onChange={(event) => change("panel", event.currentTarget.value)}
              onBlur={flush}
            />
            <span className="wa-shortcut-suffix">打开/关闭</span>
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
              value={draft.screenshot}
              onChange={(event) => change("screenshot", event.currentTarget.value)}
              onBlur={flush}
            />
            <span className="wa-shortcut-suffix">选区截图</span>
          </div>
          <div className="wa-shot-mode">
            <select
              className="wa-input-f"
              aria-label="截图识别模式"
              value={draft.screenshotMode}
              onChange={(event) =>
                commit(
                  "screenshotMode",
                  event.currentTarget.value as ShortcutSettings["screenshotMode"],
                )
              }
            >
              <option value="page">页面内选区</option>
              <option value="screen">屏幕级（需授权共享）</option>
            </select>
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
                value={draft.note}
                onChange={(event) => change("note", event.currentTarget.value)}
                onBlur={flush}
              />
            </label>
          </div>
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
      <div className="wa-select-grid" data-settings-level="advanced">
        <div className="wa-select-field">
          <label htmlFor="wa-highlight-engine">高亮引擎</label>
          <select
            id="wa-highlight-engine"
            className="wa-input-f"
            value={draft.highlightEngine}
            onChange={(event) =>
              commit(
                "highlightEngine",
                event.currentTarget.value as ShortcutSettings["highlightEngine"],
              )
            }
          >
            <option value="mark">mark 标记（兼容性最好）</option>
            <option value="highlight">CSS Highlight（零 DOM 污染）</option>
          </select>
        </div>
        <div className="wa-select-field">
          <label htmlFor="wa-highlight-color">高亮颜色</label>
          <select
            id="wa-highlight-color"
            className="wa-input-f"
            value={draft.highlightColor}
            onChange={(event) =>
              commit(
                "highlightColor",
                event.currentTarget.value as ShortcutSettings["highlightColor"],
              )
            }
          >
            <option value="yellow">柔黄</option>
            <option value="green">柔绿</option>
            <option value="blue">柔蓝</option>
            <option value="pink">柔粉</option>
          </select>
        </div>
        <div className="wa-select-field">
          <label htmlFor="wa-note-color">注释默认颜色</label>
          <select
            id="wa-note-color"
            className="wa-input-f"
            value={draft.noteColor}
            onChange={(event) =>
              commit("noteColor", event.currentTarget.value as ShortcutSettings["noteColor"])
            }
          >
            <option value="yellow">柔黄</option>
            <option value="green">柔绿</option>
            <option value="blue">柔蓝</option>
            <option value="pink">柔粉</option>
          </select>
        </div>
      </div>
    </section>
  );
}
