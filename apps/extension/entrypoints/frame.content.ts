import { DEFAULT_EXCLUDED_SITE_PATTERNS, matchesExcludedSitePattern } from "@duoflow/contracts";
import { installContentExecutor } from "../src/content/runtime";

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  allFrames: true,
  async main(ctx) {
    if (window === window.top) return;
    try {
      const stored = await chrome.storage.local.get("settings.v1");
      const agent = (stored["settings.v1"] as { agent?: Record<string, unknown> } | undefined)
        ?.agent;
      const excluded = Array.isArray(agent?.excludedSitePatterns)
        ? agent.excludedSitePatterns.filter((item): item is string => typeof item === "string")
        : DEFAULT_EXCLUDED_SITE_PATTERNS;
      if (matchesExcludedSitePattern(window.location.href, excluded)) return;
    } catch {
      if (matchesExcludedSitePattern(window.location.href, DEFAULT_EXCLUDED_SITE_PATTERNS)) return;
    }
    const installedExecutor = installContentExecutor();
    ctx.onInvalidated(() => installedExecutor.dispose());
  },
});
