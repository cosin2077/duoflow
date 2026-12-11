import {
  DEFAULT_EXCLUDED_SITE_PATTERNS,
  matchesExcludedSitePattern,
  type SettingsSnapshot,
} from "@duoflow/contracts";

export const CONTENT_GATE_MESSAGE = "duoflow.content.gate";

export interface ContentGateDecision {
  excluded: boolean;
  pageNetworkHookEnabled: boolean;
}

export interface ContentGateSender {
  id?: string | undefined;
  url?: string | undefined;
  tab?: { url?: string | undefined } | undefined;
}

/**
 * Evaluates in the trusted background service worker whether a content script
 * sender is on an excluded site and whether MAIN-world network hooking is enabled.
 * Never returns the user's raw `excludedSitePatterns` list to untrusted content scripts.
 */
export async function resolveContentGateForSender(
  sender: ContentGateSender,
  runtimeId: string,
  getSnapshot: () => Promise<Pick<SettingsSnapshot, "agent">>,
): Promise<ContentGateDecision> {
  if (sender.id !== runtimeId) {
    return { excluded: true, pageNetworkHookEnabled: false };
  }
  const snapshot = await getSnapshot();
  const patterns = snapshot.agent.excludedSitePatterns;
  const senderUrl = sender.url ?? "";
  const tabUrl = sender.tab?.url ?? "";
  const excluded =
    (senderUrl.length > 0 && matchesExcludedSitePattern(senderUrl, patterns)) ||
    (tabUrl.length > 0 && matchesExcludedSitePattern(tabUrl, patterns));
  return {
    excluded,
    pageNetworkHookEnabled: !excluded && snapshot.agent.pageNetworkHookEnabled !== false,
  };
}

/**
 * Queries the trusted background service worker for the current page's content-script
 * gate decision without attempting to read `TRUSTED_CONTEXTS`-restricted `chrome.storage.local`.
 */
export async function queryContentGate(currentUrl: string): Promise<ContentGateDecision> {
  if (matchesExcludedSitePattern(currentUrl, DEFAULT_EXCLUDED_SITE_PATTERNS)) {
    return { excluded: true, pageNetworkHookEnabled: false };
  }
  try {
    const response = (await chrome.runtime.sendMessage({
      type: CONTENT_GATE_MESSAGE,
    })) as Partial<ContentGateDecision> | undefined;
    if (response && typeof response.excluded === "boolean") {
      return {
        excluded: response.excluded,
        pageNetworkHookEnabled: !response.excluded && response.pageNetworkHookEnabled !== false,
      };
    }
  } catch {
    // Fall back to default built-in excluded site patterns if the background worker is unreachable.
  }
  const excluded = matchesExcludedSitePattern(currentUrl, DEFAULT_EXCLUDED_SITE_PATTERNS);
  return { excluded, pageNetworkHookEnabled: !excluded };
}
