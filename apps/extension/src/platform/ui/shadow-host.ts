import type { UiThemePreference } from "@duoflow/contracts";
import tokensVarsStyles from "../../styles/tokens-vars.css?inline";
import { applyUiThemeAttribute, isUiThemePreference } from "./theme";

export const DUOFLOW_OWNED_ATTRIBUTE = "data-duoflow-owned";

export interface ShadowOverlayHostOptions {
  name: string;
  zIndex: number;
  mode?: "open" | "closed";
  styles?: readonly string[];
  parent?: HTMLElement | null;
  pointerEvents?: "none" | "auto";
  includeTokens?: boolean;
}

export interface ShadowOverlayHost {
  host: HTMLDivElement;
  shadow: ShadowRoot;
  mount: HTMLDivElement;
  setTheme(theme: UiThemePreference): void;
  destroy(): void;
}

/**
 * Canonical host-page Shadow DOM factory for overlays and imperative widgets.
 * Stamps the single `data-duoflow-owned="true"` ownership marker, injects pure
 * `tokens-vars.css`, and keeps `data-wa-theme` synchronized with user preference.
 */
export function createShadowOverlayHost(
  ownerDocument: Document,
  options: ShadowOverlayHostOptions,
): ShadowOverlayHost {
  const host = ownerDocument.createElement("div");
  host.setAttribute(DUOFLOW_OWNED_ATTRIBUTE, "true");
  host.dataset.duoflowSurface = options.name;
  host.style.setProperty("all", "initial", "important");
  host.style.setProperty("display", "block", "important");
  host.style.setProperty("position", "fixed", "important");
  host.style.setProperty("inset", "0", "important");
  host.style.setProperty("width", "100vw", "important");
  host.style.setProperty("height", "100vh", "important");
  host.style.setProperty("z-index", String(options.zIndex), "important");
  host.style.setProperty("pointer-events", options.pointerEvents ?? "none", "important");

  const shadow = host.attachShadow({ mode: options.mode ?? "open" });
  const sheetList = [
    ...(options.includeTokens === false ? [] : [tokensVarsStyles]),
    ...(options.styles ?? []),
  ];
  for (const css of sheetList) {
    if (!css) continue;
    const style = ownerDocument.createElement("style");
    style.textContent = css;
    shadow.append(style);
  }

  const mount = ownerDocument.createElement("div");
  mount.className = "wa-root";
  shadow.append(mount);

  const setTheme = (theme: UiThemePreference) => {
    applyUiThemeAttribute(host, theme);
    applyUiThemeAttribute(mount, theme);
  };

  let onMessage: ((message: unknown) => void) | undefined;
  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage?.addListener) {
    onMessage = (message: unknown) => {
      if (
        typeof message === "object" &&
        message !== null &&
        (message as { type?: unknown }).type === "duoflow.uiTheme.changed"
      ) {
        const next = (message as { uiTheme?: unknown }).uiTheme;
        if (isUiThemePreference(next)) setTheme(next);
      }
    };
    chrome.runtime.onMessage.addListener(onMessage);
  }

  const parent = options.parent ?? ownerDocument.documentElement ?? ownerDocument.body;
  parent?.append(host);

  return {
    host,
    shadow,
    mount,
    setTheme,
    destroy() {
      if (onMessage && typeof chrome !== "undefined") {
        chrome.runtime?.onMessage?.removeListener(onMessage);
      }
      host.remove();
    },
  };
}
