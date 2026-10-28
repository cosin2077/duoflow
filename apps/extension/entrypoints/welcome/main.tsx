import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { WelcomeApp } from "./App";
import "./welcome.css";

createRoot(document.querySelector("#root")!).render(
  <StrictMode>
    <WelcomeApp />
  </StrictMode>,
);
