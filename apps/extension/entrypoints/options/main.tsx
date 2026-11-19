import { PRODUCT_NAME } from "@web-assist/brand";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { OptionsApp } from "../../src/app/OptionsApp";
import optionsStyles from "../../src/features/settings/options-page.css?inline";
import { $ui, ensureOpenUiShadowRoot } from "../../src/platform/ui/ui-root";
import sharedStyles from "../../src/styles/shared.css?inline";
import "../../src/styles/shared.css";

document.title = `${PRODUCT_NAME} 设置`;
document.body.style.backgroundColor = "var(--wa-paper)";
document.body.style.margin = "0";

const host = $ui<HTMLElement>("#root");
if (!host) throw new Error("Options root is missing");
const root = ensureOpenUiShadowRoot(host, [sharedStyles, optionsStyles]);

createRoot(root).render(
  <StrictMode>
    <OptionsApp />
  </StrictMode>,
);
