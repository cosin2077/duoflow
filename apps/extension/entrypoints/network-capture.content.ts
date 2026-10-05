import { installPageNetworkObserver } from "../src/content/network-observer";

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  world: "MAIN",
  main() {
    installPageNetworkObserver(window);
  },
});
