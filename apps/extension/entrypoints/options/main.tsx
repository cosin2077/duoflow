import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { OptionsApp } from "../../src/app/OptionsApp";
import "../../src/styles/surfaces.css";

const root = document.getElementById("root");
if (!root) throw new Error("Options root is missing");

createRoot(root).render(
  <StrictMode>
    <OptionsApp />
  </StrictMode>,
);
