import { installPageConsoleCapture } from "../src/content/page-console-capture";
// Injected unconditionally on purpose. It starts with { enabled: false }, so it
// wraps no console method and captures nothing; what it does install is the
// clear/flush bridge that ConsoleCapture awaits (5s timeout) before reading the
// on-demand CDP capture. Dynamic registration would break that barrier.
export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  world: "MAIN",
  main() {
    installPageConsoleCapture(window, { enabled: false });
  },
});
