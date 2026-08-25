import type { ShortcutSettings } from "@web-assist/contracts";
import { Keyboard } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export function ShortcutsView({
  settings,
  siteKey,
  onSave,
}: {
  settings: ShortcutSettings;
  siteKey?: string;
  onSave(settings: ShortcutSettings): void;
}) {
  const [draft, setDraft] = useState(settings);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setDraft(settings);
  }, [settings]);
  const change = <K extends keyof ShortcutSettings>(key: K, value: ShortcutSettings[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };
  const commit = <K extends keyof ShortcutSettings>(key: K, value: ShortcutSettings[K]) => {
    editing.current = false;
    const next = { ...draft, [key]: value };
    setDraft(next);
    onSave(next);
  };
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
            value={draft.panel}
            onFocus={() => {
              editing.current = true;
            }}
            onChange={(event) => change("panel", event.currentTarget.value)}
            onBlur={(event) => commit("panel", event.currentTarget.value)}
          />
        </label>
        <label className="wa-field">
          <span>翻译</span>
          <input
            aria-label="翻译快捷键"
            value={draft.translate}
            onFocus={() => {
              editing.current = true;
            }}
            onChange={(event) => change("translate", event.currentTarget.value)}
            onBlur={(event) => commit("translate", event.currentTarget.value)}
          />
        </label>
        <label className="wa-field">
          <span>高亮</span>
          <input
            aria-label="高亮快捷键"
            value={draft.highlight}
            onFocus={() => {
              editing.current = true;
            }}
            onChange={(event) => change("highlight", event.currentTarget.value)}
            onBlur={(event) => commit("highlight", event.currentTarget.value)}
          />
        </label>
        <label className="wa-field">
          <span>注释</span>
          <input
            aria-label="注释快捷键"
            value={draft.note}
            onFocus={() => {
              editing.current = true;
            }}
            onChange={(event) => change("note", event.currentTarget.value)}
            onBlur={(event) => commit("note", event.currentTarget.value)}
          />
        </label>
        <label className="wa-field">
          <span>截图</span>
          <input
            aria-label="截图快捷键"
            value={draft.screenshot}
            onFocus={() => {
              editing.current = true;
            }}
            onChange={(event) => change("screenshot", event.currentTarget.value)}
            onBlur={(event) => commit("screenshot", event.currentTarget.value)}
          />
        </label>
        <label className="wa-field">
          <span>截图来源</span>
          <select
            aria-label="截图来源"
            value={draft.screenshotMode}
            onChange={(event) =>
              commit(
                "screenshotMode",
                event.currentTarget.value as ShortcutSettings["screenshotMode"],
              )
            }
          >
            <option value="page">当前页面</option>
            <option value="screen">屏幕共享</option>
          </select>
        </label>
      </div>
      <label className="wa-check-line">
        <input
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
        <span>
          <strong>当前站点自行实现选中文本交互</strong>
          <small>{siteKey ? `${siteKey} 隐藏扩展选中操作条` : "当前标签页不是网页"}</small>
        </span>
      </label>
      <div className="wa-annotation-grid">
        <label className="wa-field">
          <span>高亮引擎</span>
          <select
            value={draft.highlightEngine}
            onChange={(event) =>
              commit(
                "highlightEngine",
                event.currentTarget.value as ShortcutSettings["highlightEngine"],
              )
            }
          >
            <option value="mark">mark 标记（适用范围最广）</option>
            <option value="highlight">CSS Highlight</option>
          </select>
        </label>
        <label className="wa-field">
          <span>高亮颜色</span>
          <select
            value={draft.highlightColor}
            onChange={(event) =>
              commit(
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
            value={draft.noteColor}
            onChange={(event) =>
              commit("noteColor", event.currentTarget.value as ShortcutSettings["noteColor"])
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
