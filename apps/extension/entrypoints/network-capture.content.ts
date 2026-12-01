import { installPageNetworkObserver } from "../src/content/network-observer";

// Registered dynamically by background.ts only when the user enables
// `agent.pageNetworkHookEnabled`, excluding `agent.excludedSitePatterns`.
// Keeping registration: "runtime" ensures zero MAIN-world fetch/XHR wrapping
// during normal browsing when the hook is disabled.
export default defineContentScript({
  registration: "runtime",
  matches: ["http://*/*", "https://*/*"],
  runAt: "document_start",
  world: "MAIN",
  main() {
    installPageNetworkObserver(window);
  },
});
