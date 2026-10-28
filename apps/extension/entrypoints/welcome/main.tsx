import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { WelcomeApp } from "./App";
import "./welcome.css";

const host = document.querySelector("#root");
if (!host) throw new Error("Welcome root is missing");
createRoot(host).render(
  <StrictMode>
    <WelcomeApp />
  </StrictMode>,
);
