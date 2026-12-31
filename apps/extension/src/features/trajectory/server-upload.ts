import type {
  AgentRun,
  CanonicalMessage,
  Conversation,
  ConversationId,
  SettingsSnapshot,
  ToolCall,
} from "@duoflow/contracts";
import type {
  DuoFlowDatabase,
  StoredArtifact,
  SubAgentRunRecord,
} from "../../platform/storage/database";
import {
  hydrateStoredMessages,
  hydrateStoredToolCalls,
  type StoredMessageRecord,
  type StoredToolCallRecord,
} from "../../platform/storage/text-blobs";
import { DUOFLOW_VERSION } from "../../version";
import { parseAnySearchKeys } from "../search/anysearch";
import type { ServerClient } from "../server/client";
import { ServerHttpError } from "../server/types";
import {
  buildTrajectoryReport,
  type TrajectoryContextDefinitions,
  type TrajectoryReport,
  type TrajectoryReportRun,
} from "./analysis";
import {
  isSensitiveKey,
  isServerTrajectoryUploadActive,
  redactSensitiveText,
  type TrajectoryRecorder,
  type TrajectoryRunFinalizedEvent,
  type TrajectorySnapshot,
} from "./recorder";

export const TRAJECTORY_SERVER_UPLOAD_TIMEOUT_MS = 45_000;
export const MAX_INLINE_DATA_URI_CHARS = 1024;
export const SAFE_TRAJECTORY_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Emergency uncompressed fallback budget when a strict proxy returns 413 Payload Too Large. */
export const EMERGENCY_FALLBACK_TRAJECTORY_UPLOAD_BYTES = 4 * 1024 * 1024;

export interface TrajectoryUploadDiagnostic {
  conversationId: string;
  runId: string;
  traceId: string;
  outcome: "uploaded" | "error";
  serializedBytes: number;
  truncatedFields: number;
  compressed: boolean;
  retriedUncompressed?: boolean;
  retriedEmergencyTrim?: boolean;
  httpStatus?: number;
  error?: string;
  timestamp: number;
}

const MAX_REMEMBERED_GZIP_UNSUPPORTED_SERVERS = 32;
const gzipUnsupportedServers = new Set<string>();
let lastTrajectoryUploadDiagnostic: TrajectoryUploadDiagnostic | undefined;

export function getLastTrajectoryUploadDiagnostic(): TrajectoryUploadDiagnostic | undefined {
  return lastTrajectoryUploadDiagnostic ? { ...lastTrajectoryUploadDiagnostic } : undefined;
}

export function resetTrajectoryUploadStateForTests(): void {
  gzipUnsupportedServers.clear();
  lastTrajectoryUploadDiagnostic = undefined;
}

function normalizeServerUploadKey(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/u, "").toLowerCase();
}

function rememberGzipUnsupportedServer(key: string): void {
  if (!key) return;
  if (gzipUnsupportedServers.size >= MAX_REMEMBERED_GZIP_UNSUPPORTED_SERVERS) {
    const oldest = gzipUnsupportedServers.values().next().value;
    if (oldest !== undefined) gzipUnsupportedServers.delete(oldest);
  }
  gzipUnsupportedServers.add(key);
}

function extractHttpStatus(error: unknown): number | undefined {
  if (error instanceof ServerHttpError) return error.status;
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof (error as { status?: unknown }).status === "number"
  ) {
    return (error as { status: number }).status;
  }
  return undefined;
}

const DATA_URI_PATTERN =
  /data:([a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+);base64,([A-Za-z0-9+/=\s]{256,})/gu;
const KNOWN_TOKEN_PREFIX_PATTERN =
  /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/gu;

export interface ServerTrajectoryConversationData {
  conversation?: Conversation;
  messages: CanonicalMessage[];
  runRecords: AgentRun[];
  toolCallRecords: ToolCall[];
  subAgentRuns: SubAgentRunRecord[];
  artifacts: StoredArtifact[];
}

export interface ServerTrajectoryDiagnostics {
  turnCount: number;
  runCount: number;
  messageCount: number;
  modelCalls: number;
  toolCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  totalCacheReadTokens: number;
  totalReasoningTokens: number;
  peakInputTokens: number;
  avgCacheHitRatio: number | null;
  warmCacheHitRatio: number | null;
  totalDurationMs: number;
  totalModelWorkMs: number;
  toolFailureCount: number;
  modelErrorCount: number;
  abortedRunCount: number;
  failedRunCount: number;
  compactionCount: number;
  autoSteeringCount: number;
  repeatedToolCallCount: number;
  incompleteMessageCount: number;
  distinctSystemPrompts: number;
  distinctToolDefinitionSets: number;
  signals: string[];
  hasIssues: boolean;
}

export interface ServerTrajectoryProviderMeta {
  profileId?: string;
  profileName?: string;
  kind?: string;
  model?: string;
  baseUrlHost?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  reasoningEffort?: string;
}

export interface ServerTrajectoryUploadPayload extends TrajectoryReport {
  contextDefinitions?: TrajectoryContextDefinitions;
  conversation?: Record<string, unknown>;
  messages?: Array<Record<string, unknown>>;
  runRecords?: Array<Record<string, unknown>>;
  toolCallRecords?: Array<Record<string, unknown>>;
  subAgentRuns?: Array<Record<string, unknown>>;
  artifacts?: Array<Record<string, unknown>>;
  diagnostics: ServerTrajectoryDiagnostics;
  meta: {
    uploadMode: "conversation-overwrite";
    schemaVersion: 2;
    runId: string;
    traceId: string;
    conversationId: string;
    title: string;
    titleSource?: string;
    origin: string;
    siteUrl?: string;
    extensionVersion: string;
    clientId?: string;
    clientName?: string;
    uploadedAt: number;
    provider?: ServerTrajectoryProviderMeta;
    settingsSummary: Record<string, unknown>;
    environment: {
      timezone?: string;
      language?: string;
      userAgent?: string;
    };
    payloadStats: {
      serializedBytes: number;
      omittedDataUris: number;
      truncatedFields: number;
    };
  };
}

export type ServerTrajectoryUploadResult =
  | { uploaded: true; response: unknown }
  | { uploaded: false; reason: "disabled" | "subagent" | "empty" | "error"; error?: unknown };

export function collectSettingsSecrets(settings: SettingsSnapshot): string[] {
  const candidates: string[] = [];
  for (const profile of settings.providers.profiles) {
    if (profile.apiKey?.trim()) candidates.push(profile.apiKey.trim());
    for (const headerValue of Object.values(profile.customHeaders ?? {})) {
      if (headerValue.trim()) candidates.push(headerValue.trim());
    }
  }
  for (const override of Object.values(settings.providers.siteOverrides ?? {})) {
    if (override.apiKey?.trim()) candidates.push(override.apiKey.trim());
    for (const headerValue of Object.values(override.customHeaders ?? {})) {
      if (headerValue.trim()) candidates.push(headerValue.trim());
    }
  }
  if (settings.services.server.token.trim()) candidates.push(settings.services.server.token.trim());
  if (settings.services.server.password.trim()) {
    candidates.push(settings.services.server.password.trim());
  }
  if (settings.services.search.apiKey.trim()) {
    candidates.push(settings.services.search.apiKey.trim());
  }
  for (const key of Object.values(settings.services.search.apiKeys ?? {})) {
    if (key?.trim()) candidates.push(key.trim());
  }
  candidates.push(
    ...parseAnySearchKeys(settings.services.search.apiKeys?.anysearch).keys,
    ...(settings.services.search.provider === "anysearch"
      ? parseAnySearchKeys(settings.services.search.apiKey).keys
      : []),
  );
  const duplexKey = settings.capabilities.visionStream?.duplexModel?.apiKey?.trim();
  if (duplexKey) candidates.push(duplexKey);
  return [...new Set(candidates)]
    .filter((value) => value.length >= 6)
    .sort((left, right) => right.length - left.length);
}

export function sanitizeString(
  value: string,
  secrets: readonly string[],
  counters?: { omittedDataUris: number },
): string {
  let result = value;
  if (result.length > MAX_INLINE_DATA_URI_CHARS && result.includes("data:")) {
    result = result.replace(DATA_URI_PATTERN, (match, mime: string, base64: string) => {
      if (match.length <= MAX_INLINE_DATA_URI_CHARS) return match;
      if (counters) counters.omittedDataUris += 1;
      const approxKb = Math.max(1, Math.round((base64.length * 3) / 4 / 1024));
      return `[omitted data URI: ${mime}, ~${approxKb} KB]`;
    });
  }
  result = redactSensitiveText(result, secrets).value;
  result = result.replace(KNOWN_TOKEN_PREFIX_PATTERN, "[REDACTED]");
  return result;
}

export function sanitizeTrajectoryForServerUpload<T>(
  value: T,
  secrets: readonly string[] = [],
  depth = 0,
  counters?: { omittedDataUris: number },
): T {
  if (depth > 32 || value === null || value === undefined) return value;
  if (typeof value === "string") return sanitizeString(value, secrets, counters) as T;
  if (Array.isArray(value)) {
    return value.map((item) =>
      sanitizeTrajectoryForServerUpload(item, secrets, depth + 1, counters),
    ) as T;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const safeKey = sanitizeString(key, secrets);
      if (isSensitiveKey(key)) {
        out[safeKey] = child === null || child === undefined || child === "" ? child : "[REDACTED]";
        continue;
      }
      out[safeKey] = sanitizeTrajectoryForServerUpload(child, secrets, depth + 1, counters);
    }
    return out as T;
  }
  return value;
}

function safeOriginHost(rawUrl: string | undefined): string | undefined {
  if (!rawUrl?.trim()) return undefined;
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return undefined;
  }
}

function resolveProviderMeta(
  settings: SettingsSnapshot,
  conversation?: Conversation,
  runRecords?: readonly AgentRun[],
): ServerTrajectoryProviderMeta | undefined {
  const latestRun = runRecords?.length ? runRecords[runRecords.length - 1] : undefined;
  const profileId = latestRun?.providerProfileId ?? settings.providers.activeProfileId;
  const profile =
    settings.providers.profiles.find((item) => item.id === profileId) ??
    settings.providers.profiles[0];
  const model = latestRun?.providerModel ?? conversation?.modelOverride ?? profile?.model;
  if (!profile && !model) return undefined;
  const baseUrlHost = safeOriginHost(profile?.baseUrl);
  return {
    ...(profile?.id ? { profileId: profile.id } : {}),
    ...(profile?.name ? { profileName: profile.name } : {}),
    ...(profile?.kind ? { kind: profile.kind } : {}),
    ...(model ? { model } : {}),
    ...(baseUrlHost ? { baseUrlHost } : {}),
    ...(profile?.contextWindow !== undefined ? { contextWindow: profile.contextWindow } : {}),
    ...(profile?.maxOutputTokens !== undefined ? { maxOutputTokens: profile.maxOutputTokens } : {}),
    ...(conversation?.reasoningEffort ? { reasoningEffort: conversation.reasoningEffort } : {}),
  };
}

function summarizeSettings(settings: SettingsSnapshot): Record<string, unknown> {
  return {
    executionMode: settings.agent.executionMode,
    defaultConversationExecutionMode: settings.agent.defaultConversationExecutionMode,
    fullAccessEnabled: settings.agent.fullAccessEnabled,
    reasoningBankEnabled: settings.agent.reasoningBankEnabled,
    autoSteering: settings.agent.autoSteering,
    crossTabAutoRun: settings.agent.crossTabAutoRun,
    runningSendMode: settings.agent.runningSendMode,
    historyDisplayMode: settings.agent.historyDisplayMode,
    uiLocale: settings.agent.uiLocale,
    trajectoryEnabled: settings.agent.trajectoryEnabled,
    trajectoryScope: settings.agent.trajectoryScope,
    llmRequestRecordingEnabled: settings.agent.llmRequestRecordingEnabled,
    domToolsEnabled: settings.capabilities.domToolsEnabled,
    showUsageStats: settings.capabilities.showUsageStats,
    agentOperationPointerEnabled: settings.capabilities.agentOperationPointerEnabled,
    agentOperationPointerPace: settings.capabilities.agentOperationPointerPace,
  };
}

function collectEnvironmentMeta(): { timezone?: string; language?: string; userAgent?: string } {
  let timezone: string | undefined;
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    timezone = undefined;
  }
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  return {
    ...(timezone ? { timezone } : {}),
    ...(nav?.language ? { language: nav.language } : {}),
    ...(nav?.userAgent ? { userAgent: nav.userAgent.slice(0, 240) } : {}),
  };
}

function numericUsageField(usage: Record<string, unknown> | null | undefined, key: string): number {
  const val = usage?.[key];
  return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

function parseToolJsonObject(content: unknown): Record<string, unknown> | null {
  if (typeof content !== "string") return null;
  const trimmed = content.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function isFailedToolMessage(msg: CanonicalMessage): boolean {
  if (msg.role !== "tool") return false;
  const toolResultStatus = String(msg.toolResult?.status ?? "").toLowerCase();
  const outerStatus = String(msg.status ?? "").toLowerCase();
  if (
    toolResultStatus === "failed" ||
    toolResultStatus === "error" ||
    toolResultStatus === "uncertain" ||
    msg.traceError !== undefined
  ) {
    return true;
  }
  if (
    outerStatus === "error" ||
    outerStatus === "failed" ||
    outerStatus === "aborted" ||
    outerStatus === "uncertain"
  ) {
    return true;
  }
  const parsedResult = parseToolJsonObject(msg.toolResult?.result);
  if (parsedResult?.ok === false) return true;
  const parsedContent = parseToolJsonObject(msg.content);
  return parsedContent?.ok === false;
}

interface ReconciledToolEntry {
  runId: string;
  internalId: string;
  externalId: string;
  name: string;
  isFailure: boolean;
  hasMessage: boolean;
}

function computeDiagnostics(input: {
  runs: readonly TrajectoryReportRun[];
  contextDefinitions?: TrajectoryContextDefinitions;
  conversationData?: ServerTrajectoryConversationData;
}): ServerTrajectoryDiagnostics {
  const { runs, contextDefinitions, conversationData } = input;
  const messages = conversationData?.messages ?? [];
  const runRecords = conversationData?.runRecords ?? [];
  const toolCallRecords = conversationData?.toolCallRecords ?? [];

  let modelCalls = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  let totalCacheReadTokens = 0;
  let totalReasoningTokens = 0;
  let peakInputTokens = 0;
  let totalDurationMs = 0;
  let totalModelWorkMs = 0;
  let modelErrorCount = 0;
  let abortedRunCount = 0;
  let failedRunCount = 0;
  let repeatedToolCallCount = 0;
  let incompleteRecording = false;
  let cacheDenominator = 0;
  let cacheScoredCalls = 0;
  let warmCacheDenominator = 0;
  let warmCacheReadTokens = 0;

  const toolEntries: ReconciledToolEntry[] = [];
  const byScopedInternal = new Map<string, ReconciledToolEntry>();
  const byScopedExternal = new Map<string, Set<ReconciledToolEntry>>();
  const byUnscopedInternal = new Map<string, Set<ReconciledToolEntry>>();
  const byUnscopedExternal = new Map<string, Set<ReconciledToolEntry>>();

  const addToSetMap = (
    map: Map<string, Set<ReconciledToolEntry>>,
    key: string,
    entry: ReconciledToolEntry,
  ): void => {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(entry);
  };

  const indexEntryIds = (
    entry: ReconciledToolEntry,
    internalId: string,
    externalId: string,
  ): void => {
    if (internalId) {
      if (entry.runId) {
        byScopedInternal.set(`${entry.runId}\0${internalId}`, entry);
      }
      addToSetMap(byUnscopedInternal, internalId, entry);
    }
    if (externalId) {
      if (entry.runId) {
        addToSetMap(byScopedExternal, `${entry.runId}\0${externalId}`, entry);
      }
      addToSetMap(byUnscopedExternal, externalId, entry);
    }
  };

  const isCompatibleEntry = (
    entry: ReconciledToolEntry,
    runId: string,
    internalId: string,
  ): boolean => {
    if (runId && entry.runId && entry.runId !== runId) return false;
    if (internalId && entry.internalId && entry.internalId !== internalId) return false;
    return true;
  };

  const pickUniqueCompatible = (
    candidates: Set<ReconciledToolEntry> | undefined,
    runId: string,
    internalId: string,
    requireEmptyInternal = false,
  ): ReconciledToolEntry | undefined => {
    if (!candidates || candidates.size === 0) return undefined;
    const matched: ReconciledToolEntry[] = [];
    for (const entry of candidates) {
      if (!isCompatibleEntry(entry, runId, internalId)) continue;
      if (requireEmptyInternal && entry.internalId) continue;
      matched.push(entry);
    }
    return matched.length === 1 ? matched[0] : undefined;
  };

  const findEntry = (opts: {
    runId: string;
    internalId: string;
    externalId: string;
  }): ReconciledToolEntry | undefined => {
    const { runId, internalId, externalId } = opts;

    if (runId) {
      if (internalId) {
        const hit = byScopedInternal.get(`${runId}\0${internalId}`);
        if (hit) return hit;
        if (externalId) {
          return pickUniqueCompatible(
            byScopedExternal.get(`${runId}\0${externalId}`),
            runId,
            internalId,
            true,
          );
        }
        return undefined;
      }
      if (externalId) {
        const extHit = pickUniqueCompatible(
          byScopedExternal.get(`${runId}\0${externalId}`),
          runId,
          "",
        );
        if (extHit) return extHit;
        const intFallback = byScopedInternal.get(`${runId}\0${externalId}`);
        if (intFallback && isCompatibleEntry(intFallback, runId, "")) return intFallback;
      }
      return undefined;
    }

    if (internalId) {
      const intHits = byUnscopedInternal.get(internalId);
      if (intHits && intHits.size > 0) {
        const uniqueInt = pickUniqueCompatible(intHits, "", internalId);
        if (uniqueInt) return uniqueInt;
        if (externalId) {
          const extHits = byUnscopedExternal.get(externalId);
          if (extHits) {
            const narrowed = [...intHits].filter(
              (entry) => extHits.has(entry) && isCompatibleEntry(entry, "", internalId),
            );
            if (narrowed.length === 1) return narrowed[0];
          }
        }
        return undefined;
      }
      if (externalId) {
        return pickUniqueCompatible(byUnscopedExternal.get(externalId), "", internalId, true);
      }
      return undefined;
    }

    if (externalId) {
      const extHits = byUnscopedExternal.get(externalId);
      const uniqueExt = pickUniqueCompatible(extHits, "", "");
      if (uniqueExt) return uniqueExt;
      if (!extHits || extHits.size === 0) {
        return pickUniqueCompatible(byUnscopedInternal.get(externalId), "", "");
      }
    }
    return undefined;
  };

  const mergeToolEvidence = (opts: {
    runId?: string;
    internalId?: string;
    externalId?: string;
    name?: string;
    isFailure: boolean;
    fromMessage?: boolean;
  }): ReconciledToolEntry => {
    const cleanRun = opts.runId?.trim() || "";
    const cleanInternal = opts.internalId?.trim() || "";
    const cleanExternal = opts.externalId?.trim() || "";
    const cleanName = opts.name?.trim() || "";
    let entry = findEntry({
      runId: cleanRun,
      internalId: cleanInternal,
      externalId: cleanExternal,
    });
    if (!entry) {
      entry = {
        runId: cleanRun,
        internalId: cleanInternal,
        externalId: cleanExternal,
        name: cleanName,
        isFailure: opts.isFailure,
        hasMessage: Boolean(opts.fromMessage),
      };
      toolEntries.push(entry);
    } else {
      if (!entry.runId && cleanRun) entry.runId = cleanRun;
      if (!entry.internalId && cleanInternal) entry.internalId = cleanInternal;
      if (!entry.externalId && cleanExternal) entry.externalId = cleanExternal;
      if (!entry.name && cleanName) entry.name = cleanName;
      if (opts.isFailure) entry.isFailure = true;
      if (opts.fromMessage) entry.hasMessage = true;
    }
    indexEntryIds(entry, entry.internalId, entry.externalId);
    indexEntryIds(entry, cleanInternal, cleanExternal);
    return entry;
  };

  for (const run of runs) {
    if (!run.recordingComplete) incompleteRecording = true;
    if (run.outcome === "cancelled" || run.outcome === "aborted") abortedRunCount += 1;
    if (run.outcome === "failed" || run.outcome === "uncertain") failedRunCount += 1;
    totalDurationMs += run.metrics.durationMs ?? run.durationMs ?? 0;
    totalModelWorkMs += run.metrics.modelWorkMs ?? 0;
    modelCalls += run.calls.length;

    for (const call of run.calls) {
      if (call.status === "error" || call.status === "interrupted") modelErrorCount += 1;
      const usage = call.response?.usage;
      const inTok = numericUsageField(usage, "inputTokens");
      const outTok = numericUsageField(usage, "outputTokens");
      const totTok = numericUsageField(usage, "totalTokens") || inTok + outTok;
      const cacheTok = numericUsageField(usage, "cacheReadTokens");
      const reasonTok = numericUsageField(usage, "reasoningTokens");
      totalInputTokens += inTok;
      totalOutputTokens += outTok;
      totalTokens += totTok;
      totalCacheReadTokens += cacheTok;
      totalReasoningTokens += reasonTok;
      if (inTok > peakInputTokens) peakInputTokens = inTok;
      if (inTok > 0 && usage && "cacheReadTokens" in usage) {
        cacheDenominator += inTok;
        cacheScoredCalls += 1;
        if (cacheScoredCalls > 1) {
          warmCacheDenominator += inTok;
          warmCacheReadTokens += cacheTok;
        }
      }
    }

    const seenToolSignatures = new Set<string>();
    for (const tool of run.tools) {
      const resultObj =
        tool.result && typeof tool.result === "object" && !Array.isArray(tool.result)
          ? (tool.result as Record<string, unknown>)
          : null;
      const isFailure =
        tool.status === "failed" ||
        tool.status === "uncertain" ||
        resultObj?.ok === false ||
        tool.errors.length > 0;
      mergeToolEvidence({
        runId: run.runId,
        internalId: tool.callId,
        name: tool.name,
        isFailure,
      });
      let sig = tool.name;
      try {
        sig = `${tool.name}:${JSON.stringify(tool.arguments ?? null)}`;
      } catch {
        // Fallback to tool name only
      }
      if (seenToolSignatures.has(sig)) {
        repeatedToolCallCount += 1;
      } else {
        seenToolSignatures.add(sig);
      }
    }
  }

  // Reconcile ToolCall records (preserving runId + internal id <-> idempotencyKey alias linkage).
  for (const record of toolCallRecords) {
    if (!record || typeof record !== "object") continue;
    const status = String(record.status || "").toLowerCase();
    const isFailure = status === "failed" || status === "error" || status === "uncertain";
    mergeToolEvidence({
      runId: record.runId,
      internalId: record.id,
      externalId: record.idempotencyKey,
      name: record.name,
      isFailure,
    });
  }

  // Reconcile tool messages (linking message.toolCallIds[0] internal id and toolResult.toolCallId external id).
  interface PendingLegacyMessage {
    runId: string;
    externalId: string;
    name: string;
    isFailure: boolean;
  }
  const pendingLegacyMessages: PendingLegacyMessage[] = [];
  for (const msg of messages) {
    if (msg.role !== "tool") continue;
    const rawMsg = msg as unknown as Record<string, unknown>;
    const runId = typeof rawMsg.runId === "string" ? rawMsg.runId.trim() : "";
    const internalId =
      Array.isArray(msg.toolCallIds) && msg.toolCallIds.length > 0
        ? msg.toolCallIds[0]?.trim() || ""
        : "";
    const externalId = msg.toolResult?.toolCallId?.trim() || "";
    const name = msg.toolResult?.name?.trim() || "";
    const isFailure = isFailedToolMessage(msg);
    const matched = findEntry({ runId, internalId, externalId });
    if (matched || internalId) {
      mergeToolEvidence({
        ...(runId ? { runId } : {}),
        ...(internalId ? { internalId } : {}),
        ...(externalId ? { externalId } : {}),
        ...(name ? { name } : {}),
        isFailure,
        fromMessage: true,
      });
    } else {
      pendingLegacyMessages.push({
        runId,
        externalId,
        name: name || "tool",
        isFailure,
      });
    }
  }

  // Reconcile unlinked legacy messages (no internal toolCallIds, provider ID unmapped to run.tools)
  // by source cardinality per (runScope, name, isFailure) without fabricating ID links.
  if (pendingLegacyMessages.length > 0) {
    const legacyBuckets = new Map<string, PendingLegacyMessage[]>();
    for (const msg of pendingLegacyMessages) {
      const key = `${msg.runId}\0${msg.name}\0${msg.isFailure ? "1" : "0"}`;
      const list = legacyBuckets.get(key) ?? [];
      list.push(msg);
      legacyBuckets.set(key, list);
    }
    for (const bucket of legacyBuckets.values()) {
      const sample = bucket[0]!;
      const candidates = toolEntries.filter(
        (entry) =>
          !entry.hasMessage &&
          !entry.externalId &&
          entry.name === sample.name &&
          entry.isFailure === sample.isFailure &&
          (!sample.runId || entry.runId === sample.runId),
      );
      const pairedCount = Math.min(candidates.length, bucket.length);
      for (let i = 0; i < pairedCount; i += 1) {
        candidates[i]!.hasMessage = true;
      }
      for (let i = pairedCount; i < bucket.length; i += 1) {
        const excess = bucket[i]!;
        const entry: ReconciledToolEntry = {
          runId: excess.runId,
          internalId: "",
          externalId: excess.externalId,
          name: excess.name,
          isFailure: excess.isFailure,
          hasMessage: true,
        };
        toolEntries.push(entry);
        indexEntryIds(entry, "", excess.externalId);
      }
    }
  }

  const toolCalls = toolEntries.length;
  const toolFailureCount = toolEntries.reduce((sum, entry) => sum + (entry.isFailure ? 1 : 0), 0);

  const turnCount =
    messages.length > 0 ? messages.filter((msg) => msg.role === "user").length : runs.length;
  const compactionCount = messages.filter((msg) => msg.contextSummary !== undefined).length;
  const incompleteMessageCount = messages.filter(
    (msg) =>
      msg.status === "aborted" ||
      msg.status === "error" ||
      msg.incompleteReason !== undefined ||
      msg.traceError !== undefined,
  ).length;
  const autoSteeringCount = runRecords.reduce(
    (sum, record) => sum + (record.autoSteeringCount ?? 0),
    0,
  );

  const avgCacheHitRatio =
    cacheDenominator > 0
      ? Math.round((totalCacheReadTokens / cacheDenominator) * 10_000) / 10_000
      : null;
  const warmCacheHitRatio =
    warmCacheDenominator > 0
      ? Math.round((warmCacheReadTokens / warmCacheDenominator) * 10_000) / 10_000
      : null;

  const signals: string[] = [];
  if (toolFailureCount > 0) signals.push("tool_failures");
  if (modelErrorCount > 0) signals.push("model_errors");
  if (abortedRunCount > 0) signals.push("aborted_run");
  if (failedRunCount > 0) signals.push("failed_run");
  if (repeatedToolCallCount > 0) signals.push("repeated_tool_calls");
  if (compactionCount > 0) signals.push("compaction_triggered");
  if (autoSteeringCount > 0) signals.push("auto_steered");
  if (incompleteMessageCount > 0) signals.push("incomplete_messages");
  if (incompleteRecording) signals.push("incomplete_recording");
  if (peakInputTokens >= 64_000) signals.push("high_input_tokens");
  const effectiveCacheHitRatio = warmCacheHitRatio ?? avgCacheHitRatio;
  if (effectiveCacheHitRatio !== null && modelCalls >= 3 && effectiveCacheHitRatio < 0.25) {
    signals.push("low_cache_hit");
  }

  return {
    turnCount,
    runCount: runs.length,
    messageCount: messages.length,
    modelCalls,
    toolCalls,
    totalInputTokens,
    totalOutputTokens,
    totalTokens,
    totalCacheReadTokens,
    totalReasoningTokens,
    peakInputTokens,
    avgCacheHitRatio,
    warmCacheHitRatio,
    totalDurationMs,
    totalModelWorkMs,
    toolFailureCount,
    modelErrorCount,
    abortedRunCount,
    failedRunCount,
    compactionCount,
    autoSteeringCount,
    repeatedToolCallCount,
    incompleteMessageCount,
    distinctSystemPrompts: Object.keys(contextDefinitions?.systemPrompts ?? {}).length,
    distinctToolDefinitionSets: Object.keys(contextDefinitions?.toolDefinitions ?? {}).length,
    signals,
    hasIssues: signals.length > 0,
  };
}

function projectConversation(conversation: Conversation): Record<string, unknown> {
  return {
    id: conversation.id,
    title: conversation.title,
    ...(conversation.titleSource ? { titleSource: conversation.titleSource } : {}),
    ...(conversation.siteOrigin ? { siteOrigin: conversation.siteOrigin } : {}),
    ...(conversation.currentRunId ? { currentRunId: conversation.currentRunId } : {}),
    ...(conversation.sharedTaskId ? { sharedTaskId: conversation.sharedTaskId } : {}),
    ...(conversation.executionMode ? { executionMode: conversation.executionMode } : {}),
    ...(conversation.modelOverride ? { modelOverride: conversation.modelOverride } : {}),
    ...(conversation.reasoningEffort ? { reasoningEffort: conversation.reasoningEffort } : {}),
    ...(conversation.autoSteerPrompt ? { autoSteerPrompt: conversation.autoSteerPrompt } : {}),
    ...(conversation.agentStatus ? { agentStatus: conversation.agentStatus } : {}),
    ...(conversation.stats ? { stats: conversation.stats } : {}),
    ...(conversation.ephemeralTask !== undefined
      ? { ephemeralTask: conversation.ephemeralTask }
      : {}),
    revision: conversation.revision,
    messageCount: conversation.messageIds.length,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    ...(conversation.lastUserMessageAt !== undefined
      ? { lastUserMessageAt: conversation.lastUserMessageAt }
      : {}),
  };
}

function projectToolResultForUpload(
  message: CanonicalMessage,
): Record<string, unknown> | undefined {
  if (!message.toolResult) return undefined;
  const raw = message.toolResult as unknown as Record<string, unknown>;
  // Tool messages commonly mirror `toolResult.result` verbatim in `message.content`.
  // Omit the duplicate `result` payload while preserving metadata (toolCallId, name, status, durationMs, outputTrust).
  if (
    message.role === "tool" &&
    typeof message.content === "string" &&
    message.content.length > 0 &&
    typeof raw.result === "string" &&
    raw.result === message.content
  ) {
    const { result: _duplicatedResult, ...metaOnly } = raw;
    return metaOnly;
  }
  return raw;
}

function projectMessage(message: CanonicalMessage): Record<string, unknown> {
  const projectedToolResult = projectToolResultForUpload(message);
  return {
    id: message.id,
    role: message.role,
    status: message.status,
    content: message.content,
    ...(message.reasoning ? { reasoning: message.reasoning } : {}),
    ...(message.kind ? { kind: message.kind } : {}),
    ...(message.noticeLevel ? { noticeLevel: message.noticeLevel } : {}),
    ...(message.taskCycleId ? { taskCycleId: message.taskCycleId } : {}),
    ...(message.runOutcome ? { runOutcome: message.runOutcome } : {}),
    ...(message.incompleteReason ? { incompleteReason: message.incompleteReason } : {}),
    ...(message.traceError ? { traceError: message.traceError } : {}),
    ...(message.traceDurationMs !== undefined ? { traceDurationMs: message.traceDurationMs } : {}),
    ...(message.runDurationMs !== undefined ? { runDurationMs: message.runDurationMs } : {}),
    ...(message.usage ? { usage: message.usage } : {}),
    ...(message.contextSummary ? { contextSummary: message.contextSummary } : {}),
    ...(message.toolCallIds?.length ? { toolCallIds: message.toolCallIds } : {}),
    ...(message.toolCalls?.length ? { toolCalls: message.toolCalls } : {}),
    ...(projectedToolResult ? { toolResult: projectedToolResult } : {}),
    ...(message.unexecutedToolCalls?.length
      ? { unexecutedToolCalls: message.unexecutedToolCalls }
      : {}),
    ...(message.userInput ? { userInput: message.userInput } : {}),
    ...(message.artifactIds.length ? { artifactIds: message.artifactIds } : {}),
    ...(message.modelArtifactIds.length ? { modelArtifactIds: message.modelArtifactIds } : {}),
    ...(Object.keys(message.artifactDescriptions).length
      ? { artifactDescriptions: message.artifactDescriptions }
      : {}),
    ...(message.references?.length ? { references: message.references } : {}),
    createdAt: message.createdAt,
    updatedAt: message.updatedAt,
  };
}

function projectRunRecord(run: AgentRun): Record<string, unknown> {
  return {
    id: run.id,
    sessionId: run.sessionId,
    mode: run.mode,
    ...(run.fullAccessEnabled !== undefined ? { fullAccessEnabled: run.fullAccessEnabled } : {}),
    ...(run.source ? { source: run.source } : {}),
    ...(run.researchMode !== undefined ? { researchMode: run.researchMode } : {}),
    status: run.status,
    ...(run.contextScope ? { contextScope: run.contextScope } : {}),
    ...(run.target ? { target: run.target } : {}),
    ...(run.providerProfileId ? { providerProfileId: run.providerProfileId } : {}),
    ...(run.providerModel ? { providerModel: run.providerModel } : {}),
    ...(run.taskError ? { taskError: run.taskError } : {}),
    ...(run.autoSteeringCount ? { autoSteeringCount: run.autoSteeringCount } : {}),
    ...(run.compactionRequestedMode
      ? { compactionRequestedMode: run.compactionRequestedMode }
      : {}),
    ...(run.compactionRequestedReason
      ? { compactionRequestedReason: run.compactionRequestedReason }
      : {}),
    usage: run.usage,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}

function projectToolCallRecord(toolCall: ToolCall): Record<string, unknown> {
  return {
    id: toolCall.id,
    runId: toolCall.runId,
    name: toolCall.name,
    status: toolCall.status,
    capability: toolCall.capability,
    ...(toolCall.idempotencyKey ? { idempotencyKey: toolCall.idempotencyKey } : {}),
    ...(toolCall.approvalGrantId ? { approvalGrantId: toolCall.approvalGrantId } : {}),
    arguments: toolCall.arguments,
    ...(toolCall.observation !== undefined ? { observation: toolCall.observation } : {}),
    ...(toolCall.artifactIds.length ? { artifactIds: toolCall.artifactIds } : {}),
    createdAt: toolCall.createdAt,
    updatedAt: toolCall.updatedAt,
  };
}

function projectSubAgentRun(record: SubAgentRunRecord): Record<string, unknown> {
  return {
    id: record.id,
    runId: record.runId,
    parentRunId: record.parentRunId,
    toolCallId: record.toolCallId,
    ...(record.taskCycleId ? { taskCycleId: record.taskCycleId } : {}),
    task: record.task,
    status: record.status,
    stopReason: record.stopReason,
    summary: record.summary,
    ...(record.usage ? { usage: record.usage } : {}),
    messageCount: record.messages.length,
    startedAt: record.startedAt,
    updatedAt: record.updatedAt,
  };
}

function projectArtifact(artifact: StoredArtifact): Record<string, unknown> {
  return {
    id: artifact.id,
    kind: artifact.kind,
    mimeType: artifact.mimeType,
    ...(artifact.name ? { name: artifact.name } : {}),
    size: artifact.size,
    ...(artifact.pdf ? { pdf: artifact.pdf } : {}),
    createdAt: artifact.createdAt,
  };
}

function truncateLongText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const head = Math.floor(maxChars * 0.7);
  const tail = Math.max(0, maxChars - head);
  return `${value.slice(0, head)}\n...[truncated ${value.length - maxChars} chars]...\n${value.slice(value.length - tail)}`;
}

function trimOversizedStringsInPlace(value: unknown, maxChars: number, depth = 0): number {
  if (depth > 24 || value === null || value === undefined || typeof value !== "object") return 0;
  let trimmed = 0;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (typeof item === "string" && item.length > maxChars) {
        value[i] = truncateLongText(item, maxChars);
        trimmed += 1;
      } else {
        trimmed += trimOversizedStringsInPlace(item, maxChars, depth + 1);
      }
    }
    return trimmed;
  }
  const rec = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(rec)) {
    if (key === "$ref" || key === "hash") continue;
    if (typeof child === "string" && child.length > maxChars) {
      rec[key] = truncateLongText(child, maxChars);
      trimmed += 1;
    } else {
      trimmed += trimOversizedStringsInPlace(child, maxChars, depth + 1);
    }
  }
  return trimmed;
}

export function enforcePayloadSizeBudget(
  payload: ServerTrajectoryUploadPayload,
  maxBytes = SAFE_TRAJECTORY_UPLOAD_BYTES,
): { serializedBytes: number; truncatedFields: number } {
  const encoder = new TextEncoder();
  let serializedBytes = encoder.encode(JSON.stringify(payload)).byteLength;
  let truncatedFields = 0;
  if (serializedBytes <= maxBytes) {
    return { serializedBytes, truncatedFields };
  }

  const remeasure = () => {
    serializedBytes = encoder.encode(JSON.stringify(payload)).byteLength;
    return serializedBytes <= maxBytes;
  };

  // Stage 1: trim duplicated tool observations in `runs[].tools` (oldest runs first) & `toolCallRecords`.
  for (const cap of [16_000, 4_000, 1_000, 400]) {
    const protectedRunIndex = Math.max(0, payload.runs.length - 1);
    for (let r = 0; r < payload.runs.length; r += 1) {
      if (cap >= 4_000 && r === protectedRunIndex) continue;
      const run = payload.runs[r]!;
      for (const tool of run.tools) {
        if (tool.result && typeof tool.result === "object" && !Array.isArray(tool.result)) {
          const rec = tool.result as Record<string, unknown>;
          if (typeof rec.observation === "string" && rec.observation.length > cap) {
            rec.observation = truncateLongText(rec.observation, cap);
            truncatedFields += 1;
          }
        }
      }
    }
    if (payload.toolCallRecords) {
      for (const rec of payload.toolCallRecords) {
        if (typeof rec.observation === "string" && rec.observation.length > cap) {
          rec.observation = truncateLongText(rec.observation, cap);
          truncatedFields += 1;
        }
      }
    }
    if (remeasure()) return { serializedBytes, truncatedFields };
  }

  // Stage 2: trim oldest non-summary `role: "tool"` messages (compaction summaries stay untouched).
  for (const cap of [16_000, 4_000, 1_000, 400]) {
    if (payload.messages) {
      for (const msg of payload.messages) {
        if (msg.role !== "tool" || msg.contextSummary !== undefined) continue;
        if (typeof msg.content === "string" && msg.content.length > cap) {
          msg.content = truncateLongText(msg.content, cap);
          truncatedFields += 1;
        }
        if (
          msg.toolResult &&
          typeof msg.toolResult === "object" &&
          !Array.isArray(msg.toolResult)
        ) {
          const tr = msg.toolResult as Record<string, unknown>;
          if (typeof tr.result === "string" && tr.result.length > cap) {
            tr.result = truncateLongText(tr.result, cap);
            truncatedFields += 1;
          } else if (tr.result && typeof tr.result === "object") {
            truncatedFields += trimOversizedStringsInPlace(tr.result, cap);
          }
          if (typeof tr.output === "string" && tr.output.length > cap) {
            tr.output = truncateLongText(tr.output, cap);
            truncatedFields += 1;
          }
        }
      }
    }
    if (remeasure()) return { serializedBytes, truncatedFields };
  }

  // Stage 3: trim older non-summary user/assistant messages (including reasoning & tool call args)
  // while protecting compaction summaries & the trailing 10 messages.
  for (const cap of [16_000, 4_000, 1_000, 400]) {
    if (payload.messages) {
      const protectedTailStart = Math.max(0, payload.messages.length - 10);
      for (let i = 0; i < protectedTailStart; i += 1) {
        const msg = payload.messages[i]!;
        if (msg.contextSummary !== undefined) continue;
        if (typeof msg.content === "string" && msg.content.length > cap * 2) {
          msg.content = truncateLongText(msg.content, cap * 2);
          truncatedFields += 1;
        }
        if (typeof msg.reasoning === "string" && msg.reasoning.length > cap) {
          msg.reasoning = truncateLongText(msg.reasoning, cap);
          truncatedFields += 1;
        }
        if (Array.isArray(msg.toolCalls)) {
          truncatedFields += trimOversizedStringsInPlace(msg.toolCalls, cap);
        }
      }
    }
    if (remeasure()) return { serializedBytes, truncatedFields };
  }

  // Stage 4 (last resort): trim `latestRequestPayload.body` and any remaining oversized strings.
  for (const cap of [16_000, 4_000, 1_000, 400]) {
    if (payload.latestRequestPayload?.body) {
      truncatedFields += trimOversizedStringsInPlace(payload.latestRequestPayload.body, cap * 2);
    }
    if (payload.messages) {
      for (const msg of payload.messages) {
        if (typeof msg.content === "string" && msg.content.length > cap * 2) {
          msg.content = truncateLongText(msg.content, cap * 2);
          truncatedFields += 1;
        }
        if (typeof msg.reasoning === "string" && msg.reasoning.length > cap) {
          msg.reasoning = truncateLongText(msg.reasoning, cap);
          truncatedFields += 1;
        }
        if (
          msg.toolResult &&
          typeof msg.toolResult === "object" &&
          !Array.isArray(msg.toolResult)
        ) {
          const tr = msg.toolResult as Record<string, unknown>;
          if (typeof tr.result === "string" && tr.result.length > cap) {
            tr.result = truncateLongText(tr.result, cap);
            truncatedFields += 1;
          } else if (tr.result && typeof tr.result === "object") {
            truncatedFields += trimOversizedStringsInPlace(tr.result, cap);
          }
        }
      }
    }
    if (payload.toolCallRecords) {
      for (const rec of payload.toolCallRecords) {
        if (rec.arguments && typeof rec.arguments === "object") {
          truncatedFields += trimOversizedStringsInPlace(rec.arguments, cap);
        }
      }
    }
    if (remeasure()) return { serializedBytes, truncatedFields };
  }

  return { serializedBytes, truncatedFields };
}

async function loadConversationDataFromDatabase(
  database: DuoFlowDatabase,
  conversationId: string,
): Promise<ServerTrajectoryConversationData | undefined> {
  try {
    const convId = conversationId as ConversationId;
    const [conversation, rawMessages, rawRuns] = await Promise.all([
      database.conversations.get(convId).catch(() => undefined),
      database.messages
        .where("conversationId")
        .equals(convId)
        .toArray()
        .catch(() => []),
      database.runs
        .where("conversationId")
        .equals(convId)
        .toArray()
        .catch(() => []),
    ]);
    const hydratedMessages = await hydrateStoredMessages(
      database,
      rawMessages as StoredMessageRecord[],
    );
    const messages = [...hydratedMessages].sort(
      (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id),
    );
    const runRecords = [...rawRuns].sort(
      (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id),
    );
    const runIds = runRecords.map((run) => run.id);
    const rawToolCalls =
      runIds.length > 0
        ? await database.toolCalls
            .where("runId")
            .anyOf(runIds)
            .toArray()
            .catch(() => [])
        : [];
    const hydratedToolCalls = await hydrateStoredToolCalls(
      database,
      rawToolCalls as StoredToolCallRecord[],
    );
    const toolCallRecords = [...hydratedToolCalls].sort(
      (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id),
    );

    const subAgentRuns = await database.subAgentRuns
      .filter((item) => item.ownerConversationId === convId)
      .toArray()
      .catch(() => []);

    const artifactIdSet = new Set<string>();
    for (const msg of messages) {
      for (const id of msg.artifactIds) artifactIdSet.add(id);
      for (const id of msg.modelArtifactIds) artifactIdSet.add(id);
    }
    for (const tc of toolCallRecords) {
      for (const id of tc.artifactIds) artifactIdSet.add(id);
    }
    const artifactIds = [...artifactIdSet];
    const rawArtifacts =
      artifactIds.length > 0
        ? await database.artifacts.bulkGet(artifactIds as StoredArtifact["id"][]).catch(() => [])
        : [];
    const artifacts = rawArtifacts.filter((item): item is StoredArtifact => item !== undefined);

    return {
      ...(conversation ? { conversation } : {}),
      messages,
      runRecords,
      toolCallRecords,
      subAgentRuns,
      artifacts,
    };
  } catch {
    return undefined;
  }
}

export function buildServerTrajectoryPayload(input: {
  snapshot: TrajectorySnapshot;
  event: TrajectoryRunFinalizedEvent;
  settings: SettingsSnapshot;
  conversationData?: ServerTrajectoryConversationData;
  clientId?: string;
  extensionVersion?: string;
}): ServerTrajectoryUploadPayload | null {
  const report = buildTrajectoryReport(input.snapshot);
  // Full-conversation overwrite mode: keep ALL recorded runs of this conversation in chronological order.
  const runs = report.runs;
  if (runs.length === 0) return null;

  const latestRun = runs.find((run) => run.runId === input.event.runId) ?? runs[runs.length - 1];
  const taskOutcome = latestRun?.taskOutcome ?? report.taskOutcome;
  const secrets = collectSettingsSecrets(input.settings);
  const sanitizeCounters = { omittedDataUris: 0 };

  const sanitizedReport = sanitizeTrajectoryForServerUpload<TrajectoryReport>(
    {
      format: report.format,
      version: report.version,
      taskOutcome,
      runs,
      ...(report.contextDefinitions ? { contextDefinitions: report.contextDefinitions } : {}),
      ...(report.latestRequestPayload ? { latestRequestPayload: report.latestRequestPayload } : {}),
    },
    secrets,
    0,
    sanitizeCounters,
  );

  const convData = input.conversationData;
  const conversationSummary = convData?.conversation
    ? sanitizeTrajectoryForServerUpload(
        projectConversation(convData.conversation),
        secrets,
        0,
        sanitizeCounters,
      )
    : undefined;
  const messages = convData?.messages.length
    ? sanitizeTrajectoryForServerUpload(
        convData.messages.map(projectMessage),
        secrets,
        0,
        sanitizeCounters,
      )
    : undefined;
  const runRecords = convData?.runRecords.length
    ? sanitizeTrajectoryForServerUpload(
        convData.runRecords.map(projectRunRecord),
        secrets,
        0,
        sanitizeCounters,
      )
    : undefined;
  const toolCallRecords = convData?.toolCallRecords.length
    ? sanitizeTrajectoryForServerUpload(
        convData.toolCallRecords.map(projectToolCallRecord),
        secrets,
        0,
        sanitizeCounters,
      )
    : undefined;
  const subAgentRuns = convData?.subAgentRuns.length
    ? sanitizeTrajectoryForServerUpload(
        convData.subAgentRuns.map(projectSubAgentRun),
        secrets,
        0,
        sanitizeCounters,
      )
    : undefined;
  const artifacts = convData?.artifacts.length
    ? sanitizeTrajectoryForServerUpload(
        convData.artifacts.map(projectArtifact),
        secrets,
        0,
        sanitizeCounters,
      )
    : undefined;

  const diagnostics = computeDiagnostics({
    runs: sanitizedReport.runs,
    ...(sanitizedReport.contextDefinitions
      ? { contextDefinitions: sanitizedReport.contextDefinitions }
      : {}),
    ...(convData ? { conversationData: convData } : {}),
  });

  const clientId = input.clientId?.trim().slice(0, 200) || "";
  const clientName = input.settings.permissions.remoteControl.clientName.trim();
  const preferredTitle =
    convData?.conversation?.title?.trim() || input.snapshot.manifest.title || "";
  const title = sanitizeString(preferredTitle, secrets, sanitizeCounters).slice(0, 300);
  const latestTargetUrl = [...(convData?.runRecords ?? [])].reverse().find((run) => run.target?.url)
    ?.target?.url;
  const providerMeta = resolveProviderMeta(
    input.settings,
    convData?.conversation,
    convData?.runRecords,
  );

  const payload: ServerTrajectoryUploadPayload = {
    ...sanitizedReport,
    ...(conversationSummary ? { conversation: conversationSummary } : {}),
    ...(messages ? { messages } : {}),
    ...(runRecords ? { runRecords } : {}),
    ...(toolCallRecords ? { toolCallRecords } : {}),
    ...(subAgentRuns ? { subAgentRuns } : {}),
    ...(artifacts ? { artifacts } : {}),
    diagnostics,
    meta: {
      uploadMode: "conversation-overwrite",
      schemaVersion: 2,
      runId: input.event.runId,
      traceId: input.event.traceId,
      conversationId: input.snapshot.manifest.conversationId || input.event.conversationId,
      title,
      ...(convData?.conversation?.titleSource
        ? { titleSource: convData.conversation.titleSource }
        : {}),
      origin: input.event.origin,
      ...(latestTargetUrl
        ? { siteUrl: sanitizeString(latestTargetUrl, secrets, sanitizeCounters).slice(0, 1000) }
        : {}),
      extensionVersion: input.extensionVersion ?? DUOFLOW_VERSION,
      ...(clientId ? { clientId } : {}),
      ...(clientName ? { clientName } : {}),
      uploadedAt: Date.now(),
      ...(providerMeta ? { provider: providerMeta } : {}),
      settingsSummary: summarizeSettings(input.settings),
      environment: collectEnvironmentMeta(),
      payloadStats: {
        serializedBytes: 0,
        omittedDataUris: sanitizeCounters.omittedDataUris,
        truncatedFields: 0,
      },
    },
  };

  const budget = enforcePayloadSizeBudget(payload);
  payload.meta.payloadStats.serializedBytes = budget.serializedBytes;
  payload.meta.payloadStats.truncatedFields = budget.truncatedFields;
  return payload;
}

export async function uploadFinalizedTrajectoryToServer(input: {
  event: TrajectoryRunFinalizedEvent;
  recorder: Pick<TrajectoryRecorder, "snapshot">;
  database?: DuoFlowDatabase;
  getSettings: () => Promise<SettingsSnapshot>;
  getClientId?: () => Promise<string | undefined>;
  serverClient: Pick<ServerClient, "json">;
  extensionVersion?: string;
  logger?: Pick<Console, "warn">;
  onDiagnostic?: (diagnostic: TrajectoryUploadDiagnostic) => void;
}): Promise<ServerTrajectoryUploadResult> {
  let payload: ServerTrajectoryUploadPayload | null = null;
  let compressed = false;
  let retriedUncompressed = false;
  let retriedEmergencyTrim = false;
  const emitDiagnostic = (diagnostic: TrajectoryUploadDiagnostic): void => {
    lastTrajectoryUploadDiagnostic = diagnostic;
    try {
      input.onDiagnostic?.(diagnostic);
    } catch {
      // Diagnostic reporting must never disrupt upload flow.
    }
  };
  try {
    // Sub-agent runs share the parent traceId/traceRecordId with an ephemeral conversationId.
    // Skip uploading intermediate child runs so they do not create duplicate server records;
    // the parent run will upload the complete conversation (including all child runs) on completion.
    if (input.event.parentRunId?.trim()) {
      return { uploaded: false, reason: "subagent" };
    }
    const currentSettings = await input.getSettings();
    if (!isServerTrajectoryUploadActive(currentSettings)) {
      return { uploaded: false, reason: "disabled" };
    }
    const [snapshot, conversationData, clientId] = await Promise.all([
      input.recorder.snapshot(input.event.traceRecordId, { expandRequestBodies: "latest-only" }),
      input.database
        ? loadConversationDataFromDatabase(input.database, input.event.conversationId)
        : Promise.resolve(undefined),
      input.getClientId ? input.getClientId().catch(() => undefined) : Promise.resolve(undefined),
    ]);
    payload = buildServerTrajectoryPayload({
      snapshot,
      event: input.event,
      settings: currentSettings,
      ...(conversationData ? { conversationData } : {}),
      ...(clientId ? { clientId } : {}),
      ...(input.extensionVersion === undefined ? {} : { extensionVersion: input.extensionVersion }),
    });
    if (!payload) {
      return { uploaded: false, reason: "empty" };
    }

    const serverKey = normalizeServerUploadKey(currentSettings.services.server.url);
    const sendUpload = (useGzip: boolean): Promise<unknown> =>
      input.serverClient.json(
        currentSettings.services.server,
        "/trajectories",
        payload,
        undefined,
        useGzip
          ? { timeoutMs: TRAJECTORY_SERVER_UPLOAD_TIMEOUT_MS, compress: "gzip" }
          : { timeoutMs: TRAJECTORY_SERVER_UPLOAD_TIMEOUT_MS },
      );

    let useGzip = !gzipUnsupportedServers.has(serverKey);
    compressed = useGzip;
    let response: unknown;
    try {
      response = await sendUpload(useGzip);
    } catch (firstError) {
      const firstStatus = extractHttpStatus(firstError);
      if (useGzip && (firstStatus === 400 || firstStatus === 415)) {
        // Rolling-upgrade fallback: older servers without gzip ingest return 400/415.
        rememberGzipUnsupportedServer(serverKey);
        useGzip = false;
        compressed = false;
        retriedUncompressed = true;
        try {
          response = await sendUpload(false);
        } catch (uncompressedError) {
          const uncompressedStatus = extractHttpStatus(uncompressedError);
          if (
            uncompressedStatus === 413 &&
            payload.meta.payloadStats.serializedBytes > EMERGENCY_FALLBACK_TRAJECTORY_UPLOAD_BYTES
          ) {
            const trimmed = enforcePayloadSizeBudget(
              payload,
              EMERGENCY_FALLBACK_TRAJECTORY_UPLOAD_BYTES,
            );
            payload.meta.payloadStats.serializedBytes = trimmed.serializedBytes;
            payload.meta.payloadStats.truncatedFields += trimmed.truncatedFields;
            retriedEmergencyTrim = true;
            response = await sendUpload(false);
          } else {
            throw uncompressedError;
          }
        }
      } else if (
        firstStatus === 413 &&
        payload.meta.payloadStats.serializedBytes > EMERGENCY_FALLBACK_TRAJECTORY_UPLOAD_BYTES
      ) {
        const trimmed = enforcePayloadSizeBudget(
          payload,
          EMERGENCY_FALLBACK_TRAJECTORY_UPLOAD_BYTES,
        );
        payload.meta.payloadStats.serializedBytes = trimmed.serializedBytes;
        payload.meta.payloadStats.truncatedFields += trimmed.truncatedFields;
        retriedEmergencyTrim = true;
        response = await sendUpload(useGzip);
      } else {
        throw firstError;
      }
    }

    emitDiagnostic({
      conversationId: payload.meta.conversationId,
      runId: input.event.runId,
      traceId: input.event.traceId,
      outcome: "uploaded",
      serializedBytes: payload.meta.payloadStats.serializedBytes,
      truncatedFields: payload.meta.payloadStats.truncatedFields,
      compressed,
      ...(retriedUncompressed ? { retriedUncompressed: true } : {}),
      ...(retriedEmergencyTrim ? { retriedEmergencyTrim: true } : {}),
      timestamp: Date.now(),
    });
    return { uploaded: true, response };
  } catch (error) {
    const httpStatus = extractHttpStatus(error);
    const errorText = error instanceof Error ? error.message : String(error);
    const serializedBytes = payload?.meta.payloadStats.serializedBytes ?? 0;
    const truncatedFields = payload?.meta.payloadStats.truncatedFields ?? 0;
    emitDiagnostic({
      conversationId: payload?.meta.conversationId ?? input.event.conversationId,
      runId: input.event.runId,
      traceId: input.event.traceId,
      outcome: "error",
      serializedBytes,
      truncatedFields,
      compressed,
      ...(retriedUncompressed ? { retriedUncompressed: true } : {}),
      ...(retriedEmergencyTrim ? { retriedEmergencyTrim: true } : {}),
      ...(httpStatus === undefined ? {} : { httpStatus }),
      error: errorText,
      timestamp: Date.now(),
    });
    (input.logger ?? console).warn("[duoflow] Trajectory server upload failed", {
      runId: input.event.runId,
      traceId: input.event.traceId,
      conversationId: input.event.conversationId,
      serializedBytes,
      compressed,
      ...(httpStatus === undefined ? {} : { httpStatus }),
      error: errorText,
    });
    return { uploaded: false, reason: "error", error };
  }
}
