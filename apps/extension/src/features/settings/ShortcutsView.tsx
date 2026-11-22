import {
  type AgentBehaviorSettings,
  type ShortcutSettings,
  ShortcutSettingsSchema,
} from "@web-assist/contracts";
import { useEffect, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { Select } from "../../platform/ui/Select";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import { SettingsSection, useSettingsDesign } from "./SettingsDesign";
import "./sidepanel-settings-r11.css";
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
  const { t } = useI18n();
  const sidepanel = useSettingsDesign();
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
        if (active) setCommandsHint(t("settings.shortcuts.browserReadError"));
      });
    return () => {
      active = false;
    };
  }, [commandsSource, t]);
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
      title={t("settings.shortcuts.title")}
      heading={
        <header className="wa-section-heading">
          <WebAssistIcon name="keyboard" aria-hidden="true" />
          <h2 id="shortcuts-title">{t("settings.shortcuts.title")}</h2>
        </header>
      }
    >
      <div className="wa-shortcuts-layout">
        <div>
          <div className="wa-subtitle">{t("settings.shortcuts.panelLabel")}</div>
          <div className="wa-shortcut-main">
            <input
              className="wa-input-f"
              type="text"
              aria-label={t("settings.shortcuts.panelLabel")}
              placeholder={t("settings.shortcuts.panelPlaceholder")}
              spellCheck={false}
              aria-invalid={invalid("panel")}
              value={draft.panel}
              onChange={(event) => change("panel", event.currentTarget.value)}
              onBlur={flush}
            />
            <span className="wa-shortcut-suffix">{t("settings.shortcuts.panelSuffix")}</span>
          </div>
        </div>
        <div>
          <div className="wa-subtitle">{t("settings.shortcuts.screenshotTitle")}</div>
          <div className="wa-shortcut-main">
            <input
              className="wa-input-f"
              type="text"
              aria-label={t("settings.shortcuts.screenshotAria")}
              placeholder="alt+s"
              spellCheck={false}
              aria-invalid={invalid("screenshot")}
              value={draft.screenshot}
              onChange={(event) => change("screenshot", event.currentTarget.value)}
              onBlur={flush}
            />
            <span className="wa-shortcut-suffix">{t("settings.shortcuts.screenshotSuffix")}</span>
          </div>
          <div className="wa-shot-mode">
            <SettingsSelect
              ariaLabel={t("settings.shortcuts.screenshotModeAria")}
              triggerClassName="wa-select-trigger"
              value={draft.screenshotMode}
              options={[
                { value: "page", label: t("settings.shortcuts.screenshotModePage") },
                { value: "screen", label: t("settings.shortcuts.screenshotModeScreen") },
              ]}
              onChange={(value) =>
                commit("screenshotMode", value as ShortcutSettings["screenshotMode"])
              }
            />
          </div>
        </div>
        <div className="wa-r11-quick">
          <div className="wa-subtitle">{t("settings.shortcuts.selectionQuick")}</div>
          {(
            [
              [
                t("settings.shortcuts.translate"),
                t("settings.shortcuts.translateAria"),
                "translate",
                "alt+t",
              ],
              [
                t("settings.shortcuts.highlight"),
                t("settings.shortcuts.highlightAria"),
                "highlight",
                "alt+y",
              ],
              [t("settings.shortcuts.note"), t("settings.shortcuts.noteAria"), "note", "alt+n"],
            ] as const
          ).map(([label, aria, key, placeholder]) => (
            <label key={key} className="wa-r11-quick-row">
              <span>{label}</span>
              <input
                className="wa-input-f"
                aria-label={aria}
                placeholder={placeholder}
                spellCheck={false}
                aria-invalid={invalid(key)}
                value={draft[key]}
                onChange={(event) => change(key, event.currentTarget.value)}
                onBlur={flush}
              />
            </label>
          ))}
        </div>
      </div>
      <div className="wa-settings-chrome-commands wa-r11-commands">
        <div className="wa-subtitle">{t("settings.shortcuts.browserTitle")}</div>
        {chromeCommands.length > 0 ? (
          <>
            <ul className="wa-settings-chrome-command-list">
              {chromeCommands.map((command) => (
                <li key={command.name}>
                  <span>
                    {!sidepanel && command.name === "_execute_action"
                      ? t("settings.shortcuts.openAction")
                      : command.description || command.name}
                  </span>
                  <code>{command.shortcut || t("settings.shortcuts.unset")}</code>
                </li>
              ))}
            </ul>
            <small>{t("settings.shortcuts.browserNote")}</small>
          </>
        ) : (
          <small>{commandsHint ?? t("settings.shortcuts.browserEmpty")}</small>
        )}
        <div className="wa-settings-chrome-command-actions">
          <button type="button" onClick={() => openChromeShortcuts()}>
            {t("settings.shortcuts.editInChrome")}
          </button>
          <small>{t("settings.shortcuts.editInChromeHint")}</small>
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
          {t("settings.shortcuts.hostSelection")}
          <small>{t("settings.shortcuts.hostSelectionHint")}</small>
        </label>
      </div>
      {agent !== undefined && onAgentChange !== undefined ? (
        <div className="wa-capability-row">
          <label className="wa-capability-copy" htmlFor="wa-hold-to-explain">
            <strong>{t("settings.shortcuts.holdToExplain")}</strong>
            <span>{t("settings.shortcuts.holdToExplainDesc")}</span>
          </label>
          <div className="wa-field-control wa-site-agent-control">
            <label className="wa-switch" htmlFor="wa-hold-to-explain">
              <input
                id="wa-hold-to-explain"
                type="checkbox"
                role="switch"
                aria-label={t("settings.shortcuts.holdToExplain")}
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
              label={t("settings.shortcuts.holdToExplain")}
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
          <label htmlFor="wa-highlight-engine">{t("settings.shortcuts.highlightEngine")}</label>
          <Select
            id="wa-highlight-engine"
            className="wa-input-f"
            value={draft.highlightEngine}
            onChange={(value) =>
              commit("highlightEngine", value as ShortcutSettings["highlightEngine"])
            }
          >
            <option value="mark">{t("settings.shortcuts.engineMark")}</option>
            <option value="highlight">{t("settings.shortcuts.engineCss")}</option>
          </Select>
        </div>
        <div className="wa-select-field">
          <label htmlFor="wa-highlight-color">{t("settings.shortcuts.highlightColor")}</label>
          <Select
            id="wa-highlight-color"
            className="wa-input-f"
            value={draft.highlightColor}
            onChange={(value) =>
              commit("highlightColor", value as ShortcutSettings["highlightColor"])
            }
          >
            <option value="yellow">{t("settings.shortcuts.colorYellow")}</option>
            <option value="green">{t("settings.shortcuts.colorGreen")}</option>
            <option value="blue">{t("settings.shortcuts.colorBlue")}</option>
            <option value="pink">{t("settings.shortcuts.colorPink")}</option>
          </Select>
        </div>
        <div className="wa-select-field">
          <label htmlFor="wa-note-color">{t("settings.shortcuts.noteColor")}</label>
          <Select
            id="wa-note-color"
            className="wa-input-f"
            value={draft.noteColor}
            onChange={(value) => commit("noteColor", value as ShortcutSettings["noteColor"])}
          >
            <option value="yellow">{t("settings.shortcuts.colorYellow")}</option>
            <option value="green">{t("settings.shortcuts.colorGreen")}</option>
            <option value="blue">{t("settings.shortcuts.colorBlue")}</option>
            <option value="pink">{t("settings.shortcuts.colorPink")}</option>
          </Select>
        </div>
      </div>
    </SettingsSection>
  );
}
