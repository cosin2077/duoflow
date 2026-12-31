/**
 * Pure trajectory diagnostics, causal timeline builder, waterfall geometry,
 * prompt diffing, comparison model, and redacted offline eval fixture export.
 */

import { getLocale } from "./i18n.js";

export const TRIAGE_TAG_PRESETS = [
  "prompt_issue",
  "tool_bug",
  "site_compat",
  "model_hallucination",
  "context_bloat",
  "cache_miss",
  "latency",
  "ux_issue",
];

export function hasJsonOkFalse(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value.ok === false;
  }
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{")) return false;
  const parsed = parseToolMessageJson(trimmed);
  if (parsed) return parsed.ok === false;
  // Handle upload payload budget truncation (`...[truncated N chars]...`) that breaks JSON closing brace
  return /^\{\s*"ok"\s*:\s*false(?:\s*[,}])/u.test(trimmed);
}

export function isToolCallError(tc) {
  const status = String(tc?.status || "").toLowerCase();
  return (
    tc?.ok === false ||
    status === "failed" ||
    status === "error" ||
    status === "uncertain" ||
    hasJsonOkFalse(tc?.result) ||
    hasJsonOkFalse(tc?.observation) ||
    Boolean(tc?.error) ||
    (Array.isArray(tc?.errors) && tc.errors.length > 0)
  );
}

export function getToolCallErrorValue(tc) {
  if (tc?.error) return tc.error;
  if (Array.isArray(tc?.errors) && tc.errors.length > 0) {
    return tc.errors.length === 1 ? tc.errors[0] : tc.errors;
  }
  if (tc?.result && typeof tc.result === "object" && tc.result.ok === false && tc.result.error) {
    return tc.result.error;
  }
  const parsedResult = parseToolMessageJson(tc?.result);
  if (parsedResult?.ok === false && parsedResult.error) {
    return parsedResult.error;
  }
  const parsedObs = parseToolMessageJson(tc?.observation);
  if (parsedObs?.ok === false && parsedObs.error) {
    return parsedObs.error;
  }
  return null;
}

export function isModelCallError(c) {
  const status = String(c?.status || "").toLowerCase();
  return (
    status === "error" ||
    status === "failed" ||
    status === "interrupted" ||
    (Array.isArray(c?.errors) && c.errors.length > 0)
  );
}

/**
 * Legacy pre-v0.99.68 recordings could emit orphaned empty placeholder calls
 * when model.http_request hit redaction_scan_limit without preserving requestId/model.
 */
export function isGhostModelCall(c) {
  if (!c || typeof c !== "object") return true;
  return (
    !c.model &&
    c.status === "pending" &&
    !c.response &&
    !c.request &&
    !c.contextStats &&
    !c.systemPromptHash &&
    !c.toolDefinitionsHash &&
    (!Array.isArray(c.errors) || c.errors.length === 0)
  );
}

const toolLookupCache = new WeakMap();
const waterfallCache = new WeakMap();
const contextTrendCache = new WeakMap();

export function parseToolMessageJson(content) {
  if (typeof content !== "string") return null;
  const trimmed = content.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isToolMessageError(m, parsedToolJson = undefined, toolLookupInfo = null) {
  if (!m || typeof m !== "object" || m.role !== "tool") return false;
  if (m.toolResult?.isError || m.traceError) return true;
  const toolResultStatus = String(m.toolResult?.status || "").toLowerCase();
  if (
    toolResultStatus === "failed" ||
    toolResultStatus === "error" ||
    toolResultStatus === "uncertain"
  ) {
    return true;
  }
  const outerStatus = String(m.status || "").toLowerCase();
  if (
    outerStatus === "failed" ||
    outerStatus === "error" ||
    outerStatus === "aborted" ||
    outerStatus === "uncertain"
  ) {
    return true;
  }
  if (toolLookupInfo && isToolCallError(toolLookupInfo)) return true;
  if (hasJsonOkFalse(m.toolResult?.result)) return true;
  if (parsedToolJson && typeof parsedToolJson === "object" && parsedToolJson.ok === false) {
    return true;
  }
  return hasJsonOkFalse(m.content);
}

function validDurationMs(raw) {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
}

/**
 * Unified canonical tool-call reconciliation across run.tools, toolCallRecords, and tool messages.
 * Preserves run isolation, links internal toolCallIds <-> external idempotencyKey/toolResult.toolCallId,
 * merges evidence across all sources before deciding failure, and never fabricates durationMs.
 */
export function reconcileToolCalls(doc) {
  const runs = Array.isArray(doc?.runs) ? doc.runs.filter((r) => r && typeof r === "object") : [];
  const toolCallRecords = Array.isArray(doc?.toolCallRecords) ? doc.toolCallRecords : [];
  const messages = Array.isArray(doc?.messages)
    ? doc.messages
    : Array.isArray(doc?.conversation?.messages)
      ? doc.conversation.messages
      : [];

  const callNameById = new Map();
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    for (const tc of Array.isArray(m.toolCalls) ? m.toolCalls : []) {
      if (!tc || typeof tc !== "object") continue;
      const id = String(tc.id || tc.callId || "").trim();
      const name = String(tc.name || tc.function?.name || "").trim();
      if (id && name && !callNameById.has(id)) callNameById.set(id, name);
    }
  }

  const entries = [];
  const byScopedInternal = new Map();
  const byScopedExternal = new Map();
  const byUnscopedInternal = new Map();
  const byUnscopedExternal = new Map();

  const addToSetMap = (map, key, entry) => {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(entry);
  };

  const indexEntryIds = (entry, internalId, externalId) => {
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

  const isCompatibleEntry = (entry, runId, internalId) => {
    if (runId && entry.runId && entry.runId !== runId) return false;
    if (internalId && entry.internalId && entry.internalId !== internalId) return false;
    return true;
  };

  const pickUniqueCompatible = (candidates, runId, internalId, requireEmptyInternal = false) => {
    if (!candidates || candidates.size === 0) return null;
    const matched = [];
    for (const entry of candidates) {
      if (!isCompatibleEntry(entry, runId, internalId)) continue;
      if (requireEmptyInternal && entry.internalId) continue;
      matched.push(entry);
    }
    return matched.length === 1 ? matched[0] : null;
  };

  const findEntry = ({ runId, internalId, externalId }) => {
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
        return null;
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
      return null;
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
        return null;
      }
      if (externalId) {
        return pickUniqueCompatible(byUnscopedExternal.get(externalId), "", internalId, true);
      }
      return null;
    }

    if (externalId) {
      const extHits = byUnscopedExternal.get(externalId);
      const uniqueExt = pickUniqueCompatible(extHits, "", "");
      if (uniqueExt) return uniqueExt;
      if (!extHits || extHits.size === 0) {
        return pickUniqueCompatible(byUnscopedInternal.get(externalId), "", "");
      }
    }
    return null;
  };

  const mergeEvidence = ({
    runId = "",
    internalId = "",
    externalId = "",
    name = "",
    isFailure = false,
    durationMs = null,
    fromMessage = false,
  }) => {
    const cleanRun = typeof runId === "string" ? runId.trim() : "";
    const cleanInternal = typeof internalId === "string" ? internalId.trim() : "";
    const cleanExternal = typeof externalId === "string" ? externalId.trim() : "";
    const cleanName = typeof name === "string" ? name.trim() : "";
    const dur = validDurationMs(durationMs);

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
        isFailure: Boolean(isFailure),
        durationMs: dur,
        hasMessage: Boolean(fromMessage),
      };
      entries.push(entry);
    } else {
      if (!entry.runId && cleanRun) entry.runId = cleanRun;
      if (!entry.internalId && cleanInternal) entry.internalId = cleanInternal;
      if (!entry.externalId && cleanExternal) entry.externalId = cleanExternal;
      if (!entry.name && cleanName) entry.name = cleanName;
      if (isFailure) entry.isFailure = true;
      if (entry.durationMs === null && dur !== null) entry.durationMs = dur;
      if (fromMessage) entry.hasMessage = true;
    }
    indexEntryIds(entry, entry.internalId, entry.externalId);
    indexEntryIds(entry, cleanInternal, cleanExternal);
    return entry;
  };

  for (const run of runs) {
    for (const tc of Array.isArray(run?.tools) ? run.tools : []) {
      if (!tc || typeof tc !== "object") continue;
      const internalId = String(tc.callId || tc.id || "").trim();
      const externalId = String(tc.idempotencyKey || tc.toolCallId || "").trim();
      const name = String(tc.name || tc.toolName || "").trim();
      if (internalId && name) callNameById.set(internalId, name);
      if (externalId && name) callNameById.set(externalId, name);
      mergeEvidence({
        runId: run.runId,
        internalId,
        externalId,
        name: name || callNameById.get(internalId) || callNameById.get(externalId) || "tool",
        isFailure: isToolCallError(tc),
        durationMs: tc.durationMs,
      });
    }
  }

  for (const tc of toolCallRecords) {
    if (!tc || typeof tc !== "object") continue;
    const internalId = String(tc.id || tc.callId || "").trim();
    const externalId = String(tc.idempotencyKey || "").trim();
    const name = String(tc.name || "").trim();
    if (internalId && name && !callNameById.has(internalId)) callNameById.set(internalId, name);
    if (externalId && name && !callNameById.has(externalId)) callNameById.set(externalId, name);
    mergeEvidence({
      runId: tc.runId,
      internalId,
      externalId,
      name: name || callNameById.get(internalId) || callNameById.get(externalId) || "tool",
      isFailure: isToolCallError(tc),
      durationMs: tc.durationMs,
    });
  }

  const pendingLegacyMessages = [];
  for (const m of messages) {
    if (!m || typeof m !== "object" || m.role !== "tool") continue;
    const runId = typeof m.runId === "string" ? m.runId.trim() : "";
    const internalId =
      Array.isArray(m.toolCallIds) && typeof m.toolCallIds[0] === "string"
        ? m.toolCallIds[0].trim()
        : "";
    const externalId = String(
      m.toolResult?.toolCallId || m.toolResult?.callId || m.toolCallId || "",
    ).trim();
    const name =
      String(m.toolResult?.name || m.toolResult?.toolName || m.name || "").trim() ||
      callNameById.get(internalId) ||
      callNameById.get(externalId) ||
      "tool";
    const isFailure = isToolMessageError(m);
    const durationMs = validDurationMs(m.toolResult?.durationMs);
    const matched = findEntry({ runId, internalId, externalId });
    if (matched || internalId) {
      mergeEvidence({
        runId,
        internalId,
        externalId,
        name,
        isFailure,
        durationMs,
        fromMessage: true,
      });
    } else {
      pendingLegacyMessages.push({
        runId,
        externalId,
        name,
        isFailure,
        durationMs,
      });
    }
  }

  // Reconcile unlinked legacy messages (no internal toolCallIds, provider ID unmapped to run.tools)
  // by source cardinality per (runScope, name, isFailure) without fabricating ID links.
  if (pendingLegacyMessages.length > 0) {
    const legacyBuckets = new Map();
    for (const msg of pendingLegacyMessages) {
      const key = `${msg.runId}\0${msg.name}\0${msg.isFailure ? "1" : "0"}`;
      let list = legacyBuckets.get(key);
      if (!list) {
        list = [];
        legacyBuckets.set(key, list);
      }
      list.push(msg);
    }
    for (const bucket of legacyBuckets.values()) {
      const sample = bucket[0];
      const candidates = entries.filter(
        (entry) =>
          !entry.hasMessage &&
          !entry.externalId &&
          entry.name === sample.name &&
          entry.isFailure === sample.isFailure &&
          (!sample.runId || entry.runId === sample.runId),
      );
      const pairedCount = Math.min(candidates.length, bucket.length);
      for (let i = 0; i < pairedCount; i += 1) {
        candidates[i].hasMessage = true;
      }
      if (candidates.length === 1 && bucket.length === 1) {
        if (candidates[0].durationMs === null && bucket[0].durationMs !== null) {
          candidates[0].durationMs = bucket[0].durationMs;
        }
      }
      for (let i = pairedCount; i < bucket.length; i += 1) {
        const excess = bucket[i];
        const entry = {
          runId: excess.runId,
          internalId: "",
          externalId: excess.externalId,
          name: excess.name,
          isFailure: excess.isFailure,
          durationMs: excess.durationMs,
          hasMessage: true,
        };
        entries.push(entry);
        indexEntryIds(entry, "", excess.externalId);
      }
    }
  }

  const byName = new Map();
  let toolCalls = 0;
  let toolFailures = 0;
  for (const entry of entries) {
    toolCalls += 1;
    if (entry.isFailure) toolFailures += 1;
    const name = entry.name || "tool";
    const agg = byName.get(name) || { calls: 0, failures: 0, totalDurationMs: 0, timedCalls: 0 };
    agg.calls += 1;
    if (entry.isFailure) agg.failures += 1;
    if (entry.durationMs !== null) {
      agg.totalDurationMs += entry.durationMs;
      agg.timedCalls += 1;
    }
    byName.set(name, agg);
  }

  return {
    entries,
    byName,
    toolCalls,
    toolFailures,
    hasToolEvidence: entries.length > 0,
  };
}

/**
 * Compute deduped effective toolCalls / toolFailures across run.tools, toolCallRecords,
 * and tool messages (handling preflight-failed tools & historical JSON without fabricating durationMs).
 */
export function computeEffectiveToolCounts(doc, indexItem) {
  const diag = doc?.diagnostics || {};
  if (doc?._projected) {
    const totalFromSections = Number(doc._sections?.toolCallRecordCount || 0) || 0;
    const failedFromSections = Number(doc._sections?.failedToolCallRecordCount || 0) || 0;
    const diagCalls = Number(diag.toolCalls ?? indexItem?.toolCalls ?? 0) || 0;
    const diagFails =
      Number(
        diag.toolFailureCount ?? indexItem?.toolFailures ?? indexItem?.toolFailureCount ?? 0,
      ) || 0;
    return {
      toolCalls: Math.max(diagCalls, totalFromSections),
      toolFailures: Math.max(diagFails, failedFromSections),
    };
  }
  const reconciled = reconcileToolCalls(doc);
  if (reconciled.hasToolEvidence) {
    return {
      toolCalls: reconciled.toolCalls,
      toolFailures: reconciled.toolFailures,
    };
  }
  return {
    toolCalls: Number(diag.toolCalls ?? indexItem?.toolCalls ?? 0) || 0,
    toolFailures:
      Number(
        diag.toolFailureCount ?? indexItem?.toolFailures ?? indexItem?.toolFailureCount ?? 0,
      ) || 0,
  };
}

export function makeScopedToolLookupKey(runId, callId) {
  return `${runId}\0${callId}`;
}

export function resolveToolLookupForMessage(toolLookup, m) {
  if (!toolLookup || !m || m.role !== "tool") return null;
  const runId = typeof m.runId === "string" ? m.runId.trim() : "";
  const internalId =
    Array.isArray(m.toolCallIds) && typeof m.toolCallIds[0] === "string"
      ? m.toolCallIds[0].trim()
      : "";
  const externalId = String(
    m.toolResult?.toolCallId || m.toolResult?.callId || m.toolCallId || "",
  ).trim();
  if (runId) {
    if (internalId) {
      const scopedInt = toolLookup.get(makeScopedToolLookupKey(runId, internalId));
      if (scopedInt) return scopedInt;
    }
    if (externalId) {
      const scopedExt = toolLookup.get(makeScopedToolLookupKey(runId, externalId));
      if (scopedExt && !scopedExt.ambiguous) return scopedExt;
    }
  }
  if (internalId) {
    const bareInt = toolLookup.get(internalId);
    if (bareInt && !bareInt.ambiguous) return bareInt;
  }
  if (externalId) {
    const bareExt = toolLookup.get(externalId);
    if (bareExt) return bareExt;
  }
  if (runId && externalId) {
    const scopedExt = toolLookup.get(makeScopedToolLookupKey(runId, externalId));
    if (scopedExt) return scopedExt;
  }
  if (internalId) {
    const bareInt = toolLookup.get(internalId);
    if (bareInt) return bareInt;
  }
  return null;
}

/**
 * Build a callId -> tool metadata lookup across messages, toolCallRecords, and runs.
 * Stores run-scoped entries (`makeScopedToolLookupKey(runId, id)`) alongside bare keys,
 * and marks ambiguous keys (multiple runs or distinct internal call IDs) without leaking
 * failure status across executions.
 */
export function buildToolLookup(doc) {
  if (doc && typeof doc === "object" && toolLookupCache.has(doc)) {
    return toolLookupCache.get(doc);
  }
  const metaByKey = new Map();
  const isFailureStatus = (val) => {
    const s = String(val || "").toLowerCase();
    return s === "failed" || s === "error" || s === "uncertain";
  };
  const putKey = (key, info, scope) => {
    if (!key) return;
    let meta = metaByKey.get(key);
    if (!meta) {
      meta = {
        runIds: new Set(),
        internalIds: new Set(),
        names: new Set(),
        entry: {},
      };
      metaByKey.set(key, meta);
    }
    if (scope?.runId) meta.runIds.add(scope.runId);
    if (scope?.internalId) meta.internalIds.add(scope.internalId);
    if (info.name) meta.names.add(info.name);
    const prev = meta.entry;
    const prevFailed = isFailureStatus(prev.status) || prev.ok === false;
    const nextFailed = isFailureStatus(info.status) || info.ok === false;
    meta.entry = {
      name: info.name || prev.name || "",
      arguments: info.arguments !== undefined ? info.arguments : prev.arguments,
      status: prevFailed ? prev.status : info.status || prev.status || "",
      durationMs: info.durationMs ?? prev.durationMs ?? null,
      ok: prevFailed || nextFailed ? false : info.ok !== undefined ? info.ok : prev.ok,
      error: info.error !== undefined ? info.error : prev.error,
      errors: info.errors !== undefined ? info.errors : prev.errors,
    };
  };
  const putEntry = (rawId, info, scope) => {
    if (!rawId || typeof rawId !== "string") return;
    const cleanId = rawId.trim();
    if (!cleanId) return;
    if (scope?.runId) {
      putKey(makeScopedToolLookupKey(scope.runId, cleanId), info, scope);
    }
    putKey(cleanId, info, scope);
  };
  for (const tc of Array.isArray(doc?.toolCallRecords) ? doc.toolCallRecords : []) {
    if (tc && typeof tc === "object") {
      const runId = typeof tc.runId === "string" ? tc.runId.trim() : "";
      const internalId = String(tc.id || tc.callId || "").trim();
      const externalId = String(tc.idempotencyKey || "").trim();
      const info = {
        name: tc.name,
        arguments: tc.arguments,
        status: tc.status,
        durationMs: validDurationMs(tc.durationMs),
        ...(hasJsonOkFalse(tc.observation) ? { ok: false } : {}),
        error: tc.error,
      };
      const scope = { runId, internalId };
      putEntry(internalId, info, scope);
      if (externalId) putEntry(externalId, info, scope);
    }
  }
  for (const run of Array.isArray(doc?.runs) ? doc.runs : []) {
    const runId = typeof run?.runId === "string" ? run.runId.trim() : "";
    for (const tc of Array.isArray(run?.tools) ? run.tools : []) {
      if (tc && typeof tc === "object") {
        const internalId = String(tc.callId || tc.id || "").trim();
        const externalId = String(tc.idempotencyKey || "").trim();
        const info = {
          name: tc.name || tc.toolName,
          arguments: tc.arguments,
          status: tc.status,
          durationMs: validDurationMs(tc.durationMs),
          ok: hasJsonOkFalse(tc.result) || hasJsonOkFalse(tc.observation) ? false : tc.ok,
          error: tc.error,
          errors: tc.errors,
        };
        const scope = { runId, internalId };
        putEntry(internalId, info, scope);
        if (externalId) putEntry(externalId, info, scope);
      }
    }
  }
  const msgs = Array.isArray(doc?.messages)
    ? doc.messages
    : Array.isArray(doc?.conversation?.messages)
      ? doc.conversation.messages
      : [];
  for (const m of msgs) {
    if (!m || typeof m !== "object") continue;
    const runId = typeof m.runId === "string" ? m.runId.trim() : "";
    for (const tc of Array.isArray(m.toolCalls) ? m.toolCalls : []) {
      if (tc && typeof tc === "object") {
        putEntry(
          tc.id || tc.callId,
          {
            name: tc.name || tc.function?.name,
            arguments: tc.arguments ?? tc.function?.arguments,
          },
          { runId, internalId: "" },
        );
      }
    }
    if (m.role === "tool" && m.toolResult && typeof m.toolResult === "object") {
      const isErr = isToolMessageError(m);
      const info = {
        name: m.toolResult.name || m.toolResult.toolName,
        durationMs: validDurationMs(m.toolResult.durationMs),
        ...(isErr ? { status: "failed", ok: false } : {}),
      };
      const internalId =
        Array.isArray(m.toolCallIds) && typeof m.toolCallIds[0] === "string"
          ? m.toolCallIds[0].trim()
          : "";
      const extId = String(
        m.toolResult.toolCallId || m.toolResult.callId || m.toolCallId || "",
      ).trim();
      const scope = { runId, internalId };
      if (extId) putEntry(extId, info, scope);
      if (internalId) putEntry(internalId, info, scope);
    }
  }
  const map = new Map();
  for (const [key, meta] of metaByKey.entries()) {
    const ambiguous = meta.runIds.size > 1 || meta.internalIds.size > 1;
    if (ambiguous) {
      map.set(key, {
        name: meta.names.size === 1 ? [...meta.names][0] : "",
        arguments: undefined,
        status: "",
        durationMs: null,
        ok: undefined,
        error: undefined,
        errors: undefined,
        ambiguous: true,
      });
    } else {
      map.set(key, meta.entry);
    }
  }
  if (doc && typeof doc === "object") toolLookupCache.set(doc, map);
  return map;
}

export function normalizeUsage(usage) {
  if (!usage || typeof usage !== "object") {
    return {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cacheReadTokens: 0,
      reasoningTokens: 0,
      hasData: false,
    };
  }
  const inputTokens = Number(usage.inputTokens ?? usage.prompt_tokens ?? 0) || 0;
  const outputTokens = Number(usage.outputTokens ?? usage.completion_tokens ?? 0) || 0;
  const rawTotal = usage.totalTokens ?? usage.total_tokens;
  const totalTokens =
    typeof rawTotal === "number" && Number.isFinite(rawTotal)
      ? rawTotal
      : inputTokens + outputTokens;
  const cacheReadTokens =
    Number(
      usage.cacheReadTokens ??
        usage.cache_read_input_tokens ??
        usage.prompt_tokens_details?.cached_tokens ??
        0,
    ) || 0;
  const reasoningTokens =
    Number(usage.reasoningTokens ?? usage.completion_tokens_details?.reasoning_tokens ?? 0) || 0;
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cacheReadTokens,
    reasoningTokens,
    hasData: totalTokens > 0 || inputTokens > 0 || outputTokens > 0,
  };
}

export function extractSystemPromptEntry(key, val) {
  if (typeof val === "string") {
    return { hash: key, chars: val.length, text: val };
  }
  if (val && typeof val === "object" && typeof val.text === "string") {
    return {
      hash: typeof val.hash === "string" ? val.hash : key,
      chars: typeof val.chars === "number" ? val.chars : val.text.length,
      text: val.text,
    };
  }
  let fallback = "";
  try {
    fallback = JSON.stringify(val, null, 2);
  } catch {
    fallback = String(val ?? "");
  }
  return { hash: key, chars: fallback.length, text: fallback };
}

export function extractToolDefinitionItems(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return [];
  const expanded = [];
  for (const raw of tools) {
    if (!raw || typeof raw !== "object") continue;
    if (Array.isArray(raw.functionDeclarations)) {
      for (const decl of raw.functionDeclarations) {
        if (decl && typeof decl === "object") {
          expanded.push({ raw: decl, fn: decl, type: decl.type || "function" });
        }
      }
      continue;
    }
    const fn = raw.function && typeof raw.function === "object" ? raw.function : raw;
    expanded.push({
      raw,
      fn,
      type: typeof raw.type === "string" && raw.type ? raw.type : "function",
    });
  }

  return expanded.map(({ raw, fn, type }, index) => {
    const name =
      (typeof fn.name === "string" && fn.name) ||
      (typeof raw.name === "string" && raw.name) ||
      `tool_${index + 1}`;
    const description =
      (typeof fn.description === "string" && fn.description) ||
      (typeof raw.description === "string" && raw.description) ||
      "";
    const schema =
      (fn.parameters && typeof fn.parameters === "object" && fn.parameters) ||
      (raw.parameters && typeof raw.parameters === "object" && raw.parameters) ||
      (fn.input_schema && typeof fn.input_schema === "object" && fn.input_schema) ||
      (raw.input_schema && typeof raw.input_schema === "object" && raw.input_schema) ||
      null;
    const requiredSet = new Set(
      Array.isArray(schema?.required) ? schema.required.filter((r) => typeof r === "string") : [],
    );
    const propsObj =
      schema?.properties && typeof schema.properties === "object" ? schema.properties : null;
    const properties = propsObj
      ? Object.entries(propsObj).map(([propName, propDef]) => {
          const def = propDef && typeof propDef === "object" ? propDef : {};
          let propType = "";
          if (Array.isArray(def.type)) {
            propType = def.type.join(" | ");
          } else if (typeof def.type === "string") {
            propType = def.type;
          } else if (Array.isArray(def.anyOf)) {
            propType = def.anyOf
              .map((opt) =>
                opt && typeof opt === "object" && typeof opt.type === "string" ? opt.type : "",
              )
              .filter(Boolean)
              .join(" | ");
          } else if (Array.isArray(def.oneOf)) {
            propType = def.oneOf
              .map((opt) =>
                opt && typeof opt === "object" && typeof opt.type === "string" ? opt.type : "",
              )
              .filter(Boolean)
              .join(" | ");
          }
          if (
            propType === "array" &&
            def.items &&
            typeof def.items === "object" &&
            typeof def.items.type === "string"
          ) {
            propType = `${def.items.type}[]`;
          }
          const enumValues = Array.isArray(def.enum) ? def.enum.map((v) => String(v)) : [];
          return {
            name: propName,
            type: propType || "any",
            required: requiredSet.has(propName),
            description: typeof def.description === "string" ? def.description : "",
            enumValues,
          };
        })
      : [];
    return {
      index,
      name,
      type,
      description,
      schema,
      properties,
      raw,
    };
  });
}

export function extractToolSetEntry(key, val) {
  if (Array.isArray(val)) {
    const names = val.map((item) => item?.name || item?.function?.name || "").filter(Boolean);
    let chars = 0;
    try {
      chars = JSON.stringify(val).length;
    } catch {
      chars = 0;
    }
    return { hash: key, count: val.length, chars, names, tools: val };
  }
  if (val && typeof val === "object") {
    const tools = Array.isArray(val.tools) ? val.tools : [];
    const names = Array.isArray(val.names)
      ? val.names.filter((n) => typeof n === "string")
      : tools.map((item) => item?.name || item?.function?.name || "").filter(Boolean);
    const count = typeof val.count === "number" ? val.count : names.length || tools.length;
    let chars = typeof val.chars === "number" ? val.chars : 0;
    if (!chars) {
      try {
        chars = JSON.stringify(tools.length ? tools : val).length;
      } catch {
        chars = 0;
      }
    }
    return {
      hash: typeof val.hash === "string" ? val.hash : key,
      count,
      chars,
      names,
      tools: tools.length ? tools : val,
    };
  }
  return { hash: key, count: 0, chars: 0, names: [], tools: val };
}

/**
 * Compute concise line-based diff between two texts (bounded for large system prompts).
 */
export function computeLineDiff(textA, textB, maxContextLines = 3) {
  const linesA = String(textA ?? "").split(/\r?\n/);
  const linesB = String(textB ?? "").split(/\r?\n/);
  if (linesA.length === linesB.length && linesA.every((l, i) => l === linesB[i])) {
    return { identical: true, added: 0, removed: 0, hunks: [] };
  }

  // Trim common prefix & suffix so LCS stays small and fast even on 20KB prompts
  let prefix = 0;
  while (prefix < linesA.length && prefix < linesB.length && linesA[prefix] === linesB[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < linesA.length - prefix &&
    suffix < linesB.length - prefix &&
    linesA[linesA.length - 1 - suffix] === linesB[linesB.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midA = linesA.slice(prefix, linesA.length - suffix);
  const midB = linesB.slice(prefix, linesB.length - suffix);

  const ops = [];
  if (midA.length * midB.length <= 120_000) {
    // Classic DP LCS on the changed middle region
    const m = midA.length;
    const n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midA[i] === midB[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
        else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
    let i = 0;
    let j = 0;
    while (i < m || j < n) {
      if (i < m && j < n && midA[i] === midB[j]) {
        ops.push({ type: "eq", line: midA[i], lineA: prefix + i + 1, lineB: prefix + j + 1 });
        i += 1;
        j += 1;
      } else if (i < m && (j >= n || dp[i + 1][j] >= dp[i][j + 1])) {
        ops.push({ type: "del", line: midA[i], lineA: prefix + i + 1, lineB: null });
        i += 1;
      } else {
        ops.push({ type: "add", line: midB[j], lineA: null, lineB: prefix + j + 1 });
        j += 1;
      }
    }
  } else {
    // Fallback for massive divergent texts
    for (let i = 0; i < midA.length; i += 1) {
      ops.push({ type: "del", line: midA[i], lineA: prefix + i + 1, lineB: null });
    }
    for (let j = 0; j < midB.length; j += 1) {
      ops.push({ type: "add", line: midB[j], lineA: null, lineB: prefix + j + 1 });
    }
  }

  let added = 0;
  let removed = 0;
  const fullOps = [];
  if (prefix > 0) {
    const startCtx = Math.max(0, prefix - maxContextLines);
    if (startCtx > 0) fullOps.push({ type: "skip", count: startCtx });
    for (let k = startCtx; k < prefix; k += 1) {
      fullOps.push({ type: "eq", line: linesA[k], lineA: k + 1, lineB: k + 1 });
    }
  }
  for (const op of ops) {
    if (op.type === "add") added += 1;
    else if (op.type === "del") removed += 1;
    fullOps.push(op);
  }
  if (suffix > 0) {
    const take = Math.min(suffix, maxContextLines);
    const baseA = linesA.length - suffix;
    const baseB = linesB.length - suffix;
    for (let k = 0; k < take; k += 1) {
      fullOps.push({
        type: "eq",
        line: linesA[baseA + k],
        lineA: baseA + k + 1,
        lineB: baseB + k + 1,
      });
    }
    if (suffix > take) fullOps.push({ type: "skip", count: suffix - take });
  }

  // Collapse long unchanged streaks inside middle ops
  const collapsed = [];
  let eqStreak = [];
  const flushEq = () => {
    if (eqStreak.length <= maxContextLines * 2 + 1) {
      collapsed.push(...eqStreak);
    } else {
      collapsed.push(...eqStreak.slice(0, maxContextLines));
      collapsed.push({ type: "skip", count: eqStreak.length - maxContextLines * 2 });
      collapsed.push(...eqStreak.slice(-maxContextLines));
    }
    eqStreak = [];
  };
  for (const op of fullOps) {
    if (op.type === "eq") {
      eqStreak.push(op);
    } else {
      flushEq();
      collapsed.push(op);
    }
  }
  flushEq();

  return { identical: false, added, removed, hunks: collapsed.slice(0, 260) };
}

/**
 * Return failed `doc.toolCallRecords` that are not yet represented by a visible
 * error `run.tools` step or error `role === "tool"` message, so the Errors-only
 * timeline never hides failures that only exist in persisted DB tool records.
 */
export function collectSupplementalFailedToolRecords(doc, coveredKeys = new Set()) {
  const records = Array.isArray(doc?.toolCallRecords)
    ? doc.toolCallRecords.filter((tc) => tc && typeof tc === "object")
    : [];
  if (records.length === 0) return [];
  const sorted = [...records].sort((a, b) => {
    const ta = typeof a.createdAt === "number" ? a.createdAt : Number.MAX_SAFE_INTEGER;
    const tb = typeof b.createdAt === "number" ? b.createdAt : Number.MAX_SAFE_INTEGER;
    return ta - tb;
  });
  const out = [];
  const seen = new Set();
  for (const tc of sorted) {
    if (!isToolCallError(tc)) continue;
    const runId = typeof tc.runId === "string" ? tc.runId.trim() : "";
    const internalId = String(tc.id || tc.callId || "").trim();
    const externalId = String(tc.idempotencyKey || "").trim();
    const candidateKeys = [];
    if (runId && internalId) candidateKeys.push(makeScopedToolLookupKey(runId, internalId));
    if (internalId) candidateKeys.push(internalId);
    if (runId && externalId) candidateKeys.push(makeScopedToolLookupKey(runId, externalId));
    if (externalId) candidateKeys.push(`ext:${externalId}`);
    if (candidateKeys.some((k) => coveredKeys.has(k) || seen.has(k))) continue;
    for (const k of candidateKeys) seen.add(k);
    out.push(tc);
  }
  return out;
}

/**
 * Interleave a run's LLM calls, tool calls, and matching sub-agent runs into causal order.
 */
export function buildRunCausalSteps(run, subAgentRuns = [], toolLookup = null) {
  const calls = Array.isArray(run?.calls)
    ? run.calls.filter((c) => c && typeof c === "object" && !isGhostModelCall(c))
    : [];
  const tools = Array.isArray(run?.tools)
    ? run.tools.filter((tc) => tc && typeof tc === "object")
    : [];

  const subByToolId = new Map();
  const orphanSubs = [];
  for (const sub of subAgentRuns) {
    if (!sub || typeof sub !== "object") continue;
    if (run?.runId && sub.parentRunId && sub.parentRunId !== run.runId) continue;
    if (sub.toolCallId) {
      const list = subByToolId.get(sub.toolCallId) || [];
      list.push(sub);
      subByToolId.set(sub.toolCallId, list);
    } else if (run?.runId && sub.parentRunId === run.runId) {
      orphanSubs.push(sub);
    }
  }

  const events = [];
  calls.forEach((call, idx) => {
    const ts =
      typeof call.startedAt === "number" && Number.isFinite(call.startedAt)
        ? call.startedAt
        : Number.MAX_SAFE_INTEGER - 100_000 + idx * 10;
    events.push({
      kind: "llm",
      ts,
      order: idx * 2,
      idx,
      call,
      isError: isModelCallError(call),
    });
  });

  const runId = typeof run?.runId === "string" ? run.runId.trim() : "";
  tools.forEach((tool, idx) => {
    const ts =
      typeof tool.startedAt === "number" && Number.isFinite(tool.startedAt)
        ? tool.startedAt
        : Number.MAX_SAFE_INTEGER - 50_000 + idx * 10;
    const attachedSubs = tool.callId ? subByToolId.get(tool.callId) || [] : [];
    let mergedLookup = null;
    if (toolLookup) {
      const internalId = String(tool.callId || tool.id || "").trim();
      const externalId = String(tool.idempotencyKey || tool.toolCallId || "").trim();
      const candidates = [
        runId && internalId ? toolLookup.get(makeScopedToolLookupKey(runId, internalId)) : null,
        runId && externalId ? toolLookup.get(makeScopedToolLookupKey(runId, externalId)) : null,
        internalId ? toolLookup.get(internalId) : null,
        externalId ? toolLookup.get(externalId) : null,
      ];
      mergedLookup = candidates.find((c) => c && !c.ambiguous) || null;
    }
    const isErr = isToolCallError(tool) || Boolean(mergedLookup && isToolCallError(mergedLookup));
    events.push({
      kind: "tool",
      ts,
      order: idx * 2 + 1,
      idx,
      tool,
      mergedLookup,
      subAgents: attachedSubs,
      isError: isErr,
    });
  });

  orphanSubs.forEach((sub, idx) => {
    const ts =
      typeof sub.startedAt === "number" && Number.isFinite(sub.startedAt)
        ? sub.startedAt
        : Number.MAX_SAFE_INTEGER - 10_000 + idx;
    events.push({
      kind: "subagent",
      ts,
      order: 10000 + idx,
      idx,
      sub,
      isError: sub.status === "failed" || sub.status === "error",
    });
  });

  events.sort((a, b) => a.ts - b.ts || a.order - b.order);
  return events;
}

/**
 * Build Waterfall timeline geometry for every run.
 */
export function buildWaterfallData(doc) {
  if (doc && typeof doc === "object" && waterfallCache.has(doc)) {
    return waterfallCache.get(doc);
  }
  const runs = Array.isArray(doc?.runs) ? doc.runs.filter((r) => r && typeof r === "object") : [];
  const results = [];

  for (let rIdx = 0; rIdx < runs.length; rIdx += 1) {
    const run = runs[rIdx];
    const spans = [];
    const calls = Array.isArray(run.calls) ? run.calls : [];
    const tools = Array.isArray(run.tools) ? run.tools : [];

    for (let i = 0; i < calls.length; i += 1) {
      const c = calls[i];
      if (!c || typeof c !== "object" || isGhostModelCall(c)) continue;
      const start = typeof c.startedAt === "number" ? c.startedAt : null;
      const dur =
        typeof c.durationMs === "number" && c.durationMs >= 0
          ? c.durationMs
          : start !== null && typeof c.endedAt === "number"
            ? Math.max(0, c.endedAt - start)
            : null;
      if (start !== null || dur !== null) {
        const usage = normalizeUsage(c.response?.usage);
        spans.push({
          kind: "llm",
          label: `LLM #${c.ordinal ?? i + 1}${c.model ? ` · ${c.model}` : ""}`,
          start,
          dur: dur ?? 0,
          isError: isModelCallError(c),
          meta: usage.hasData ? `${usage.totalTokens.toLocaleString()} tok` : "",
          stepAnchor: `step-run-${rIdx}-llm-${c.ordinal ?? i}`,
        });
      }
    }

    for (let i = 0; i < tools.length; i += 1) {
      const tc = tools[i];
      if (!tc || typeof tc !== "object") continue;
      const start = typeof tc.startedAt === "number" ? tc.startedAt : null;
      const dur =
        typeof tc.durationMs === "number" && tc.durationMs >= 0
          ? tc.durationMs
          : start !== null && typeof tc.endedAt === "number"
            ? Math.max(0, tc.endedAt - start)
            : null;
      if (start !== null || dur !== null) {
        spans.push({
          kind: "tool",
          label: tc.name || tc.toolName || `tool #${i + 1}`,
          start,
          dur: dur ?? 0,
          isError: isToolCallError(tc),
          meta: tc.status || "",
          stepAnchor: `step-run-${rIdx}-tool-${i}`,
        });
      }
    }

    if (spans.length === 0) continue;

    // Assign sequential synthetic offsets if timestamps are missing
    const hasTimestamps = spans.some((s) => s.start !== null);
    let minStart = Infinity;
    let maxEnd = -Infinity;
    if (hasTimestamps) {
      let cursor =
        typeof run.startedAt === "number"
          ? run.startedAt
          : Math.min(...spans.filter((s) => s.start !== null).map((s) => s.start));
      for (const s of spans) {
        if (s.start === null) s.start = cursor;
        const end = s.start + Math.max(1, s.dur);
        cursor = Math.max(cursor, end);
        if (s.start < minStart) minStart = s.start;
        if (end > maxEnd) maxEnd = end;
      }
      spans.sort((a, b) => a.start - b.start);
    } else {
      minStart = 0;
      let cursor = 0;
      for (const s of spans) {
        s.start = cursor;
        cursor += Math.max(1, s.dur);
      }
      maxEnd = Math.max(1, cursor);
    }

    const totalSpanMs = Math.max(1, maxEnd - minStart);
    const llmTotalMs = spans.filter((s) => s.kind === "llm").reduce((sum, s) => sum + s.dur, 0);
    const toolTotalMs = spans.filter((s) => s.kind === "tool").reduce((sum, s) => sum + s.dur, 0);

    results.push({
      runIndex: rIdx,
      runId: run.runId || `run-${rIdx + 1}`,
      outcome: run.outcome || "unknown",
      totalSpanMs,
      llmTotalMs,
      toolTotalMs,
      spans: spans.map((s) => ({
        ...s,
        leftPct: Math.max(0, Math.min(99, ((s.start - minStart) / totalSpanMs) * 100)),
        widthPct: Math.max(1.2, Math.min(100, (Math.max(1, s.dur) / totalSpanMs) * 100)),
      })),
    });
  }

  if (doc && typeof doc === "object") waterfallCache.set(doc, results);
  return results;
}

/**
 * Extract per-step Token & Context Bloat trend + aggregated topHeavyMessages.
 */
export function buildContextTrendData(doc) {
  const locale = getLocale();
  const zh = locale === "zh-CN";
  if (doc && typeof doc === "object") {
    const byLocale = contextTrendCache.get(doc);
    if (byLocale?.has(locale)) return byLocale.get(locale);
  }
  const runs = Array.isArray(doc?.runs) ? doc.runs.filter((r) => r && typeof r === "object") : [];
  const steps = [];
  const heavyMap = new Map();
  const cacheDropCounts = {
    sys_changed: 0,
    tools_changed: 0,
    history_folded: 0,
    cold_miss: 0,
    cache_lag: 0,
  };
  let warmInputTokens = 0;
  let warmCacheReadTokens = 0;
  let prevMeasuredStep = null;

  let seq = 0;
  for (let rIdx = 0; rIdx < runs.length; rIdx += 1) {
    const calls = Array.isArray(runs[rIdx].calls) ? runs[rIdx].calls : [];
    for (let cIdx = 0; cIdx < calls.length; cIdx += 1) {
      const c = calls[cIdx];
      if (!c || typeof c !== "object" || isGhostModelCall(c)) continue;
      seq += 1;
      const usage = normalizeUsage(c.response?.usage);
      const cs = c.contextStats && typeof c.contextStats === "object" ? c.contextStats : null;
      const hasCacheField =
        c.response?.usage &&
        typeof c.response.usage === "object" &&
        ("cacheReadTokens" in c.response.usage || "cachedTokens" in c.response.usage);
      const cacheHitRatio =
        typeof cs?.cacheHitRatio === "number" && Number.isFinite(cs.cacheHitRatio)
          ? cs.cacheHitRatio
          : usage.inputTokens > 0 && (usage.cacheReadTokens > 0 || hasCacheField)
            ? usage.cacheReadTokens / usage.inputTokens
            : null;

      let cacheDropReason = null;
      if (usage.inputTokens > 0) {
        if (prevMeasuredStep) {
          warmInputTokens += usage.inputTokens;
          warmCacheReadTokens += usage.cacheReadTokens;
          const prevSys = prevMeasuredStep.systemPromptHash;
          const curSys = c.systemPromptHash || "";
          const prevTools = prevMeasuredStep.toolDefinitionsHash;
          const curTools = c.toolDefinitionsHash || "";
          const prevObs = Number(prevMeasuredStep.contextStats?.toolObservationChars || 0);
          const curObs = Number(cs?.toolObservationChars || 0);
          const prevIn = prevMeasuredStep.usage.inputTokens;
          const prevCr = prevMeasuredStep.usage.cacheReadTokens;

          if (prevSys && curSys && curSys !== prevSys) {
            cacheDropReason = {
              code: "sys_changed",
              label: zh ? "系统提示词变更" : "Prompt changed",
              tone: "red",
            };
          } else if (prevTools && curTools && curTools !== prevTools) {
            cacheDropReason = {
              code: "tools_changed",
              label: zh ? "工具定义变更" : "Tools changed",
              tone: "red",
            };
          } else if (
            prevObs > 0 &&
            curObs > 0 &&
            curObs < prevObs - 500 &&
            usage.cacheReadTokens < prevIn * 0.85
          ) {
            cacheDropReason = {
              code: "history_folded",
              label: zh ? "历史观测折叠" : "History folded",
              tone: "amber",
            };
          } else if (usage.cacheReadTokens === 0 && (hasCacheField || prevCr > 0)) {
            cacheDropReason = {
              code: "cold_miss",
              label: zh ? "路由/节点未命中" : "Routing miss",
              tone: "amber",
            };
          } else if (
            prevCr > 0 &&
            usage.cacheReadTokens === prevCr &&
            usage.inputTokens > prevIn + 256 &&
            usage.cacheReadTokens < prevIn * 0.9
          ) {
            cacheDropReason = {
              code: "cache_lag",
              label: zh ? "缓存滞后(未增长)" : "Cache lag",
              tone: "amber",
            };
          }
          if (cacheDropReason) {
            cacheDropCounts[cacheDropReason.code] =
              (cacheDropCounts[cacheDropReason.code] || 0) + 1;
          }
        }
      }

      const step = {
        seq,
        runIndex: rIdx,
        ordinal: c.ordinal ?? cIdx + 1,
        model: c.model || "",
        durationMs: c.durationMs ?? null,
        systemPromptHash: c.systemPromptHash || "",
        toolDefinitionsHash: c.toolDefinitionsHash || "",
        usage,
        cacheHitRatio,
        cacheDropReason,
        contextStats: cs,
        isError: isModelCallError(c),
        truncated: Boolean(c.response?.truncated || c.response?.finishReason === "length"),
        stepAnchor: `step-run-${rIdx}-llm-${c.ordinal ?? cIdx}`,
      };
      steps.push(step);
      if (usage.inputTokens > 0) prevMeasuredStep = step;

      if (Array.isArray(cs?.topHeavyMessages)) {
        for (const msg of cs.topHeavyMessages) {
          if (!msg || typeof msg !== "object") continue;
          const key = `${msg.index}:${msg.role}:${msg.toolName || ""}`;
          const prev = heavyMap.get(key);
          if (!prev || Number(msg.chars || 0) > prev.chars) {
            heavyMap.set(key, {
              index: msg.index,
              role: msg.role || "unknown",
              toolName: msg.toolName || "",
              chars: Number(msg.chars || 0),
              stepSeq: seq,
              stepAnchor: `step-run-${rIdx}-llm-${c.ordinal ?? cIdx}`,
            });
          }
        }
      }
    }
  }

  const maxInput = Math.max(1, ...steps.map((s) => s.usage.inputTokens));
  const maxChars = Math.max(1, ...steps.map((s) => Number(s.contextStats?.totalRequestChars || 0)));
  const heavyMessages = [...heavyMap.values()].sort((a, b) => b.chars - a.chars).slice(0, 12);
  const warmCacheHitRatio =
    warmInputTokens > 0
      ? Math.round((warmCacheReadTokens / warmInputTokens) * 10000) / 10000
      : null;

  const result = {
    steps,
    maxInput,
    maxChars,
    heavyMessages,
    warmCacheHitRatio,
    warmInputTokens,
    warmCacheReadTokens,
    cacheDropCounts,
  };
  if (doc && typeof doc === "object") {
    let byLocale = contextTrendCache.get(doc);
    if (!byLocale) {
      byLocale = new Map();
      contextTrendCache.set(doc, byLocale);
    }
    byLocale.set(locale, result);
  }
  return result;
}

const OBSERVATION_REPEAT_EXEMPT_TOOLS = new Set([
  "page_snapshot",
  "wait",
  "browser_tabs_list",
  "get_page_text",
  "take_screenshot",
  "network_log",
  "console_log",
  "press_key",
]);

function stableToolArgsJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableToolArgsJson(item)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableToolArgsJson(value[k])}`).join(",")}}`;
}

/**
 * Detect genuine repeated / looping tool calls while avoiding false positives from:
 * - Normal observation/wait calls spaced across state changes (e.g. `page_snapshot({})`, `wait`)
 * - Unrecorded `arguments: null` entries colliding across distinct calls (e.g. truncated `run_js`)
 */
export function detectRepeatedToolCalls(runs) {
  const counts = new Map();
  let firstAnchor = "";
  let total = 0;
  let hasTools = false;
  const list = Array.isArray(runs) ? runs : [];

  for (let rIdx = 0; rIdx < list.length; rIdx += 1) {
    const tools = Array.isArray(list[rIdx]?.tools) ? list[rIdx].tools : [];
    if (tools.length > 0) hasTools = true;
    let prevSig = "";
    const seenErrorSigs = new Set();
    const seenActionCounts = new Map();

    for (let tIdx = 0; tIdx < tools.length; tIdx += 1) {
      const tc = tools[tIdx];
      if (!tc) continue;
      const name = tc.name || "tool";
      if (tc.arguments === null || tc.arguments === undefined) {
        prevSig = "";
        continue;
      }
      let sig = name;
      try {
        sig = `${name}:${stableToolArgsJson(tc.arguments)}`;
      } catch {
        // ignore serialization edge cases
      }
      const isErr = isToolCallError(tc);
      let isRepeat = false;
      if (isErr && seenErrorSigs.has(sig)) {
        isRepeat = true;
      } else if (OBSERVATION_REPEAT_EXEMPT_TOOLS.has(name)) {
        if (sig === prevSig) isRepeat = true;
      } else {
        const prior = seenActionCounts.get(sig) || 0;
        if (sig === prevSig || prior >= 2) isRepeat = true;
        seenActionCounts.set(sig, prior + 1);
      }
      if (isRepeat) {
        total += 1;
        counts.set(name, (counts.get(name) || 0) + 1);
        if (!firstAnchor) firstAnchor = `step-run-${rIdx}-tool-${tIdx}`;
      }
      if (isErr) seenErrorSigs.add(sig);
      prevSig = sig;
    }
  }

  return { total, counts, firstAnchor, hasTools };
}

/**
 * Rule-based automated diagnosis findings for a single trajectory.
 */
export function buildTrajectoryInsights(doc, indexItem) {
  const zh = getLocale() === "zh-CN";
  const diag = doc?.diagnostics || {};
  const meta = doc?.meta || {};
  const runs = Array.isArray(doc?.runs) ? doc.runs.filter((r) => r && typeof r === "object") : [];
  const defs = doc?.contextDefinitions || {};
  const ctxTrend = buildContextTrendData(doc);
  const insights = [];

  // 1. Prompt Cache bust due to System Prompt drift
  const promptHashes = Object.keys(defs.systemPrompts || {});
  const distinctPrompts = diag.distinctSystemPrompts ?? promptHashes.length;
  const cacheHit = diag.avgCacheHitRatio ?? indexItem?.avgCacheHitRatio ?? null;
  const warmCacheHit =
    diag.warmCacheHitRatio ?? indexItem?.warmCacheHitRatio ?? ctxTrend.warmCacheHitRatio ?? null;
  const effectiveCacheHit = warmCacheHit ?? cacheHit;
  if (distinctPrompts > 1) {
    insights.push({
      severity: effectiveCacheHit !== null && effectiveCacheHit < 0.35 ? "error" : "warn",
      title: zh
        ? `检测到 ${distinctPrompts} 个不同的 System Prompt`
        : `${distinctPrompts} distinct System Prompts detected`,
      detail: zh
        ? cacheHit !== null
          ? `会话中途提示词发生漂移，总命中率 ${Math.round(cacheHit * 100)}%${warmCacheHit !== null ? `（热阶段 ${Math.round(warmCacheHit * 100)}%）` : ""}，建议对比 Prompt Diff 消除动态前缀。`
          : "会话中途 System Prompt 发生变化，容易触发 KV Cache 失效，可查看 Diff 排查动态内容。"
        : cacheHit !== null
          ? `Mid-session prompt drift likely degraded KV Cache hit rate (${Math.round(cacheHit * 100)}% overall${warmCacheHit !== null ? `, ${Math.round(warmCacheHit * 100)}% warm` : ""}). Inspect the Prompt Diff to remove dynamic prefixes.`
          : "Mid-session System Prompt drift detected; inspect the Prompt Diff to keep prefix stable for prompt caching.",
      action: { type: "defs-diff", label: zh ? "查看 Diff" : "View Diff" },
    });
  } else if (
    effectiveCacheHit !== null &&
    (diag.modelCalls ?? indexItem?.modelCalls ?? 0) >= 3 &&
    effectiveCacheHit < 0.25
  ) {
    insights.push({
      severity: "warn",
      title: zh
        ? `KV Cache 热阶段命中率偏低 (${Math.round(effectiveCacheHit * 100)}%)`
        : `Low warm KV Cache hit rate (${Math.round(effectiveCacheHit * 100)}%)`,
      detail: zh
        ? "排除首轮冷启动后缓存复用率仍低于 25%，请检查是否存在高频压缩、工具定义变化或网关路由未开启粘性缓存。"
        : "Warm cache reuse stayed under 25% across multiple LLM calls; check for frequent compaction, changing tool schemas, or sticky routing.",
      action: { type: "tab-diag", label: zh ? "查看步进缓存" : "Inspect steps" },
    });
  }

  if (ctxTrend.cacheDropCounts.history_folded > 0) {
    insights.push({
      severity: "warn",
      title: zh
        ? `检测到 ${ctxTrend.cacheDropCounts.history_folded} 次历史观测折叠导致的缓存断崖`
        : `${ctxTrend.cacheDropCounts.history_folded} cache drop(s) caused by mid-history observation folding`,
      detail: zh
        ? "历史工具输出在上下文中段被就地折叠或裁剪，导致其后的 KV Cache 失效并触发重算。"
        : "Historical tool outputs were folded in-place mid-conversation, invalidating downstream KV Cache blocks.",
      action: { type: "tab-diag", label: zh ? "查看步进缓存" : "Inspect steps" },
    });
  }

  const routingIssues = ctxTrend.cacheDropCounts.cold_miss + ctxTrend.cacheDropCounts.cache_lag;
  if (routingIssues >= 2 && distinctPrompts <= 1) {
    insights.push({
      severity: "info",
      title: zh
        ? `检测到 ${routingIssues} 次网关路由未命中或缓存写入滞后`
        : `${routingIssues} upstream cache miss / lag step(s) detected`,
      detail: zh
        ? "System Prompt 与工具定义未发生变化，但热阶段仍出现缓存清零或未随历史增长，通常源于上游多节点路由漂移或异步 KV 写入延迟。"
        : "System Prompt and tool schemas remained stable, yet warm calls missed or stalled — typically caused by upstream multi-node routing drift or async KV write lag.",
      action: { type: "tab-diag", label: zh ? "查看步进缓存" : "Inspect steps" },
    });
  }

  // 2. Context window pressure
  const peakInput = diag.peakInputTokens ?? indexItem?.peakInputTokens ?? 0;
  const ctxWindow = Number(meta.provider?.contextWindow || 0);
  if (ctxWindow > 0 && peakInput > 0 && peakInput / ctxWindow >= 0.78) {
    const pct = Math.round((peakInput / ctxWindow) * 100);
    insights.push({
      severity: pct >= 90 ? "error" : "warn",
      title: zh
        ? `输入峰值已达上下文窗口的 ${pct}% (${peakInput.toLocaleString()} / ${ctxWindow.toLocaleString()})`
        : `Peak input reached ${pct}% of context window (${peakInput.toLocaleString()} / ${ctxWindow.toLocaleString()})`,
      detail: zh
        ? "接近模型上下文上限易引发截断或注意力退化，建议查看“最占上下文消息 Top 榜”精简大体积工具输出。"
        : "Approaching context limit risks truncation or degraded recall; check Top Context-Heavy Messages to trim verbose tool outputs.",
      action: { type: "tab-diag", label: zh ? "定位重型消息" : "Check heavy msgs" },
    });
  }

  // 2b. Tool call failures summary (reconciled across run.tools, toolCallRecords, and tool messages)
  const reconciledTools = reconcileToolCalls(doc);
  const effectiveToolCounts = computeEffectiveToolCounts(doc, indexItem);
  if (effectiveToolCounts.toolFailures > 0) {
    const topFailedTools = [...reconciledTools.byName.entries()]
      .filter(([, agg]) => agg.failures > 0)
      .sort((a, b) => b[1].failures - a[1].failures || b[1].calls - a[1].calls)
      .slice(0, 4)
      .map(([name, agg]) => `${name} (×${agg.failures})`)
      .join(", ");
    insights.push({
      severity: "error",
      title: zh
        ? `检测到 ${effectiveToolCounts.toolFailures} 次工具调用失败`
        : `${effectiveToolCounts.toolFailures} tool call failure(s) detected`,
      detail: topFailedTools
        ? zh
          ? `失败集中在：${topFailedTools}。点击右侧按钮可筛出全部报错工具、入参与返回观测。`
          : `Failed tools: ${topFailedTools}. Filter errors to inspect arguments, errors, and observations.`
        : zh
          ? "存在工具调用执行失败或未确认状态，点击右侧按钮查看错误详情。"
          : "One or more tool calls failed or ended uncertain; inspect the error filter for details.",
      action: { type: "filter-errors", label: zh ? "查看失败详情" : "Inspect errors" },
    });
  }

  // 3. Repeated tool calls (loop / thrashing)
  const detectedRepeats = detectRepeatedToolCalls(runs);
  const repeatCounts = detectedRepeats.counts;
  const firstRepeatAnchor = detectedRepeats.firstAnchor;
  const totalRepeats = detectedRepeats.hasTools
    ? detectedRepeats.total
    : (diag.repeatedToolCallCount ?? 0);
  if (totalRepeats > 0) {
    const topTools = [...repeatCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, n]) => `${name} (×${n})`)
      .join(", ");
    insights.push({
      severity: totalRepeats >= 3 ? "error" : "warn",
      title: zh
        ? `存在 ${totalRepeats} 次重复工具调用（疑似循环重试）`
        : `${totalRepeats} repeated identical tool calls (potential loop)`,
      detail: topTools
        ? zh
          ? `重复集中在：${topTools}。建议检查工具返回信息是否足够明确，或补充防循环提示。`
          : `Repeated tools: ${topTools}. Verify tool error/state feedback is actionable to break retry loops.`
        : zh
          ? "相同入参被多次调用，建议检查工具幂等性与错误反馈。"
          : "Identical tool calls repeated in the same run; check tool feedback clarity.",
      action: firstRepeatAnchor
        ? {
            type: "jump-anchor",
            anchor: firstRepeatAnchor,
            label: zh ? "定位重复步骤" : "Jump to step",
          }
        : null,
    });
  }

  // 4. Truncated model response (max_tokens hit)
  let truncatedAnchor = "";
  let truncatedCount = 0;
  for (let rIdx = 0; rIdx < runs.length; rIdx += 1) {
    const calls = Array.isArray(runs[rIdx].calls) ? runs[rIdx].calls : [];
    for (let cIdx = 0; cIdx < calls.length; cIdx += 1) {
      const c = calls[cIdx];
      if (c?.response?.truncated || c?.response?.finishReason === "length") {
        truncatedCount += 1;
        if (!truncatedAnchor) truncatedAnchor = `step-run-${rIdx}-llm-${c.ordinal ?? cIdx}`;
      }
    }
  }
  if (truncatedCount > 0) {
    insights.push({
      severity: "error",
      title: zh
        ? `${truncatedCount} 次模型输出被 max_tokens 截断`
        : `${truncatedCount} model response(s) truncated by max_tokens`,
      detail: zh
        ? "模型达到输出上限被迫中断，可能导致工具参数 JSON 损坏或回答不完整。"
        : "Model hit output token cap (finishReason=length), risking malformed tool calls or incomplete answers.",
      action: truncatedAnchor
        ? {
            type: "jump-anchor",
            anchor: truncatedAnchor,
            label: zh ? "定位截断调用" : "Jump to call",
          }
        : null,
    });
  }

  // 5. Latency bottleneck split (LLM vs Tool)
  const totalDur = diag.totalDurationMs ?? indexItem?.durationMs ?? 0;
  const modelMs = diag.totalModelWorkMs ?? indexItem?.totalModelWorkMs ?? 0;
  const toolMs = runs.reduce(
    (sum, r) =>
      sum +
      (Array.isArray(r.tools)
        ? r.tools.reduce((ts, t) => ts + (Number(t?.durationMs) || 0), 0)
        : 0),
    0,
  );
  if (totalDur >= 15_000 && (modelMs > 0 || toolMs > 0)) {
    const toolShare = totalDur > 0 ? Math.round((toolMs / totalDur) * 100) : 0;
    const modelShare = totalDur > 0 ? Math.round((modelMs / totalDur) * 100) : 0;
    if (toolShare >= 45) {
      insights.push({
        severity: "info",
        title: zh
          ? `工具执行占主要耗时 (${toolShare}%)`
          : `Tool execution dominates latency (${toolShare}%)`,
        detail: zh
          ? `工具累计耗时约 ${(toolMs / 1000).toFixed(1)}s，模型耗时约 ${(modelMs / 1000).toFixed(1)}s，可打开瀑布图定位慢工具。`
          : `Tools took ~${(toolMs / 1000).toFixed(1)}s vs LLM ~${(modelMs / 1000).toFixed(1)}s; inspect the waterfall to pinpoint slow tools.`,
        action: { type: "tab-diag", label: zh ? "查看瀑布图" : "Open Waterfall" },
      });
    } else if (modelShare >= 80 && totalDur >= 25_000) {
      insights.push({
        severity: "info",
        title: zh
          ? `模型推理占总耗时 ${modelShare}%`
          : `LLM inference accounts for ${modelShare}% of total latency`,
        detail: zh
          ? `模型累计工作 ${(modelMs / 1000).toFixed(1)}s，可考虑降低 reasoning_effort、启用缓存或精简上下文。`
          : `Model work totaled ${(modelMs / 1000).toFixed(1)}s; consider tuning reasoning_effort, prompt caching, or context size.`,
        action: { type: "tab-diag", label: zh ? "查看瀑布图" : "Open Waterfall" },
      });
    }
  }

  // 6. Payload upload truncation / incomplete recording
  const truncatedFields = Number(meta.payloadStats?.truncatedFields || 0);
  const recordingComplete = runs.every((r) => r.recordingComplete !== false);
  if (truncatedFields > 0 || !recordingComplete) {
    insights.push({
      severity: "info",
      title: zh
        ? !recordingComplete
          ? "部分执行轮次录制不完整"
          : `上传体积超限，${truncatedFields} 个大字段已自动裁剪`
        : !recordingComplete
          ? "Recording incomplete for one or more runs"
          : `Upload size budget trimmed ${truncatedFields} large field(s)`,
      detail: zh
        ? truncatedFields > 0
          ? "大体积工具观测值在上传服务端时做了头尾保留截断（24 MB 预算内），不影响核心诊断指标。"
          : "部分底层 LLM 请求在录制时触发隐私扫描上限或未捕获请求体，可能导致 System Prompt / 工具定义缺失（扩展升级至 v0.99.69+ 后已支持字段级降级保留）。"
        : truncatedFields > 0
          ? "Oversized tool observations were head/tail-trimmed during upload to stay within the 24 MB cap."
          : "One or more raw LLM HTTP requests hit the recorder redaction scan limit or lacked captured request bodies, which can omit System Prompts / tool definitions (fixed with per-field fallback in extension v0.99.69+).",
      action: null,
    });
  }

  return insights;
}

/**
 * Redact secrets/tokens/cookies/Data URIs to build an offline eval case JSON compatible
 * with scripts/trajectory-eval-adapter.mjs & trajectory-offline-runner.bench.ts.
 */
function redactString(text) {
  if (typeof text !== "string" || !text) return text;
  return text
    .replace(
      /data:(image|audio|video|application)\/[a-zA-Z0-9.+_-]+;base64,[A-Za-z0-9+/=\s]{64,}/gu,
      "[REDACTED_DATA_URI]",
    )
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/giu, "$1[REDACTED_TOKEN]")
    .replace(
      /\b(sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/gu,
      "[REDACTED_SECRET]",
    )
    .replace(
      /(["']?(?:authorization|cookie|set-cookie|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret)["']?\s*[:=]\s*["'])([^"'\r\n]{4,})(["'])/giu,
      "$1[REDACTED]$3",
    )
    .replace(
      /(\b(?:authorization|cookie|set-cookie|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret)\s*[:=]\s*)([^\s"'\r\n,;}{]{6,})/giu,
      "$1[REDACTED]",
    );
}

function redactValue(value, depth = 0) {
  if (depth > 24 || value === null || value === undefined) return value;
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (
        /^(cookie|authorization|x-api-key|apiKey|password|secret|accessToken|refreshToken|token)$/iu.test(
          k,
        )
      ) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function buildEvalFixtureExport(doc, indexItem) {
  const sanitized = redactValue(doc);
  return {
    ...sanitized,
    evalExport: {
      exportedAt: new Date().toISOString(),
      sourceTrajectoryId: indexItem?.id || doc?.meta?.id || "",
      redacted: true,
      triageStatus: indexItem?.triageStatus || "untriaged",
      triageTags: Array.isArray(indexItem?.triageTags) ? indexItem.triageTags : [],
      triageNote: indexItem?.triageNote || "",
      runnerHint:
        "DUOFLOW_TRAJECTORY_INPUT=<this-file.json> pnpm --filter @duoflow/extension exec vitest run -c vitest.trajectory-offline.config.ts",
    },
  };
}

/**
 * Build comparison model between two loaded trajectories (A vs B).
 */
export function buildTrajectoryComparison(docA, itemA, docB, itemB) {
  const extractSummary = (doc, item) => {
    const diag = doc?.diagnostics || {};
    const runs = Array.isArray(doc?.runs) ? doc.runs : [];
    const totalTokens =
      diag.totalTokens ??
      item?.totalTokens ??
      runs.reduce((s, r) => s + Number(r?.metrics?.totalTokens || 0), 0);
    const peakInput = diag.peakInputTokens ?? item?.peakInputTokens ?? 0;
    const modelCalls = diag.modelCalls ?? item?.modelCalls ?? 0;
    const reconciledTools = reconcileToolCalls(doc);
    const effectiveTools = computeEffectiveToolCounts(doc, item);
    const toolCalls = effectiveTools.toolCalls;
    const toolFailures = effectiveTools.toolFailures;
    const durationMs =
      diag.totalDurationMs ??
      item?.durationMs ??
      runs.reduce((s, r) => s + Number(r?.durationMs || 0), 0);
    const modelWorkMs = diag.totalModelWorkMs ?? item?.totalModelWorkMs ?? 0;
    const cacheHit = diag.avgCacheHitRatio ?? item?.avgCacheHitRatio ?? null;
    const compactions = diag.compactionCount ?? item?.compactionCount ?? 0;
    const detectedRepeats = detectRepeatedToolCalls(runs);
    const repeats = detectedRepeats.hasTools
      ? detectedRepeats.total
      : (diag.repeatedToolCallCount ?? item?.repeatedToolCalls ?? 0);

    const toolCounts = new Map();
    for (const [name, agg] of reconciledTools.byName.entries()) {
      toolCounts.set(name, { calls: agg.calls, failures: agg.failures });
    }

    const promptEntries = Object.entries(doc?.contextDefinitions?.systemPrompts || {});
    const primaryPrompt = promptEntries.length
      ? extractSystemPromptEntry(promptEntries[0][0], promptEntries[0][1]).text
      : "";

    return {
      id: item?.id || doc?.meta?.id || "",
      title: doc?.meta?.title || item?.title || item?.id || "",
      model: doc?.meta?.provider?.model || item?.model || "—",
      version: doc?.meta?.extensionVersion || item?.extensionVersion || "—",
      origin: doc?.meta?.origin || item?.origin || "—",
      outcome: item?.outcome || runs[runs.length - 1]?.outcome || doc?.taskOutcome || "unknown",
      totalTokens,
      peakInput,
      modelCalls,
      toolCalls,
      toolFailures,
      durationMs,
      modelWorkMs,
      cacheHit,
      compactions,
      repeats,
      signals: Array.isArray(diag.signals) ? diag.signals : item?.signals || [],
      toolCounts,
      primaryPrompt,
    };
  };

  const a = extractSummary(docA, itemA);
  const b = extractSummary(docB, itemB);

  const allToolNames = [...new Set([...a.toolCounts.keys(), ...b.toolCounts.keys()])].sort();
  const toolRows = allToolNames.map((name) => {
    const ca = a.toolCounts.get(name) || { calls: 0, failures: 0 };
    const cb = b.toolCounts.get(name) || { calls: 0, failures: 0 };
    return { name, aCalls: ca.calls, aFail: ca.failures, bCalls: cb.calls, bFail: cb.failures };
  });

  const promptDiff =
    a.primaryPrompt && b.primaryPrompt ? computeLineDiff(a.primaryPrompt, b.primaryPrompt) : null;

  return { a, b, toolRows, promptDiff };
}

function serializedLength(val) {
  if (typeof val === "string") return val.length;
  try {
    return JSON.stringify(val)?.length ?? 0;
  } catch {
    return 0;
  }
}

function isSystemRole(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const role = typeof item.role === "string" ? item.role.toLowerCase() : "";
  return role === "system" || role === "developer";
}

/**
 * Resolve metadata and call position/usage for doc.latestRequestPayload.
 */
export function resolveLatestPayloadContext(doc) {
  const payload = doc?.latestRequestPayload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  if (!payload.body || typeof payload.body !== "object" || Array.isArray(payload.body)) {
    return null;
  }

  const runs = Array.isArray(doc?.runs) ? doc.runs.filter((r) => r && typeof r === "object") : [];
  let totalCalls = 0;
  let matchedCall = null;
  let matchedPosition = null;
  let matchedRunIndex = null;
  let lastNonGhostCall = null;
  let lastNonGhostRunIndex = null;

  for (let rIdx = 0; rIdx < runs.length; rIdx += 1) {
    const run = runs[rIdx];
    const calls = Array.isArray(run.calls) ? run.calls : [];
    for (let cIdx = 0; cIdx < calls.length; cIdx += 1) {
      const c = calls[cIdx];
      if (!c || typeof c !== "object" || isGhostModelCall(c)) continue;
      totalCalls += 1;
      lastNonGhostCall = c;
      lastNonGhostRunIndex = rIdx + 1;
      const sameRun = !payload.runId || run.runId === payload.runId;
      const sameReq = Boolean(payload.requestId && c.requestId === payload.requestId);
      const sameOrdinal =
        typeof payload.callOrdinal === "number" &&
        c.ordinal === payload.callOrdinal &&
        Boolean(payload.runId && run.runId === payload.runId);
      if (sameRun && (sameReq || sameOrdinal)) {
        matchedCall = c;
        matchedPosition = totalCalls;
        matchedRunIndex = rIdx + 1;
      }
    }
  }

  const effectiveCall = matchedCall ?? lastNonGhostCall;
  const usage = normalizeUsage(effectiveCall?.response?.usage || effectiveCall?.usage);

  return {
    payload,
    runId: payload.runId || "",
    requestId: payload.requestId || "",
    model: payload.model || effectiveCall?.model || doc?.meta?.provider?.model || "",
    providerEndpoint: payload.providerEndpoint || effectiveCall?.providerEndpoint || "",
    capturedAt: typeof payload.capturedAt === "number" ? payload.capturedAt : null,
    attempt: typeof payload.attempt === "number" ? payload.attempt : null,
    incomplete: payload.incomplete === true,
    callOrdinal: typeof payload.callOrdinal === "number" ? payload.callOrdinal : null,
    callPosition: matchedPosition ?? (totalCalls > 0 ? totalCalls : null),
    totalCalls,
    runIndex: matchedRunIndex ?? lastNonGhostRunIndex,
    totalRuns: runs.length,
    usage,
    systemPromptHash: payload.systemPromptHash || effectiveCall?.systemPromptHash || "",
    toolDefinitionsHash: payload.toolDefinitionsHash || effectiveCall?.toolDefinitionsHash || "",
  };
}

/**
 * Project doc.latestRequestPayload.body for UI display, hydrating $ref tools when shown
 * and cleanly hiding/extracting System Prompt & Tools across OpenAI Chat, OpenAI Responses,
 * Anthropic, and Gemini wire formats.
 */
export function projectLatestPayloadForDisplay(doc, options = {}) {
  const ctx = resolveLatestPayloadContext(doc);
  if (!ctx) return null;

  const hideSystem = options.hideSystem !== false;
  const hideTools = options.hideTools !== false;
  const rawBody = ctx.payload.body;
  const displayBody = { ...rawBody };

  // 1. Resolve & optionally hide Tools
  const rawTools = rawBody.tools;
  const isToolsRef =
    Boolean(rawTools) &&
    typeof rawTools === "object" &&
    !Array.isArray(rawTools) &&
    rawTools.$ref === "contextDefinitions.toolDefinitions";
  const toolHash =
    (isToolsRef && typeof rawTools.hash === "string" ? rawTools.hash : "") ||
    ctx.toolDefinitionsHash ||
    "";
  const defsToolsMap =
    doc?.contextDefinitions?.toolDefinitions || doc?.contextDefinitions?.toolSets;
  const rawDefEntry = toolHash && defsToolsMap ? defsToolsMap[toolHash] : null;
  const defEntry = rawDefEntry ? extractToolSetEntry(toolHash, rawDefEntry) : null;

  let resolvedTools = null;
  let toolsCount = 0;
  let toolsChars = 0;
  let toolsNames = [];
  if (isToolsRef) {
    resolvedTools = defEntry && Array.isArray(defEntry.tools) ? defEntry.tools : rawTools;
    toolsCount = defEntry?.count ?? (typeof rawTools.count === "number" ? rawTools.count : 0);
    toolsChars =
      defEntry?.chars ??
      (typeof rawTools.chars === "number" ? rawTools.chars : serializedLength(resolvedTools));
    toolsNames = defEntry?.names ?? [];
  } else if (Array.isArray(rawTools) && rawTools.length > 0) {
    resolvedTools = rawTools;
    const extracted = extractToolSetEntry(toolHash || "inline", rawTools);
    toolsCount = extracted.count;
    toolsChars = extracted.chars;
    toolsNames = extracted.names;
  }

  const hasTools = resolvedTools !== null && toolsCount > 0;
  if (hasTools || isToolsRef) {
    if (hideTools) {
      delete displayBody.tools;
    } else if (isToolsRef && defEntry && Array.isArray(defEntry.tools)) {
      displayBody.tools = defEntry.tools;
    }
  }

  // 2. Extract & optionally hide System Prompt across all LLM wire formats
  const extractedSystems = [];
  for (const key of ["instructions", "system", "systemInstruction", "system_instruction"]) {
    if (rawBody[key] !== undefined && rawBody[key] !== null && rawBody[key] !== "") {
      extractedSystems.push({
        source: key,
        chars: serializedLength(rawBody[key]),
        value: rawBody[key],
      });
      if (hideSystem) {
        delete displayBody[key];
      }
    }
  }

  let messageField = null;
  let totalMessages = 0;
  let visibleMessages = 0;
  if (Array.isArray(rawBody.messages)) {
    messageField = "messages";
    totalMessages = rawBody.messages.length;
    const filtered = [];
    for (let i = 0; i < rawBody.messages.length; i += 1) {
      const msg = rawBody.messages[i];
      if (isSystemRole(msg)) {
        extractedSystems.push({
          source: `messages[${i}] (${msg.role})`,
          role: String(msg.role),
          chars: serializedLength(msg),
          value: msg,
        });
        if (!hideSystem) filtered.push(msg);
      } else {
        filtered.push(msg);
      }
    }
    if (hideSystem) displayBody.messages = filtered;
    visibleMessages = hideSystem ? filtered.length : totalMessages;
  } else if (Array.isArray(rawBody.input)) {
    messageField = "input";
    totalMessages = rawBody.input.length;
    const filtered = [];
    for (let i = 0; i < rawBody.input.length; i += 1) {
      const item = rawBody.input[i];
      if (isSystemRole(item)) {
        extractedSystems.push({
          source: `input[${i}] (${item.role})`,
          role: String(item.role),
          chars: serializedLength(item),
          value: item,
        });
        if (!hideSystem) filtered.push(item);
      } else {
        filtered.push(item);
      }
    }
    if (hideSystem) displayBody.input = filtered;
    visibleMessages = hideSystem ? filtered.length : totalMessages;
  } else if (Array.isArray(rawBody.contents)) {
    messageField = "contents";
    totalMessages = rawBody.contents.length;
    visibleMessages = totalMessages;
  }

  const systemChars = extractedSystems.reduce((sum, item) => sum + item.chars, 0);

  return {
    context: ctx,
    hideSystem,
    hideTools,
    displayBody,
    messageField,
    totalMessages,
    visibleMessages,
    hiddenSystemMessages: Math.max(0, totalMessages - visibleMessages),
    systemSummary: {
      present: extractedSystems.length > 0,
      count: extractedSystems.length,
      chars: systemChars,
      hash: ctx.systemPromptHash,
      entries: extractedSystems,
    },
    toolsSummary: {
      present: hasTools,
      count: toolsCount,
      chars: toolsChars,
      hash: toolHash,
      names: toolsNames,
      tools: resolvedTools,
    },
  };
}

function getMessageTextTrimmed(m) {
  if (!m || typeof m !== "object") return "";
  if (typeof m.content === "string") return m.content.trim();
  if (m.content !== null && m.content !== undefined) {
    try {
      return JSON.stringify(m.content).trim();
    } catch {
      return String(m.content).trim();
    }
  }
  return "";
}

function getMessageReasoningTrimmed(m) {
  if (!m || typeof m !== "object") return "";
  if (typeof m.reasoning === "string") return m.reasoning.trim();
  return "";
}

function isRuntimeControlMessage(m, text) {
  if (m?.role !== "user") return false;
  if (m.userInput) return false;
  return /^<(?:wa_control|duoflow_control|agent_status)\b/i.test(text);
}

function extractRunAssistantDialogue(run) {
  const calls = Array.isArray(run?.calls)
    ? run.calls.filter((c) => c && typeof c === "object" && !isGhostModelCall(c))
    : [];
  const items = [];
  for (const call of calls) {
    const text = typeof call.response?.text === "string" ? call.response.text.trim() : "";
    const reasoning =
      typeof call.response?.reasoning === "string" ? call.response.reasoning.trim() : "";
    if (!text && !reasoning) continue;
    const ts = call.endedAt ?? call.startedAt ?? run.endedAt ?? run.startedAt;
    const usage = call.response?.usage || call.usage;
    items.push({
      role: "assistant",
      content: text,
      ...(reasoning ? { reasoning } : {}),
      ...(typeof ts === "number" && Number.isFinite(ts) ? { createdAt: ts } : {}),
      ...(usage && typeof usage === "object" ? { usage } : {}),
    });
  }
  const outcome = typeof run?.outcome === "string" ? run.outcome.trim() : "";
  if (items.length > 0) {
    if (outcome && outcome !== "completed" && outcome !== "unknown") {
      items[items.length - 1].runOutcome = outcome;
    }
    return items;
  }
  const errors = Array.isArray(run?.errors) ? run.errors : [];
  if (errors.length > 0) {
    const ts = run.endedAt ?? run.startedAt;
    items.push({
      role: "assistant",
      content: "",
      traceError: errors[0],
      ...(outcome && outcome !== "unknown" ? { runOutcome: outcome } : {}),
      ...(typeof ts === "number" && Number.isFinite(ts) ? { createdAt: ts } : {}),
    });
  }
  return items;
}

function attachRunsToDialogueTurns(turns, runs) {
  if (turns.length === 0 || runs.length === 0) return;
  for (const run of runs) {
    const runPrompt = typeof run.input?.prompt === "string" ? run.input.prompt.trim() : "";
    const runStartedAt =
      typeof run.startedAt === "number" && Number.isFinite(run.startedAt) ? run.startedAt : null;
    let targetTurn = null;
    if (runPrompt) {
      const promptMatches = turns.filter((tr) => tr.userPrompt && tr.userPrompt === runPrompt);
      if (promptMatches.length === 1) {
        targetTurn = promptMatches[0];
      } else if (promptMatches.length > 1) {
        if (runStartedAt !== null) {
          let bestDiff = Number.POSITIVE_INFINITY;
          for (const tr of promptMatches) {
            if (tr.startedAt === null) continue;
            const diff = Math.abs(runStartedAt - tr.startedAt);
            if (diff < bestDiff) {
              bestDiff = diff;
              targetTurn = tr;
            }
          }
        }
        if (!targetTurn) {
          targetTurn =
            promptMatches.find((tr) => tr.matchedRuns.length === 0) ||
            promptMatches[promptMatches.length - 1];
        }
      }
    }
    if (!targetTurn && runStartedAt !== null) {
      for (let tIdx = turns.length - 1; tIdx >= 0; tIdx -= 1) {
        const tr = turns[tIdx];
        if (tr.startedAt !== null && tr.startedAt <= runStartedAt + 2000) {
          targetTurn = tr;
          break;
        }
      }
    }
    if (!targetTurn) {
      targetTurn = turns.find((tr) => tr.matchedRuns.length === 0) || turns[turns.length - 1];
    }
    if (targetTurn) {
      targetTurn.matchedRuns.push(run);
    }
  }
}

/**
 * Filter a raw conversation message log down to human <-> agent dialogue:
 * - Keeps real user prompts (excludes runtime control envelopes).
 * - Excludes `tool` and `system` messages.
 * - Keeps every `assistant` message that contains reply text, reasoning,
 *   errors, or incomplete status (skipping empty tool-call-only shells).
 * - Falls back to `runs[].calls[].response` when `messages` is empty or when
 *   a turn has no persisted assistant dialogue (e.g. cancelled mid-stream).
 */
export function extractDialogueMessages(messages, runs = []) {
  const msgList = Array.isArray(messages) ? messages : [];
  const runList = Array.isArray(runs) ? runs.filter((r) => r && typeof r === "object") : [];

  if (msgList.length === 0) {
    if (runList.length === 0) return [];
    const fallbackResult = [];
    for (let rIdx = 0; rIdx < runList.length; rIdx += 1) {
      const run = runList[rIdx];
      const prompt = typeof run.input?.prompt === "string" ? run.input.prompt.trim() : "";
      if (prompt) {
        fallbackResult.push({
          m: {
            role: "user",
            content: prompt,
            ...(typeof run.startedAt === "number" && Number.isFinite(run.startedAt)
              ? { createdAt: run.startedAt }
              : {}),
          },
          i: -(rIdx * 1000 + 1),
          displayIndex: fallbackResult.length + 1,
        });
      }
      const assistantMsgs = extractRunAssistantDialogue(run);
      for (let aIdx = 0; aIdx < assistantMsgs.length; aIdx += 1) {
        fallbackResult.push({
          m: assistantMsgs[aIdx],
          i: -(rIdx * 1000 + aIdx + 2),
          displayIndex: fallbackResult.length + 1,
        });
      }
    }
    return fallbackResult;
  }

  const turns = [];
  let currentTurn = null;

  for (let i = 0; i < msgList.length; i += 1) {
    const m = msgList[i];
    if (!m || typeof m !== "object") continue;
    const text = getMessageTextTrimmed(m);
    if (m.role === "user") {
      if (isRuntimeControlMessage(m, text)) continue;
      const rawTs = m.createdAt ?? m.timestamp;
      currentTurn = {
        userItems: [{ m, i }],
        userPrompt: text,
        startedAt: typeof rawTs === "number" && Number.isFinite(rawTs) ? rawTs : null,
        assistantItems: [],
        matchedRuns: [],
      };
      turns.push(currentTurn);
      continue;
    }
    if (m.role === "assistant") {
      if (!currentTurn) {
        currentTurn = {
          userItems: [],
          userPrompt: "",
          startedAt: null,
          assistantItems: [],
          matchedRuns: [],
        };
        turns.push(currentTurn);
      }
      currentTurn.assistantItems.push({
        m,
        i,
        text,
        reasoning: getMessageReasoningTrimmed(m),
      });
    }
  }

  const hasDialogueContent = (item) =>
    Boolean(item.text || item.reasoning || item.m.traceError || item.m.incompleteReason);

  const needsRunFallback =
    runList.length > 0 &&
    turns.some((turn) => !turn.assistantItems.some((item) => hasDialogueContent(item)));
  if (needsRunFallback) {
    attachRunsToDialogueTurns(turns, runList);
  }

  const result = [];
  let syntheticSeq = 1;
  for (const turn of turns) {
    for (const item of turn.userItems) {
      result.push({ m: item.m, i: item.i, displayIndex: result.length + 1 });
    }
    const visibleAssistants = turn.assistantItems.filter(hasDialogueContent);
    if (visibleAssistants.length > 0) {
      for (const item of visibleAssistants) {
        result.push({ m: item.m, i: item.i, displayIndex: result.length + 1 });
      }
    } else if (turn.matchedRuns.length > 0) {
      for (const run of turn.matchedRuns) {
        for (const synthMsg of extractRunAssistantDialogue(run)) {
          result.push({
            m: synthMsg,
            i: -syntheticSeq++,
            displayIndex: result.length + 1,
          });
        }
      }
    }
  }
  return result;
}
