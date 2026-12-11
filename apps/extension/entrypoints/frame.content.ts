import { queryContentGate } from "../src/content/content-gate";
import { installContentExecutor } from "../src/content/runtime";

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  allFrames: true,
  async main(ctx) {
    if (window === window.top) return;
    const gate = await queryContentGate(window.location.href);
    if (gate.excluded) return;
    const installedExecutor = installContentExecutor();
    ctx.onInvalidated(() => installedExecutor.dispose());
  },
});
