import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { OptionsApp } from "../../src/app/OptionsApp";
import { $ui, ensureOpenUiShadowRoot } from "../../src/platform/ui/ui-root";
import sharedStyles from "../../src/styles/shared.css?inline";

document.body.style.backgroundColor = "#f7f8fc";
document.body.style.margin = "0";

const host = $ui<HTMLElement>("#root");
if (!host) throw new Error("Options root is missing");
const root = ensureOpenUiShadowRoot(host, [sharedStyles]);

createRoot(root).render(
  <StrictMode>
    <OptionsApp />
  </StrictMode>,
);
