import { installPageConsoleCapture } from "../src/content/page-console-capture";

// Registered dynamically by background.ts with `excludeMatches` from
// `agent.excludedSitePatterns`, starting with { enabled: false } so it wraps
// no console method and never executes on excluded sites.
export default defineContentScript({
  registration: "runtime",
  matches: ["http://*/*", "https://*/*"],
  runAt: "document_start",
  world: "MAIN",
  main() {
    installPageConsoleCapture(window, { enabled: false });
  },
});
