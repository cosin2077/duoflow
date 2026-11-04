import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { SidePanelApp } from "../../src/app/SidePanelApp";
import menuStyles from "../../src/features/chat/sidepanel-menus.css?inline";
import settingsStyles from "../../src/features/settings/sidepanel-settings-r11.css?inline";
import { $ui, ensureOpenUiShadowRoot } from "../../src/platform/ui/ui-root";
import chatStyles from "../../src/styles/r11-chat.css?inline";
import dataStyles from "../../src/styles/r11-data.css?inline";
import polishStyles from "../../src/styles/sidepanel-polish.css?inline";
import surfacesStyles from "../../src/styles/surfaces.css?inline";
import "../../src/styles/surfaces.css";

const host = $ui<HTMLElement>("#root");
if (!host) throw new Error("Side Panel root is missing");
const root = ensureOpenUiShadowRoot(host, [
  surfacesStyles,
  polishStyles,
  menuStyles,
  dataStyles,
  settingsStyles,
  chatStyles,
]);

createRoot(root).render(
  <StrictMode>
    <SidePanelApp />
  </StrictMode>,
);
