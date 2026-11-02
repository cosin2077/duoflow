import { installPageNetworkObserver } from "../src/content/network-observer";

// Injected unconditionally on purpose. NetworkObserver.read()/clear() await a
// flush/clear acknowledgement posted by this MAIN-world hook and fail after
// NETWORK_BARRIER_TIMEOUT_MS (1s) without it, so deferring registration until a
// setting is enabled would turn "network log" into a guaranteed timeout. This
// hook only wraps fetch/XHR/streams to stamp the request timeline, which has to
// start at document_start to observe the first requests.
export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  world: "MAIN",
  main() {
    installPageNetworkObserver(window);
  },
});
