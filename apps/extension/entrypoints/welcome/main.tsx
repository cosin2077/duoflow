import { PRODUCT_NAME } from "@web-assist/brand";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { ChromeI18nProvider } from "../../src/platform/i18n/I18nContext";
import { WelcomeApp } from "./App";
import "./welcome.css";

document.title = `${PRODUCT_NAME} 欢迎页`;

const host = document.querySelector("#root");
if (!host) throw new Error("Welcome root is missing");
createRoot(host).render(
  <StrictMode>
    <ChromeI18nProvider syncDocumentLang>
      <WelcomeApp />
    </ChromeI18nProvider>
  </StrictMode>,
);
