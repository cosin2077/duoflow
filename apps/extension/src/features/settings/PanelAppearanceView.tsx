import type { AgentBehaviorSettings } from "@web-assist/contracts";
import { useEffect, useRef, useState } from "react";
import { WebAssistIcon } from "../chat/WebAssistIcon";

export function PanelAppearanceView({
  agent,
  resetSignal,
  onChange,
}: {
  agent: AgentBehaviorSettings;
  resetSignal: number;
  onChange(
    patch: Pick<AgentBehaviorSettings, "uiMode"> | Pick<AgentBehaviorSettings, "panelOpacity">,
  ): void;
}) {
  const [opacity, setOpacity] = useState(agent.panelOpacity);
  const lastCommitted = useRef(agent.panelOpacity);
  useEffect(() => {
    // A failed save can require resetting the slider even when the saved value is unchanged.
    void resetSignal;
    setOpacity(agent.panelOpacity);
    lastCommitted.current = agent.panelOpacity;
  }, [agent.panelOpacity, resetSignal]);
  const commitOpacity = (value: number) => {
    if (lastCommitted.current === value) return;
    lastCommitted.current = value;
    onChange({ panelOpacity: value });
  };
  return (
    <section
      className="wa-settings-section"
      aria-labelledby="appearance-title"
      data-settings-section="appearance"
    >
      <header className="wa-section-heading">
        <WebAssistIcon name="eye" aria-hidden="true" />
        <h2 id="appearance-title">面板外观</h2>
      </header>
      <fieldset className="wa-settings-shell-density">
        <legend>界面模式</legend>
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
      </fieldset>
      <label className="wa-settings-opacity">
        <span>面板不透明度：{opacity}%</span>
        <input
          type="range"
          min="20"
          max="100"
          step="5"
          aria-label="面板不透明度"
          value={opacity}
          onChange={(event) => setOpacity(Number(event.currentTarget.value))}
          onPointerUp={(event) => commitOpacity(Number(event.currentTarget.value))}
          onKeyUp={(event) => {
            if (
              [
                "ArrowLeft",
                "ArrowRight",
                "ArrowUp",
                "ArrowDown",
                "Home",
                "End",
                "PageUp",
                "PageDown",
              ].includes(event.key)
            )
              commitOpacity(Number(event.currentTarget.value));
          }}
          onBlur={(event) => commitOpacity(Number(event.currentTarget.value))}
        />
        <small>仅对完整页面面板生效。两种界面共享会话。</small>
      </label>
    </section>
  );
}
