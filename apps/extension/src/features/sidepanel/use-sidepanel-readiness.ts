import { DEFAULT_STARTER_TEMPLATES, type RunMode, type StarterTemplate } from "@duoflow/contracts";
import { useEffect, useState } from "react";
import { DEFAULT_USAGE_LIMITS } from "../chat/session-usage";
import { chromePanelReadiness } from "./chrome-panel-sources";
import type { SidePanelChatProps } from "./SidePanelChat";

export function useSidePanelReadiness({
  hasChrome,
  readinessSource,
  readinessRevision,
  request,
}: {
  hasChrome: boolean;
  readinessSource?: SidePanelChatProps["readinessSource"];
  readinessRevision?: number | undefined;
  request?: SidePanelChatProps["request"];
}) {
  const configuration = readinessSource ?? (hasChrome ? chromePanelReadiness : undefined);
  const [attachCurrentPage, setAttachCurrentPage] = useState(true);
  const [inheritedExecutionMode, setInheritedExecutionMode] = useState<RunMode>();
  const [showUsageStats, setShowUsageStats] = useState(false);
  const [liveVideoEnabled, setLiveVideoEnabled] = useState(true);
  const [liveConfigured, setLiveConfigured] = useState<boolean>();
  const [liveReadinessReason, setLiveReadinessReason] = useState<
    "disabled" | "missing_api_key" | "unsupported_model"
  >();
  const [usageLimits, setUsageLimits] = useState(DEFAULT_USAGE_LIMITS);
  const [providerConfigured, setProviderConfigured] = useState<boolean>();
  const [defaultModel, setDefaultModel] = useState<string>();
  const [availableModels, setAvailableModels] = useState<readonly string[]>([]);
  const [runningSendMode, setRunningSendMode] = useState<"queue" | "steer">("queue");
  const [compactTimeoutSec, setCompactTimeoutSec] = useState<number>();
  const [historyDisplayMode, setHistoryDisplayMode] = useState<"context" | "full">("context");
  const [starterTemplates, setStarterTemplates] =
    useState<readonly StarterTemplate[]>(DEFAULT_STARTER_TEMPLATES);
  const [settingsRevision, setSettingsRevision] = useState(0);

  useEffect(() => {
    if (!hasChrome || !chrome.storage?.onChanged) return;
    const listener = (changes: Record<string, unknown>, area: string) => {
      if (area === "local" && (!changes || "settings.v1" in changes)) {
        setSettingsRevision((value) => value + 1);
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [hasChrome]);

  useEffect(() => {
    // Returning from setup or changing settings refreshes readiness.
    void settingsRevision;
    void readinessRevision;
    void request;
    if (!configuration) return;
    let active = true;
    void configuration
      .load()
      .then((settings) => {
        if (!active) return;
        setProviderConfigured(settings.status.providerConfigured);
        setDefaultModel(settings.defaultModel);
        setAvailableModels(settings.availableModels ?? []);
        setInheritedExecutionMode(settings.executionMode);
        setRunningSendMode(settings.runningSendMode ?? "queue");
        setCompactTimeoutSec(settings.compactTimeoutSec);
        setHistoryDisplayMode(settings.historyDisplayMode ?? "context");
        if (typeof settings.attachActivePageByDefault === "boolean") {
          setAttachCurrentPage(settings.attachActivePageByDefault);
        }
        setShowUsageStats(settings.showUsageStats ?? false);
        setLiveVideoEnabled(settings.liveVideoEnabled !== false);
        setLiveConfigured(settings.liveConfigured);
        setLiveReadinessReason(settings.liveReadinessReason);
        setUsageLimits({
          maxTurns: settings.maxTurns ?? DEFAULT_USAGE_LIMITS.maxTurns,
          contextWindow: settings.contextWindow ?? DEFAULT_USAGE_LIMITS.contextWindow,
        });
        if (settings.starterTemplates) setStarterTemplates(settings.starterTemplates);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [configuration, readinessRevision, request, settingsRevision]);

  return {
    attachCurrentPage,
    inheritedExecutionMode,
    showUsageStats,
    liveVideoEnabled,
    liveConfigured,
    liveReadinessReason,
    usageLimits,
    providerConfigured,
    defaultModel,
    availableModels,
    runningSendMode,
    compactTimeoutSec,
    historyDisplayMode,
    starterTemplates,
  };
}
