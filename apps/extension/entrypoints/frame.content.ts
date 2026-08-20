import { installContentExecutor } from "../src/content/runtime";

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  allFrames: true,
  main(ctx) {
    if (window === window.top) return;
    const installedExecutor = installContentExecutor();
    ctx.onInvalidated(() => installedExecutor.dispose());
  },
});
