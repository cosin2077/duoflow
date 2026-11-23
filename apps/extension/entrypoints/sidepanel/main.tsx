import { PRODUCT_NAME } from "@web-assist/brand";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { SidePanelApp } from "../../src/app/SidePanelApp";
import menuStyles from "../../src/features/chat/sidepanel-menus.css?inline";
import settingsStyles from "../../src/features/settings/sidepanel-settings-r11.css?inline";
import skillRecordingStyles from "../../src/features/skill-recording/skill-recording-ui.css?inline";
import { $ui, ensureOpenUiShadowRoot } from "../../src/platform/ui/ui-root";
import dataStyles from "../../src/styles/r11-data.css?inline";
import sharedStyles from "../../src/styles/shared.css?inline";
import "../../src/styles/shared.css";
import polishStyles from "../../src/styles/sidepanel-polish.css?inline";

document.title = PRODUCT_NAME;

const host = $ui<HTMLElement>("#root");
if (!host) throw new Error("Side Panel root is missing");
const root = ensureOpenUiShadowRoot(host, [
  sharedStyles,
  polishStyles,
  menuStyles,
  dataStyles,
  settingsStyles,
  skillRecordingStyles,
]);

createRoot(root).render(
  <StrictMode>
    <SidePanelApp />
  </StrictMode>,
);
