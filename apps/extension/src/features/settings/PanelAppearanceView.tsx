import type { AgentBehaviorSettings } from "@web-assist/contracts";
import { WebAssistIcon } from "../chat/WebAssistIcon";
import { SettingsField, SettingsSection, useSettingsDesign } from "./SettingsDesign";

export function PanelAppearanceView({
  agent,
  onChange,
}: {
  agent: AgentBehaviorSettings;
  onChange(patch: Pick<AgentBehaviorSettings, "uiMode">): void;
}) {
  const sidepanel = useSettingsDesign();
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="appearance-title"
      data-settings-section="appearance"
      title="面板外观"
      heading={
        <header className="wa-section-heading">
          <WebAssistIcon name="eye" aria-hidden="true" />
          <h2 id="appearance-title">面板外观</h2>
        </header>
      }
    >
      {sidepanel ? (
        <SettingsField label="界面模式">
          {" "}
          <div className="wa-set-seg" role="radiogroup" aria-label="界面模式">
            {(["full", "mini"] as const).map((mode) => (
              <label key={mode}>
                <input
                  className="wa-sr-only"
                  type="radio"
                  name="wa-appearance-mode"
                  value={mode}
                  checked={agent.uiMode === mode}
                  onChange={() => onChange({ uiMode: mode })}
                />
                {mode === "full" ? "完整面板" : "Mini HUD"}
              </label>
            ))}
          </div>
        </SettingsField>
      ) : (
        <>
          {" "}
          <fieldset className="wa-settings-mode-fieldset">
            <legend>界面模式</legend>
            <div className="wa-panel-mode-options">
              {(["full", "mini"] as const).map((mode) => (
                <label key={mode}>
                  <input
                    type="radio"
                    name="wa-appearance-mode"
                    value={mode}
                    checked={agent.uiMode === mode}
                    onChange={() => onChange({ uiMode: mode })}
                  />
                  {mode === "full" ? "完整面板" : "Mini HUD"}
                </label>
              ))}
            </div>
          </fieldset>
        </>
      )}
    </SettingsSection>
  );
}
