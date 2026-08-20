import { mountPageShell } from "../../src/content/mount-page-shell";
import { installContentExecutor } from "../../src/content/runtime";
import "../../src/styles/highlights.css";

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  async main(ctx) {
    const installedExecutor = installContentExecutor();
    const ui = await createShadowRootUi(ctx, {
      name: "web-assist",
      position: "overlay",
      anchor: "body",
      onMount(container) {
        return mountPageShell(container);
      },
      onRemove(root) {
        root?.unmount();
      },
    });

    ctx.onInvalidated(() => {
      installedExecutor.dispose();
      ui.remove();
    });
    ui.autoMount();
  },
});
