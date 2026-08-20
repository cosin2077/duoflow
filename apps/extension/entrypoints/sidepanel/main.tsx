import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { SidePanelApp } from "../../src/app/SidePanelApp";
import "../../src/styles/surfaces.css";

const root = document.getElementById("root");
if (!root) throw new Error("Side Panel root is missing");

createRoot(root).render(
  <StrictMode>
    <SidePanelApp />
  </StrictMode>,
);
