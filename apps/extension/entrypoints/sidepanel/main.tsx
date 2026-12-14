import { PRODUCT_NAME } from "@duoflow/brand";
import { mountExtensionSurface } from "../../src/app/mount-extension-surface";
import { SidePanelApp } from "../../src/app/SidePanelApp";
import menuStyles from "../../src/features/chat/sidepanel-menus.css?inline";
import settingsStyles from "../../src/features/settings/sidepanel-settings-r11.css?inline";
import skillRecordingStyles from "../../src/features/skill-recording/skill-recording-ui.css?inline";
import "../../src/styles/host-document.css";
import dataStyles from "../../src/styles/r11-data.css?inline";
import sharedStyles from "../../src/styles/shared.css?inline";
import polishStyles from "../../src/styles/sidepanel-polish.css?inline";

mountExtensionSurface({
  surfaceName: "Side Panel",
  initialTitle: PRODUCT_NAME,
  shadowStyles: [
    sharedStyles,
    polishStyles,
    menuStyles,
    dataStyles,
    settingsStyles,
    skillRecordingStyles,
  ],
  children: <SidePanelApp />,
});
