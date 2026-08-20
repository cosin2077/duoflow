import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PageAgentApp } from "../app/PageAgentApp";

export function mountPageShell(container: HTMLElement): Root {
  const rootNode = container.getRootNode();
  if (rootNode instanceof ShadowRoot && rootNode.host instanceof HTMLElement)
    rootNode.host.dataset.webAssistRoot = "";
  const root = createRoot(container);
  root.render(createElement(PageAgentApp));
  return root;
}
