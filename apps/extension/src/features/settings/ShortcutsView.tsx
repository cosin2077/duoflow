import type { ShortcutSettings } from "@web-assist/contracts";
import { Keyboard } from "lucide-react";

export function ShortcutsView({
  settings,
  onSave,
}: {
  settings: ShortcutSettings;
  onSave(settings: ShortcutSettings): void;
}) {
  const update = <K extends keyof ShortcutSettings>(key: K, value: ShortcutSettings[K]) =>
    onSave({ ...settings, [key]: value });
  return (
    <section
      className="wa-settings-section"
      aria-labelledby="shortcuts-title"
      data-settings-section="shortcuts"
    >
      <header className="wa-section-heading">
        <Keyboard aria-hidden="true" />
        <h2 id="shortcuts-title">快捷键与标注</h2>
      </header>
      <div className="wa-shortcut-grid">
        <label className="wa-field wa-panel-shortcut">
          <span>面板快捷键</span>
          <input
            aria-label="面板快捷键"
            value={settings.panel}
            onChange={(event) => update("panel", event.currentTarget.value)}
            onBlur={(event) => update("panel", event.currentTarget.value)}
          />
        </label>
        <label className="wa-field">
          <span>翻译</span>
          <input
            aria-label="翻译快捷键"
            value={settings.translate}
            onChange={(event) => update("translate", event.currentTarget.value)}
            onBlur={(event) => update("translate", event.currentTarget.value)}
          />
        </label>
        <label className="wa-field">
          <span>高亮</span>
          <input
            aria-label="高亮快捷键"
            value={settings.highlight}
            onChange={(event) => update("highlight", event.currentTarget.value)}
            onBlur={(event) => update("highlight", event.currentTarget.value)}
          />
        </label>
        <label className="wa-field">
          <span>注释</span>
          <input
            aria-label="注释快捷键"
            value={settings.note}
            onChange={(event) => update("note", event.currentTarget.value)}
            onBlur={(event) => update("note", event.currentTarget.value)}
          />
        </label>
      </div>
      <label className="wa-check-line">
        <input
          type="checkbox"
          checked={Boolean(settings.hostSelectionBySite["*"])}
          onChange={(event) =>
            update("hostSelectionBySite", {
              ...settings.hostSelectionBySite,
              "*": event.currentTarget.checked,
            })
          }
        />
        <span>
          <strong>当前站点自行实现选中文本交互</strong>
          <small>隐藏扩展的选中操作条，使用上方快捷键。</small>
        </span>
      </label>
      <div className="wa-annotation-grid">
        <label className="wa-field">
          <span>高亮引擎</span>
          <select
            value={settings.highlightEngine}
            onChange={(event) =>
              update(
                "highlightEngine",
                event.currentTarget.value as ShortcutSettings["highlightEngine"],
              )
            }
          >
            <option value="mark">mark 标记（兼容性最好）</option>
            <option value="highlight">CSS Highlight</option>
          </select>
        </label>
        <label className="wa-field">
          <span>高亮颜色</span>
          <select
            value={settings.highlightColor}
            onChange={(event) =>
              update(
                "highlightColor",
                event.currentTarget.value as ShortcutSettings["highlightColor"],
              )
            }
          >
            <option value="pink">柔粉</option>
            <option value="yellow">暖黄</option>
            <option value="green">柔绿</option>
            <option value="blue">柔蓝</option>
          </select>
        </label>
        <label className="wa-field">
          <span>注释默认颜色</span>
          <select
            value={settings.noteColor}
            onChange={(event) =>
              update("noteColor", event.currentTarget.value as ShortcutSettings["noteColor"])
            }
          >
            <option value="blue">柔蓝</option>
            <option value="pink">柔粉</option>
            <option value="yellow">暖黄</option>
            <option value="green">柔绿</option>
          </select>
        </label>
      </div>
    </section>
  );
}
