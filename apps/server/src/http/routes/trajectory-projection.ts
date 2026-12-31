import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { AppError, isNodeError } from "../../shared/errors.js";

const brotliCompressAsync = promisify(zlib.brotliCompress);

const BROTLI_CACHE_DIRNAME = ".cache";
const MAX_PARSED_CACHE_ENTRIES = 2;
const PARSED_CACHE_TTL_MS = 3 * 60_000;
const MAX_PROJECTED_RUN_BODY_CHARS = 16_000;

export type TrajectoryTimelineFilter = "all" | "conv" | "runs" | "errors";
export type TrajectorySectionName = "defs" | "payload" | "diagnostics";

export interface ProjectedToolMeta {
  name?: string;
  isError: boolean;
  status?: string;
  durationMs: number | null;
}

export type ProjectedTimelineEvent =
  | {
      kind: "msg";
      index: number;
      displayNumber: number;
      message: Record<string, unknown>;
    }
  | {
      kind: "run";
      runIdx: number;
      runId: string;
      run: Record<string, unknown>;
      runRecord?: Record<string, unknown>;
      asDrawer?: boolean;
      hasTurnPrompt?: boolean;
    }
  | {
      kind: "tcrec";
      index: number;
      record: Record<string, unknown>;
    }
  | {
      kind: "subagent";
      index: number;
      sub: Record<string, unknown>;
    };

export interface TrajectoryOverviewResult {
  ok: true;
  id: string;
  sizeBytes: number;
  projected: true;
  trajectory: Record<string, unknown>;
  sections: {
    messageCount: number;
    runCount: number;
    runRecordCount: number;
    toolCallRecordCount: number;
    failedToolCallRecordCount: number;
    subAgentRunCount: number;
    hasContextDefinitions: boolean;
    contextDefinitionsBytes: number;
    hasLatestRequestPayload: boolean;
    latestRequestPayloadBytes: number;
    rawBytes: number;
  };
  timelineCounts: Record<TrajectoryTimelineFilter, number>;
}

export interface TrajectoryEventsPageResult {
  ok: true;
  id: string;
  filter: TrajectoryTimelineFilter;
  offset: number;
  limit: number;
  total: number;
  hasMore: boolean;
  hasPrev: boolean;
  items: ProjectedTimelineEvent[];
  toolMetaById: Record<string, ProjectedToolMeta>;
}

export interface TrajectorySectionResult {
  ok: true;
  id: string;
  section: TrajectorySectionName;
  contextDefinitions?: unknown;
  latestRequestPayload?: unknown;
  runRecords?: Array<Record<string, unknown>>;
}

interface ParsedTrajectoryCacheEntry {
  filePath: string;
  sizeBytes: number;
  mtimeMs: number;
  cachedAt: number;
  doc: Record<string, unknown>;
  messages: Array<Record<string, unknown>>;
  runs: Array<Record<string, unknown>>;
  runRecords: Array<Record<string, unknown>>;
  runRecordsById: Map<string, Record<string, unknown>>;
  toolCallRecords: Array<Record<string, unknown>>;
  failedToolCallRecords: Array<Record<string, unknown>>;
  subAgentRuns: Array<Record<string, unknown>>;
  toolMetaLookup: Map<string, ProjectedToolMeta>;
  timelines: Partial<Record<TrajectoryTimelineFilter, ProjectedTimelineEvent[]>>;
}

const parsedTrajectoryCache = new Map<string, ParsedTrajectoryCacheEntry>();

export function invalidateParsedTrajectoryCache(filePath: string): void {
  parsedTrajectoryCache.delete(filePath);
}

export function trajectoryBrotliCachePath(trajectoriesDirPath: string, id: string): string {
  return path.join(trajectoriesDirPath, BROTLI_CACHE_DIRNAME, `${id}.json.br`);
}

export async function writeBrotliCacheFile(
  brPath: string,
  rawUtf8: string | Buffer,
): Promise<Buffer> {
  const buf = Buffer.isBuffer(rawUtf8) ? rawUtf8 : Buffer.from(rawUtf8, "utf8");
  const compressed = await brotliCompressAsync(buf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
  });
  const dir = path.dirname(brPath);
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${brPath}.tmp-${crypto.randomUUID()}`;
  try {
    await fs.promises.writeFile(tmpPath, compressed, { mode: 0o600 });
    await fs.promises.rename(tmpPath, brPath);
  } catch {
    await fs.promises.unlink(tmpPath).catch(() => undefined);
  }
  return compressed;
}

export async function removeBrotliCacheFile(
  trajectoriesDirPath: string,
  id: string,
): Promise<void> {
  await fs.promises
    .unlink(trajectoryBrotliCachePath(trajectoriesDirPath, id))
    .catch(() => undefined);
}

function parseJsonObjectString(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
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

function hasJsonOkFalse(raw: unknown): boolean {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return (raw as Record<string, unknown>).ok === false;
  }
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return false;
  const parsed = parseJsonObjectString(trimmed);
  if (parsed) return parsed.ok === false;
  return /^\{\s*"ok"\s*:\s*false(?:\s*[,}])/u.test(trimmed);
}

function makeScopedToolLookupKey(runId: string, id: string): string {
  return `${runId}\0${id}`;
}

function isToolRecordError(tc: Record<string, unknown>): boolean {
  const status = String(tc.status || "").toLowerCase();
  return (
    tc.ok === false ||
    status === "failed" ||
    status === "error" ||
    status === "uncertain" ||
    Boolean(tc.error) ||
    (Array.isArray(tc.errors) && tc.errors.length > 0) ||
    hasJsonOkFalse(tc.result) ||
    hasJsonOkFalse(tc.observation)
  );
}

function isToolMessageError(
  m: Record<string, unknown>,
  lookup: Map<string, ProjectedToolMeta>,
): boolean {
  if (m.role !== "tool") return false;
  const status = String(m.status || "").toLowerCase();
  const tr =
    m.toolResult && typeof m.toolResult === "object" && !Array.isArray(m.toolResult)
      ? (m.toolResult as Record<string, unknown>)
      : null;
  const trStatus = String(tr?.status || "").toLowerCase();
  if (
    status === "failed" ||
    status === "error" ||
    trStatus === "failed" ||
    trStatus === "error" ||
    trStatus === "uncertain" ||
    tr?.ok === false ||
    tr?.error ||
    hasJsonOkFalse(tr?.result) ||
    hasJsonOkFalse(m.content)
  ) {
    return true;
  }
  const meta = resolveToolMetaForMessage(m, lookup);
  return Boolean(meta?.isError);
}

function getToolKeysForMessage(m: Record<string, unknown>): string[] {
  const keys: string[] = [];
  const runId = typeof m.runId === "string" ? m.runId.trim() : "";
  const intId =
    Array.isArray(m.toolCallIds) && typeof m.toolCallIds[0] === "string"
      ? m.toolCallIds[0].trim()
      : "";
  const tr =
    m.toolResult && typeof m.toolResult === "object" && !Array.isArray(m.toolResult)
      ? (m.toolResult as Record<string, unknown>)
      : null;
  const extId = String(tr?.toolCallId || tr?.callId || m.toolCallId || "").trim();
  if (runId && intId) keys.push(makeScopedToolLookupKey(runId, intId));
  if (intId) keys.push(intId);
  if (runId && extId) keys.push(makeScopedToolLookupKey(runId, extId));
  if (extId) keys.push(extId);
  return keys;
}

function resolveToolMetaForMessage(
  m: Record<string, unknown>,
  lookup: Map<string, ProjectedToolMeta>,
): ProjectedToolMeta | undefined {
  for (const key of getToolKeysForMessage(m)) {
    const found = lookup.get(key);
    if (found) return found;
  }
  return undefined;
}

function buildToolMetaLookup(
  runs: Array<Record<string, unknown>>,
  toolCallRecords: Array<Record<string, unknown>>,
  messages: Array<Record<string, unknown>>,
): Map<string, ProjectedToolMeta> {
  const map = new Map<string, ProjectedToolMeta>();

  const register = (keys: string[], info: ProjectedToolMeta): void => {
    for (const key of keys) {
      if (!key) continue;
      const prev = map.get(key);
      if (!prev) {
        map.set(key, { ...info });
      } else {
        if (!prev.name && info.name) prev.name = info.name;
        if (info.isError) prev.isError = true;
        if (!prev.status && info.status) prev.status = info.status;
        if (prev.durationMs === null && info.durationMs !== null) prev.durationMs = info.durationMs;
      }
    }
  };

  for (const m of messages) {
    if (Array.isArray(m.toolCalls)) {
      for (const tc of m.toolCalls) {
        if (!tc || typeof tc !== "object" || Array.isArray(tc)) continue;
        const rec = tc as Record<string, unknown>;
        const id = String(rec.id || rec.callId || "").trim();
        const fn =
          rec.function && typeof rec.function === "object" && !Array.isArray(rec.function)
            ? (rec.function as Record<string, unknown>)
            : null;
        const name = String(rec.name || fn?.name || "").trim();
        if (id && name) {
          register([id], { name, isError: false, durationMs: null });
        }
      }
    }
  }

  for (const tc of toolCallRecords) {
    const runId = typeof tc.runId === "string" ? tc.runId.trim() : "";
    const intId = String(tc.id || tc.callId || "").trim();
    const extId = String(tc.idempotencyKey || "").trim();
    const name = String(tc.name || tc.toolName || "").trim();
    const status = typeof tc.status === "string" ? tc.status : undefined;
    const isError = isToolRecordError(tc);
    const createdAt = typeof tc.createdAt === "number" ? tc.createdAt : null;
    const updatedAt = typeof tc.updatedAt === "number" ? tc.updatedAt : null;
    const dur =
      typeof tc.durationMs === "number" && Number.isFinite(tc.durationMs)
        ? Math.round(tc.durationMs)
        : createdAt !== null && updatedAt !== null && updatedAt >= createdAt
          ? Math.round(updatedAt - createdAt)
          : null;
    const keys: string[] = [];
    if (runId && intId) keys.push(makeScopedToolLookupKey(runId, intId));
    if (intId) keys.push(intId);
    if (runId && extId) keys.push(makeScopedToolLookupKey(runId, extId));
    if (extId) keys.push(extId);
    register(keys, {
      ...(name ? { name } : {}),
      ...(status ? { status } : {}),
      isError,
      durationMs: dur,
    });
  }

  for (const run of runs) {
    const runId = typeof run.runId === "string" ? run.runId.trim() : "";
    const tools = Array.isArray(run.tools) ? run.tools : [];
    for (const rawTool of tools) {
      if (!rawTool || typeof rawTool !== "object" || Array.isArray(rawTool)) continue;
      const tc = rawTool as Record<string, unknown>;
      const intId = String(tc.callId || tc.id || "").trim();
      const extId = String(tc.idempotencyKey || tc.toolCallId || "").trim();
      const name = String(tc.name || tc.toolName || "").trim();
      const status = typeof tc.status === "string" ? tc.status : undefined;
      const isError = isToolRecordError(tc);
      const dur =
        typeof tc.durationMs === "number" && Number.isFinite(tc.durationMs)
          ? Math.round(tc.durationMs)
          : null;
      const keys: string[] = [];
      if (runId && intId) keys.push(makeScopedToolLookupKey(runId, intId));
      if (intId) keys.push(intId);
      if (runId && extId) keys.push(makeScopedToolLookupKey(runId, extId));
      if (extId) keys.push(`ext:${extId}`);
      register(keys, {
        ...(name ? { name } : {}),
        ...(status ? { status } : {}),
        isError,
        durationMs: dur,
      });
    }
  }

  for (const m of messages) {
    if (m.role !== "tool") continue;
    const tr =
      m.toolResult && typeof m.toolResult === "object" && !Array.isArray(m.toolResult)
        ? (m.toolResult as Record<string, unknown>)
        : null;
    const name = String(tr?.name || m.name || "").trim();
    const status = typeof tr?.status === "string" ? tr.status : undefined;
    const isError =
      String(m.status || "").toLowerCase() === "failed" ||
      String(m.status || "").toLowerCase() === "error" ||
      String(tr?.status || "").toLowerCase() === "failed" ||
      String(tr?.status || "").toLowerCase() === "error" ||
      String(tr?.status || "").toLowerCase() === "uncertain" ||
      tr?.ok === false ||
      Boolean(tr?.error) ||
      hasJsonOkFalse(tr?.result) ||
      hasJsonOkFalse(m.content);
    const dur =
      typeof tr?.durationMs === "number" && Number.isFinite(tr.durationMs)
        ? Math.round(tr.durationMs)
        : null;
    register(getToolKeysForMessage(m), {
      ...(name ? { name } : {}),
      ...(status ? { status } : {}),
      isError,
      durationMs: dur,
    });
  }

  return map;
}

function getMessageTextTrimmed(m: Record<string, unknown>): string {
  if (typeof m.content === "string") return m.content.trim();
  return "";
}

function isRuntimeControlMessage(m: Record<string, unknown>, text: string): boolean {
  if (m.kind === "system-notice" || m.kind === "steering" || m.kind === "compaction-summary") {
    return true;
  }
  if (m.contextSummary !== undefined) return true;
  if (
    /^\[(?:Auto-Steering|System Notice|Runtime|Compaction|Context Summary)\b/iu.test(text) ||
    /^<\s*(?:system|runtime)_notice\b/iu.test(text)
  ) {
    return true;
  }
  return false;
}

function buildDialogueTimeline(
  messages: Array<Record<string, unknown>>,
  runs: Array<Record<string, unknown>>,
): ProjectedTimelineEvent[] {
  if (messages.length === 0) {
    const fallback: ProjectedTimelineEvent[] = [];
    for (let rIdx = 0; rIdx < runs.length; rIdx += 1) {
      const run = runs[rIdx]!;
      const inputObj =
        run.input && typeof run.input === "object" && !Array.isArray(run.input)
          ? (run.input as Record<string, unknown>)
          : null;
      const prompt = typeof inputObj?.prompt === "string" ? inputObj.prompt.trim() : "";
      if (prompt) {
        fallback.push({
          kind: "msg",
          index: -(rIdx * 1000 + 1),
          displayNumber: fallback.length + 1,
          message: {
            role: "user",
            content: prompt,
            ...(typeof run.startedAt === "number" ? { createdAt: run.startedAt } : {}),
          },
        });
      }
      const outputObj =
        run.output && typeof run.output === "object" && !Array.isArray(run.output)
          ? (run.output as Record<string, unknown>)
          : null;
      const finalText =
        typeof run.finalResponse === "string"
          ? run.finalResponse.trim()
          : typeof outputObj?.text === "string"
            ? outputObj.text.trim()
            : "";
      if (finalText) {
        fallback.push({
          kind: "msg",
          index: -(rIdx * 1000 + 2),
          displayNumber: fallback.length + 1,
          message: {
            role: "assistant",
            content: finalText,
            ...(typeof run.endedAt === "number" ? { createdAt: run.endedAt } : {}),
          },
        });
      }
    }
    return fallback;
  }

  const out: ProjectedTimelineEvent[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]!;
    const role = String(m.role || "").toLowerCase();
    const text = getMessageTextTrimmed(m);
    if (role === "user") {
      if (isRuntimeControlMessage(m, text)) continue;
      out.push({ kind: "msg", index: i, displayNumber: out.length + 1, message: m });
    } else if (role === "assistant") {
      if (!text) continue;
      // Keep assistant messages with visible text (skip intermediate pure tool-call stubs).
      const hasToolCalls = Array.isArray(m.toolCalls) && m.toolCalls.length > 0;
      const nextMsg = messages[i + 1];
      if (hasToolCalls && nextMsg && String(nextMsg.role || "").toLowerCase() === "tool") {
        continue;
      }
      out.push({ kind: "msg", index: i, displayNumber: out.length + 1, message: m });
    }
  }
  return out;
}

function stripHeavyBodiesFromRun(run: Record<string, unknown>): Record<string, unknown> {
  const calls = Array.isArray(run.calls)
    ? run.calls.map((rawCall) => {
        if (!rawCall || typeof rawCall !== "object" || Array.isArray(rawCall)) return rawCall;
        const c = rawCall as Record<string, unknown>;
        const out: Record<string, unknown> = { ...c };
        for (const heavyKey of ["requestBody", "responseBody", "rawRequest", "rawResponse"]) {
          if (heavyKey in out && out[heavyKey] !== undefined) {
            const len =
              typeof out[heavyKey] === "string"
                ? (out[heavyKey] as string).length
                : JSON.stringify(out[heavyKey]).length;
            if (len > MAX_PROJECTED_RUN_BODY_CHARS) {
              out[heavyKey] = `[omitted ${len} chars in projected view — open Raw JSON to inspect]`;
            }
          }
        }
        return out;
      })
    : run.calls;
  return { ...run, ...(calls !== undefined ? { calls } : {}) };
}

function buildTimelineForFilter(
  entry: ParsedTrajectoryCacheEntry,
  filter: TrajectoryTimelineFilter,
): ProjectedTimelineEvent[] {
  const cached = entry.timelines[filter];
  if (cached) return cached;

  const { messages, runs, runRecordsById, failedToolCallRecords, subAgentRuns, toolMetaLookup } =
    entry;

  let result: ProjectedTimelineEvent[] = [];

  if (filter === "conv") {
    result = buildDialogueTimeline(messages, runs);
  } else if (filter === "runs") {
    result = runs.map((run, runIdx) => {
      const runId = typeof run.runId === "string" && run.runId ? run.runId : `run-${runIdx + 1}`;
      const runRecord = runRecordsById.get(runId);
      return {
        kind: "run" as const,
        runIdx,
        runId,
        run: stripHeavyBodiesFromRun(run),
        ...(runRecord ? { runRecord } : {}),
      };
    });
  } else if (filter === "all") {
    if (messages.length === 0) {
      result = buildTimelineForFilter(entry, "runs");
    } else {
      interface TurnBucket {
        userPrompt: string;
        startedAt: number | null;
        items: Array<{ m: Record<string, unknown>; i: number }>;
        runs: Array<{
          run: Record<string, unknown>;
          runIdx: number;
          runId: string;
          startedAt: number;
        }>;
      }
      const turns: TurnBucket[] = [];
      let currentTurn: TurnBucket | null = null;
      for (let i = 0; i < messages.length; i += 1) {
        const m = messages[i]!;
        if (m.role === "user" || !currentTurn) {
          const rawTs = m.createdAt ?? m.timestamp;
          currentTurn = {
            userPrompt: m.role === "user" && typeof m.content === "string" ? m.content.trim() : "",
            startedAt: typeof rawTs === "number" && Number.isFinite(rawTs) ? rawTs : null,
            items: [],
            runs: [],
          };
          turns.push(currentTurn);
        }
        currentTurn.items.push({ m, i });
      }

      for (let runIdx = 0; runIdx < runs.length; runIdx += 1) {
        const run = runs[runIdx]!;
        const runId = typeof run.runId === "string" && run.runId ? run.runId : `run-${runIdx + 1}`;
        const startedAt =
          typeof run.startedAt === "number" ? run.startedAt : Number.MAX_SAFE_INTEGER;
        const inputObj =
          run.input && typeof run.input === "object" && !Array.isArray(run.input)
            ? (run.input as Record<string, unknown>)
            : null;
        const runPrompt = typeof inputObj?.prompt === "string" ? inputObj.prompt.trim() : "";

        let targetTurn: TurnBucket | null = null;
        if (runPrompt) {
          const matches = turns.filter((tr) => tr.userPrompt && tr.userPrompt === runPrompt);
          if (matches.length === 1) {
            targetTurn = matches[0]!;
          } else if (matches.length > 1 && startedAt !== Number.MAX_SAFE_INTEGER) {
            let bestDiff = Number.POSITIVE_INFINITY;
            for (const tr of matches) {
              if (tr.startedAt === null) continue;
              const diff = Math.abs(startedAt - tr.startedAt);
              if (diff < bestDiff) {
                bestDiff = diff;
                targetTurn = tr;
              }
            }
            if (!targetTurn) targetTurn = matches[matches.length - 1]!;
          } else if (matches.length > 1) {
            targetTurn = matches[matches.length - 1]!;
          }
        }
        if (!targetTurn && startedAt !== Number.MAX_SAFE_INTEGER) {
          for (let tIdx = turns.length - 1; tIdx >= 0; tIdx -= 1) {
            const tr = turns[tIdx]!;
            if (tr.startedAt !== null && tr.startedAt <= startedAt + 2000) {
              targetTurn = tr;
              break;
            }
          }
        }
        if (!targetTurn && turns.length > 0) {
          targetTurn = turns[turns.length - 1]!;
        }
        if (targetTurn) {
          targetTurn.runs.push({ run, runIdx, runId, startedAt });
        }
      }

      const events: ProjectedTimelineEvent[] = [];
      for (const tr of turns) {
        const hasTurnPrompt = Boolean(tr.userPrompt);
        const isSimplePair =
          tr.items.length === 2 &&
          tr.items[0]?.m.role === "user" &&
          tr.items[1]?.m.role === "assistant" &&
          tr.runs.length > 0;

        if (isSimplePair) {
          const [u, a] = tr.items;
          events.push({ kind: "msg", index: u!.i, displayNumber: u!.i + 1, message: u!.m });
          for (const rc of tr.runs) {
            const runRecord = runRecordsById.get(rc.runId);
            events.push({
              kind: "run",
              runIdx: rc.runIdx,
              runId: rc.runId,
              run: stripHeavyBodiesFromRun(rc.run),
              ...(runRecord ? { runRecord } : {}),
              asDrawer: true,
              hasTurnPrompt,
            });
          }
          events.push({ kind: "msg", index: a!.i, displayNumber: a!.i + 1, message: a!.m });
        } else {
          for (const { m, i } of tr.items) {
            events.push({ kind: "msg", index: i, displayNumber: i + 1, message: m });
          }
          for (const rc of tr.runs) {
            const runRecord = runRecordsById.get(rc.runId);
            events.push({
              kind: "run",
              runIdx: rc.runIdx,
              runId: rc.runId,
              run: stripHeavyBodiesFromRun(rc.run),
              ...(runRecord ? { runRecord } : {}),
              asDrawer: true,
              hasTurnPrompt,
            });
          }
        }
      }
      result = events;
    }
  } else {
    // filter === "errors"
    const coveredToolKeys = new Set<string>();
    const coveredSubIds = new Set<string>();
    const errorRunEvents: ProjectedTimelineEvent[] = [];

    for (let runIdx = 0; runIdx < runs.length; runIdx += 1) {
      const run = runs[runIdx]!;
      const runId = typeof run.runId === "string" && run.runId ? run.runId : `run-${runIdx + 1}`;
      const runRecord = runRecordsById.get(runId);
      const runErrors = Array.isArray(run.errors) ? run.errors : [];
      const calls = Array.isArray(run.calls) ? run.calls : [];
      const tools = Array.isArray(run.tools) ? run.tools : [];
      const hasFailedCall = calls.some((raw) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
        const c = raw as Record<string, unknown>;
        return Boolean(c.error) || (typeof c.status === "number" && c.status >= 400);
      });
      const failedTools = tools.filter((raw) => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
        const tc = raw as Record<string, unknown>;
        const intId = String(tc.callId || tc.id || "").trim();
        const extId = String(tc.idempotencyKey || tc.toolCallId || "").trim();
        const lookupMeta =
          (runId && intId
            ? toolMetaLookup.get(makeScopedToolLookupKey(runId, intId))
            : undefined) ||
          (intId ? toolMetaLookup.get(intId) : undefined) ||
          (runId && extId
            ? toolMetaLookup.get(makeScopedToolLookupKey(runId, extId))
            : undefined) ||
          (extId ? toolMetaLookup.get(extId) : undefined);
        return isToolRecordError(tc) || Boolean(lookupMeta?.isError);
      });

      const isRunErr =
        ["failed", "aborted"].includes(String(run.outcome || "").toLowerCase()) ||
        runErrors.length > 0 ||
        Boolean(runRecord?.taskError) ||
        hasFailedCall ||
        failedTools.length > 0;

      if (isRunErr) {
        for (const raw of failedTools) {
          const tc = raw as Record<string, unknown>;
          const intId = String(tc.callId || tc.id || "").trim();
          const extId = String(tc.idempotencyKey || tc.toolCallId || "").trim();
          if (runId && intId) coveredToolKeys.add(makeScopedToolLookupKey(runId, intId));
          if (intId) coveredToolKeys.add(intId);
          if (runId && extId) coveredToolKeys.add(makeScopedToolLookupKey(runId, extId));
          if (extId) coveredToolKeys.add(`ext:${extId}`);
        }
        errorRunEvents.push({
          kind: "run",
          runIdx,
          runId,
          run: stripHeavyBodiesFromRun(run),
          ...(runRecord ? { runRecord } : {}),
        });
      }
    }

    const events: ProjectedTimelineEvent[] = [];
    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i]!;
      const toolErr = isToolMessageError(m, toolMetaLookup);
      if (
        m.traceError ||
        m.incompleteReason ||
        (Array.isArray(m.unexecutedToolCalls) && m.unexecutedToolCalls.length > 0) ||
        toolErr
      ) {
        if (toolErr) {
          for (const key of getToolKeysForMessage(m)) coveredToolKeys.add(key);
        }
        events.push({ kind: "msg", index: i, displayNumber: i + 1, message: m });
      }
    }

    const seenTc = new Set<string>();
    failedToolCallRecords.forEach((tc, idx) => {
      const runId = typeof tc.runId === "string" ? tc.runId.trim() : "";
      const intId = String(tc.id || tc.callId || "").trim();
      const extId = String(tc.idempotencyKey || "").trim();
      const keys: string[] = [];
      if (runId && intId) keys.push(makeScopedToolLookupKey(runId, intId));
      if (intId) keys.push(intId);
      if (runId && extId) keys.push(makeScopedToolLookupKey(runId, extId));
      if (extId) keys.push(`ext:${extId}`);
      if (keys.some((k) => coveredToolKeys.has(k) || seenTc.has(k))) return;
      for (const k of keys) seenTc.add(k);
      events.push({ kind: "tcrec", index: idx, record: tc });
    });

    subAgentRuns.forEach((sub, idx) => {
      const id = typeof sub.id === "string" ? sub.id : "";
      if (id && coveredSubIds.has(id)) return;
      if (sub.status === "failed" || sub.status === "error") {
        events.push({ kind: "subagent", index: idx, sub });
      }
    });

    events.push(...errorRunEvents);
    result = events;
  }

  entry.timelines[filter] = result;
  return result;
}

export async function loadParsedTrajectoryEntry(
  filePath: string,
): Promise<{ entry: ParsedTrajectoryCacheEntry; stat: fs.Stats }> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      throw new AppError(404, "TRAJECTORY_NOT_FOUND", "指定的运行轨迹不存在");
    }
    throw error;
  }

  const now = Date.now();
  const existing = parsedTrajectoryCache.get(filePath);
  if (
    existing &&
    existing.sizeBytes === stat.size &&
    existing.mtimeMs === stat.mtimeMs &&
    now - existing.cachedAt <= PARSED_CACHE_TTL_MS
  ) {
    // Refresh LRU order
    parsedTrajectoryCache.delete(filePath);
    existing.cachedAt = now;
    parsedTrajectoryCache.set(filePath, existing);
    return { entry: existing, stat };
  }

  let raw: string;
  try {
    raw = await fs.promises.readFile(filePath, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      throw new AppError(404, "TRAJECTORY_NOT_FOUND", "指定的运行轨迹不存在");
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppError(500, "TRAJECTORY_CORRUPTED", "保存的运行轨迹 JSON 已损坏");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AppError(500, "TRAJECTORY_CORRUPTED", "保存的运行轨迹 JSON 已损坏");
  }
  const doc = parsed as Record<string, unknown>;

  const rawConv =
    doc.conversation && typeof doc.conversation === "object" && !Array.isArray(doc.conversation)
      ? (doc.conversation as Record<string, unknown>)
      : null;
  const rawMessages = Array.isArray(doc.messages)
    ? doc.messages
    : Array.isArray(rawConv?.messages)
      ? rawConv.messages
      : [];
  const messages = rawMessages.filter((m): m is Record<string, unknown> =>
    Boolean(m && typeof m === "object" && !Array.isArray(m)),
  );
  const runs = Array.isArray(doc.runs)
    ? doc.runs.filter((r): r is Record<string, unknown> =>
        Boolean(r && typeof r === "object" && !Array.isArray(r)),
      )
    : [];
  const runRecords = Array.isArray(doc.runRecords)
    ? doc.runRecords.filter((r): r is Record<string, unknown> =>
        Boolean(r && typeof r === "object" && !Array.isArray(r)),
      )
    : [];
  const runRecordsById = new Map<string, Record<string, unknown>>();
  for (const rr of runRecords) {
    if (typeof rr.id === "string" && rr.id) runRecordsById.set(rr.id, rr);
  }
  const toolCallRecords = Array.isArray(doc.toolCallRecords)
    ? doc.toolCallRecords.filter((tc): tc is Record<string, unknown> =>
        Boolean(tc && typeof tc === "object" && !Array.isArray(tc)),
      )
    : [];
  const failedToolCallRecords = [...toolCallRecords].filter(isToolRecordError).sort((a, b) => {
    const ta = typeof a.createdAt === "number" ? a.createdAt : Number.MAX_SAFE_INTEGER;
    const tb = typeof b.createdAt === "number" ? b.createdAt : Number.MAX_SAFE_INTEGER;
    return ta - tb;
  });
  const subAgentRuns = Array.isArray(doc.subAgentRuns)
    ? doc.subAgentRuns.filter((s): s is Record<string, unknown> =>
        Boolean(s && typeof s === "object" && !Array.isArray(s)),
      )
    : [];
  const toolMetaLookup = buildToolMetaLookup(runs, toolCallRecords, messages);

  const entry: ParsedTrajectoryCacheEntry = {
    filePath,
    sizeBytes: stat.size,
    mtimeMs: stat.mtimeMs,
    cachedAt: now,
    doc,
    messages,
    runs,
    runRecords,
    runRecordsById,
    toolCallRecords,
    failedToolCallRecords,
    subAgentRuns,
    toolMetaLookup,
    timelines: {},
  };

  parsedTrajectoryCache.set(filePath, entry);
  while (parsedTrajectoryCache.size > MAX_PARSED_CACHE_ENTRIES) {
    const oldestKey = parsedTrajectoryCache.keys().next().value;
    if (oldestKey !== undefined) parsedTrajectoryCache.delete(oldestKey);
    else break;
  }

  return { entry, stat };
}

export function buildTrajectoryOverviewResponse(
  id: string,
  entry: ParsedTrajectoryCacheEntry,
): TrajectoryOverviewResult {
  const { doc, messages, runs, runRecords, toolCallRecords, failedToolCallRecords, subAgentRuns } =
    entry;

  const rawConv =
    doc.conversation && typeof doc.conversation === "object" && !Array.isArray(doc.conversation)
      ? (doc.conversation as Record<string, unknown>)
      : undefined;
  let conversationSummary: Record<string, unknown> | undefined;
  if (rawConv) {
    const { messages: _omittedMessages, ...rest } = rawConv;
    conversationSummary = rest;
  }

  const contextDefinitions = doc.contextDefinitions;
  const hasContextDefinitions = Boolean(
    contextDefinitions &&
      typeof contextDefinitions === "object" &&
      Object.keys(contextDefinitions as Record<string, unknown>).length > 0,
  );
  const contextDefinitionsBytes = hasContextDefinitions
    ? Buffer.byteLength(JSON.stringify(contextDefinitions), "utf8")
    : 0;

  const latestRequestPayload = doc.latestRequestPayload;
  const hasLatestRequestPayload = Boolean(
    latestRequestPayload && typeof latestRequestPayload === "object",
  );
  const latestRequestPayloadBytes = hasLatestRequestPayload
    ? Buffer.byteLength(JSON.stringify(latestRequestPayload), "utf8")
    : 0;

  const timelineCounts: Record<TrajectoryTimelineFilter, number> = {
    all: buildTimelineForFilter(entry, "all").length,
    conv: buildTimelineForFilter(entry, "conv").length,
    runs: buildTimelineForFilter(entry, "runs").length,
    errors: buildTimelineForFilter(entry, "errors").length,
  };

  const trajectory: Record<string, unknown> = {
    format: doc.format,
    version: doc.version,
    taskOutcome: doc.taskOutcome,
    meta: doc.meta,
    diagnostics: doc.diagnostics,
    ...(conversationSummary ? { conversation: conversationSummary } : {}),
    runs: runs.map(stripHeavyBodiesFromRun),
    ...(subAgentRuns.length > 0 ? { subAgentRuns } : {}),
    ...(Array.isArray(doc.artifacts) && doc.artifacts.length > 0
      ? { artifacts: doc.artifacts }
      : {}),
    ...(failedToolCallRecords.length > 0 ? { toolCallRecords: failedToolCallRecords } : {}),
  };

  return {
    ok: true,
    id,
    sizeBytes: entry.sizeBytes,
    projected: true,
    trajectory,
    sections: {
      messageCount: messages.length,
      runCount: runs.length,
      runRecordCount: runRecords.length,
      toolCallRecordCount: toolCallRecords.length,
      failedToolCallRecordCount: failedToolCallRecords.length,
      subAgentRunCount: subAgentRuns.length,
      hasContextDefinitions,
      contextDefinitionsBytes,
      hasLatestRequestPayload,
      latestRequestPayloadBytes,
      rawBytes: entry.sizeBytes,
    },
    timelineCounts,
  };
}

export function buildTrajectoryEventsPageResponse(
  id: string,
  entry: ParsedTrajectoryCacheEntry,
  opts: {
    filter: TrajectoryTimelineFilter;
    offset: number;
    limit: number;
    tail?: boolean;
  },
): TrajectoryEventsPageResult {
  const allEvents = buildTimelineForFilter(entry, opts.filter);
  const total = allEvents.length;
  const limit = Math.max(1, Math.min(100, Math.floor(opts.limit || 40)));
  const rawOffset = opts.tail
    ? Math.max(0, total - limit)
    : Math.max(0, Math.floor(opts.offset || 0));
  const offset = Math.min(rawOffset, total);
  const items = allEvents.slice(offset, offset + limit);

  const toolMetaById: Record<string, ProjectedToolMeta> = {};
  for (const ev of items) {
    if (ev.kind === "msg") {
      for (const key of getToolKeysForMessage(ev.message)) {
        const found = entry.toolMetaLookup.get(key);
        if (found) toolMetaById[key] = found;
      }
    } else if (ev.kind === "run") {
      const runId = ev.runId;
      const tools = Array.isArray(ev.run.tools) ? ev.run.tools : [];
      for (const rawTool of tools) {
        if (!rawTool || typeof rawTool !== "object" || Array.isArray(rawTool)) continue;
        const tc = rawTool as Record<string, unknown>;
        const intId = String(tc.callId || tc.id || "").trim();
        const extId = String(tc.idempotencyKey || tc.toolCallId || "").trim();
        for (const key of [
          runId && intId ? makeScopedToolLookupKey(runId, intId) : "",
          intId,
          runId && extId ? makeScopedToolLookupKey(runId, extId) : "",
          extId,
        ]) {
          if (!key) continue;
          const found = entry.toolMetaLookup.get(key);
          if (found) toolMetaById[key] = found;
        }
      }
    }
  }

  return {
    ok: true,
    id,
    filter: opts.filter,
    offset,
    limit,
    total,
    hasMore: offset + items.length < total,
    hasPrev: offset > 0,
    items,
    toolMetaById,
  };
}

export function buildTrajectorySectionResponse(
  id: string,
  entry: ParsedTrajectoryCacheEntry,
  section: TrajectorySectionName,
): TrajectorySectionResult {
  if (section === "defs") {
    return {
      ok: true,
      id,
      section,
      ...(entry.doc.contextDefinitions !== undefined
        ? { contextDefinitions: entry.doc.contextDefinitions }
        : {}),
    };
  }
  if (section === "payload") {
    return {
      ok: true,
      id,
      section,
      ...(entry.doc.latestRequestPayload !== undefined
        ? { latestRequestPayload: entry.doc.latestRequestPayload }
        : {}),
    };
  }
  return {
    ok: true,
    id,
    section: "diagnostics",
    runRecords: entry.runRecords,
  };
}
