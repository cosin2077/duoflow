import { installPageConsoleCapture } from "../src/content/page-console-capture";
export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  world: "MAIN",
  main() {
    installPageConsoleCapture(window, { enabled: false });
  },
});
