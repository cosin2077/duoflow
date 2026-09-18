import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { SidePanelApp } from "../../src/app/SidePanelApp";
import { $ui, ensureOpenUiShadowRoot } from "../../src/platform/ui/ui-root";
import surfacesStyles from "../../src/styles/surfaces.css?inline";
import "../../src/styles/surfaces.css";

const host = $ui<HTMLElement>("#root");
if (!host) throw new Error("Side Panel root is missing");
const root = ensureOpenUiShadowRoot(host, [surfacesStyles]);

createRoot(root).render(
  <StrictMode>
    <SidePanelApp />
  </StrictMode>,
);
