import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { OptionsApp } from "../../src/app/OptionsApp";
import optionsStyles from "../../src/features/settings/options-page.css?inline";
import { $ui, ensureOpenUiShadowRoot } from "../../src/platform/ui/ui-root";
import surfacesStyles from "../../src/styles/surfaces.css?inline";
import "../../src/styles/surfaces.css";
import "../../src/features/settings/options-page.css";

document.body.style.backgroundColor = "var(--wa-paper)";
document.body.style.margin = "0";

const host = $ui<HTMLElement>("#root");
if (!host) throw new Error("Options root is missing");
const root = ensureOpenUiShadowRoot(host, [surfacesStyles, optionsStyles]);

createRoot(root).render(
  <StrictMode>
    <OptionsApp />
  </StrictMode>,
);
