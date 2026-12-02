#!/usr/bin/env node
/**
 * Tier-4 Mode A2: Strict Offline Recorded-World Replay Engine.
 *
 * Key integrity invariants:
 *   1. Pre-redacts ALL pinned `userTurns` and recorded `toolEvents` BEFORE sending anything to a model.
 *   2. Write/mutating tools require EXACT `(name, canonicalArgs)` match; NEVER borrow old observations
 *      for unrecorded indices/selectors and NEVER fabricate `ok: true` for unseen tools.
 *   3. Any divergence onto an unrecorded path returns `{ ok: false, unevaluable: true, code: "UNRECORDED_PATH" }`
 *      and marks the run's `evidenceGrade = "unevaluable_divergence"` (runStatus = "uncertain").
 *   4. Separates `runStatus` from DuoFlow's `taskOutcome` (`not_evaluated` unless an independent oracle ran).
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadLocalEvalEnv, readExtensionBuildMeta } from "./eval-env.mjs";
import {
  canonicalJson,
  countRepeatedNoOpPairs,
  loadTrajectory,
  redactTrajectoryText,
  redactTrajectoryValue,
} from "./trajectory-eval-adapter.mjs";

const READ_ONLY_TOOLS = new Set([
  "page_snapshot",
  "get_page_text",
  "take_screenshot",
  "read_console",
  "read_network",
  "list_tabs",
  "get_tab_info",
  "search_web",
]);

const READ_TARGET_KEYS = ["selector", "url", "query", "scope", "tabId", "frameId", "idx", "path"];

function readTargetsMatch(recordedArgs, requestedArgs) {
  const rec =
    recordedArgs && typeof recordedArgs === "object" && !Array.isArray(recordedArgs)
      ? recordedArgs
      : {};
  const req =
    requestedArgs && typeof requestedArgs === "object" && !Array.isArray(requestedArgs)
      ? requestedArgs
      : {};
  for (const key of READ_TARGET_KEYS) {
    if (canonicalJson(rec[key] ?? null) !== canonicalJson(req[key] ?? null)) {
      return false;
    }
  }
  return true;
}

function normalizeObsString(result) {
  const raw = typeof result === "string" ? result : JSON.stringify(result ?? null);
  return redactTrajectoryText(raw);
}

/**
 * Builds a strict, step-aware Recorded-World Tool Cache from a baseline trajectory's `toolEvents[]`.
 *
 * Matching hierarchy:
 *   1. Exact `(name, canonicalArgs)` among unused events (closest step index wins).
 *   2. Exact `(name, canonicalArgs)` among previously used read-only events (idempotent re-read).
 *   3. Read-only semantic fallback ONLY for read-only tools whose target keys overlap (never for writes!).
 *   4. Unmatched / unrecorded write or unknown tool -> explicit `UNRECORDED_PATH` (`unevaluable: true`).
 *
 * @param {Array<{ callId?: string; name: string; arguments: unknown; result: unknown; status?: string; errors?: unknown[] }>} toolEvents
 */
export function createRecordedWorldCache(toolEvents) {
  const entries = (toolEvents ?? []).map((ev, idx) => ({
    idx,
    name: ev.name,
    argsKey: canonicalJson(ev.arguments ?? {}),
    argsObj:
      ev.arguments && typeof ev.arguments === "object" && !Array.isArray(ev.arguments)
        ? ev.arguments
        : {},
    status: ev.status ?? "completed",
    result: redactTrajectoryValue(ev.result),
    observation: normalizeObsString(ev.result),
    errors: Array.isArray(ev.errors) ? ev.errors.map((e) => redactTrajectoryText(String(e))) : [],
    used: false,
  }));

  let cursor = 0;
  let exactHits = 0;
  let approxHits = 0;
  let unrecordedHits = 0;

  return {
    match(name, args) {
      const argsKey = canonicalJson(args ?? {});
      const isReadOnly = READ_ONLY_TOOLS.has(name);

      // 1. Exact unused match (prefer closest to current step cursor)
      const exactUnused = entries
        .filter((e) => !e.used && e.name === name && e.argsKey === argsKey)
        .sort((a, b) => Math.abs(a.idx - cursor) - Math.abs(b.idx - cursor))[0];
      if (exactUnused) {
        exactUnused.used = true;
        cursor = exactUnused.idx + 1;
        exactHits += 1;
        return {
          matched: true,
          unevaluable: false,
          matchType: "exact",
          status: exactUnused.status,
          observation: exactUnused.observation,
          errors: exactUnused.errors,
        };
      }

      // 2. Idempotent exact re-read for read-only tools
      if (isReadOnly) {
        const exactUsed = entries
          .filter((e) => e.name === name && e.argsKey === argsKey)
          .sort((a, b) => Math.abs(a.idx - cursor) - Math.abs(b.idx - cursor))[0];
        if (exactUsed) {
          exactHits += 1;
          return {
            matched: true,
            unevaluable: false,
            matchType: "exact-reread",
            status: exactUsed.status,
            observation: exactUsed.observation,
            errors: exactUsed.errors,
          };
        }

        // 3. Read-only approx fallback ONLY when target keys (selector/url/query/scope/idx/path) match!
        //    Never borrow old text for a different selector/URL/query!
        const readCandidate = entries
          .filter((e) => e.name === name && readTargetsMatch(e.argsObj, args))
          .sort((a, b) => Math.abs(a.idx - cursor) - Math.abs(b.idx - cursor))[0];
        if (readCandidate) {
          readCandidate.used = true;
          cursor = readCandidate.idx + 1;
          approxHits += 1;
          return {
            matched: true,
            unevaluable: false,
            matchType: "readonly-approx",
            status: readCandidate.status,
            observation: readCandidate.observation,
            errors: readCandidate.errors,
          };
        }
      }

      // 4. Write with unrecorded args OR unseen tool -> UNRECORDED_PATH (never fabricate ok:true!)
      unrecordedHits += 1;
      const reason = entries.some((e) => e.name === name)
        ? `Unrecorded arguments for '${name}' (${argsKey}): recorded world cannot determine real page side effect.`
        : `Unrecorded tool '${name}': not present in baseline recording; cannot evaluate offline.`;
      return {
        matched: false,
        unevaluable: true,
        matchType: "unrecorded",
        status: "error",
        observation: JSON.stringify({
          ok: false,
          unevaluable: true,
          code: "UNRECORDED_PATH",
          tool: name,
          message: reason,
        }),
        errors: ["UNRECORDED_PATH"],
      };
    },
    stats() {
      const evidenceGrade =
        unrecordedHits > 0
          ? "unevaluable_divergence"
          : approxHits > 0
            ? "recorded_world_approx"
            : "recorded_world_exact";
      return {
        totalRecorded: entries.length,
        exactHits,
        approxHits,
        unrecordedHits,
        evidenceGrade,
      };
    },
  };
}

function buildToolSchemas(toolEvents) {
  const names = new Set([
    "page_snapshot",
    "get_page_text",
    "click_element",
    "input_text",
    "select_option",
    "hover_element",
    "scroll",
    "press_key",
    "take_screenshot",
    ...toolEvents.map((e) => e.name),
  ]);
  return [...names].map((name) => ({
    type: "function",
    function: {
      name,
      description: `Recorded-world DuoFlow browser tool '${name}'.`,
      parameters: { type: "object", properties: {}, additionalProperties: true },
    },
  }));
}

async function callOpenAiCompatible({ baseUrl, model, apiKey, messages, tools }) {
  const res = await fetch(`${baseUrl.replace(/\/+$/u, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      tools,
      tool_choice: "auto",
      temperature: 0,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Provider HTTP ${res.status}: ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  const choice = data.choices?.[0];
  const msg = choice?.message ?? {};
  const usage = data.usage ?? null;
  return {
    content: typeof msg.content === "string" ? msg.content : "",
    toolCalls: Array.isArray(msg.tool_calls)
      ? msg.tool_calls.map((tc) => {
          let parsedArgs = {};
          try {
            parsedArgs =
              typeof tc.function?.arguments === "string"
                ? JSON.parse(tc.function.arguments)
                : (tc.function?.arguments ?? {});
          } catch {
            parsedArgs = { raw: tc.function?.arguments ?? "" };
          }
          return {
            id: tc.id ?? `call_${Math.random().toString(36).slice(2, 10)}`,
            name: tc.function?.name ?? "unknown",
            arguments: parsedArgs,
          };
        })
      : [],
    usage: usage
      ? {
          inputTokens: usage.prompt_tokens ?? usage.input_tokens ?? null,
          outputTokens: usage.completion_tokens ?? usage.output_tokens ?? null,
          cacheReadTokens:
            usage.prompt_tokens_details?.cached_tokens ?? usage.cache_read_input_tokens ?? null,
        }
      : null,
  };
}

/**
 * Replays a normalized baseline trajectory offline with pinned (pre-redacted) `userTurns[]`.
 * Note: For DuoFlow-version-attributable offline replay through real `runAgent`, use
 * `apps/extension/evals/trajectory-offline-runner.ts` (`pnpm eval:trajectory:replay:offline`).
 */
export async function replayTrajectoryOffline(baseline, options = {}) {
  const maxStepsPerUserTurn = options.maxStepsPerUserTurn ?? 12;
  const world = createRecordedWorldCache(baseline.toolEvents);
  const tools = buildToolSchemas(baseline.toolEvents);
  const startedAt = performance.now();

  // Pre-redact pinned userTurns BEFORE any model request so sensitive text never leaves the machine
  const sanitizedUserTurns = baseline.userTurns.map((u) => ({
    ...u,
    content: redactTrajectoryText(u.content),
  }));

  const messages = [
    {
      role: "system",
      content: [
        "You are DuoFlow, a browser automation agent operating inside a Recorded-World Offline Evaluation.",
        `Target origin: ${redactTrajectoryText(baseline.origin ?? "unknown")}.`,
        "Complete every user request accurately and concisely using the available browser tools.",
        "If a tool returns UNRECORDED_PATH, do NOT pretend the action succeeded; stop and report that the path was unrecorded.",
      ].join("\n"),
    },
  ];

  const assistantTurns = [];
  const toolEvents = [];
  let modelCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let hasUsage = false;
  let hasCacheUsage = false;
  let hitStepLimit = false;

  const responder =
    options.responder ??
    (options.dryRun
      ? (() => {
          let toolCursor = 0;
          return async () => {
            if (toolCursor < baseline.toolEvents.length) {
              const ev = baseline.toolEvents[toolCursor++];
              return {
                content: "",
                toolCalls: [
                  {
                    id: `dry_${toolCursor}`,
                    name: ev.name,
                    arguments: redactTrajectoryValue(ev.arguments ?? {}),
                  },
                ],
                usage: { inputTokens: 1200, outputTokens: 60, cacheReadTokens: 800 },
              };
            }
            const lastAssistant = baseline.assistantTurns.at(-1)?.content ?? "Dry-run completed.";
            return {
              content: redactTrajectoryText(lastAssistant),
              toolCalls: [],
              usage: { inputTokens: 1400, outputTokens: 80, cacheReadTokens: 1100 },
            };
          };
        })()
      : async (req) =>
          callOpenAiCompatible({
            baseUrl: options.baseUrl,
            model: options.model,
            apiKey: options.apiKey,
            messages: req.messages,
            tools: req.tools,
          }));

  for (const userTurn of sanitizedUserTurns) {
    messages.push({ role: "user", content: userTurn.content });

    let turnDone = false;
    for (let step = 0; step < maxStepsPerUserTurn; step += 1) {
      modelCalls += 1;
      const reply = await responder({ messages: structuredClone(messages), tools, userTurn, step });
      if (reply.usage) {
        if (typeof reply.usage.inputTokens === "number") {
          inputTokens += reply.usage.inputTokens;
          hasUsage = true;
        }
        if (typeof reply.usage.outputTokens === "number") {
          outputTokens += reply.usage.outputTokens;
          hasUsage = true;
        }
        if (typeof reply.usage.cacheReadTokens === "number") {
          cacheReadTokens += reply.usage.cacheReadTokens;
          hasCacheUsage = true;
        }
      }

      assistantTurns.push({
        index: assistantTurns.length,
        content: redactTrajectoryText(reply.content ?? ""),
        reasoning: "",
        toolCalls: reply.toolCalls ?? [],
        createdAt: Date.now(),
      });

      if (!reply.toolCalls || reply.toolCalls.length === 0) {
        messages.push({ role: "assistant", content: redactTrajectoryText(reply.content ?? "") });
        turnDone = true;
        break;
      }

      messages.push({
        role: "assistant",
        content: redactTrajectoryText(reply.content ?? "") || null,
        tool_calls: reply.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
        })),
      });

      for (const tc of reply.toolCalls) {
        const hit = world.match(tc.name, tc.arguments);
        toolEvents.push({
          callId: tc.id,
          name: tc.name,
          arguments: redactTrajectoryValue(tc.arguments ?? {}),
          result: hit.observation,
          status: hit.status,
          durationMs: 0,
          errors: hit.errors,
          matchType: hit.matchType,
          unevaluable: hit.unevaluable,
        });
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: hit.observation,
        });
      }
    }
    if (!turnDone) hitStepLimit = true;
  }

  const durationMs = Math.round(performance.now() - startedAt);
  const worldStats = world.stats();
  const toolErrors = toolEvents.filter(
    (t) => t.status === "error" || t.status === "failed" || (t.errors?.length ?? 0) > 0,
  ).length;
  const runStatus =
    worldStats.unrecordedHits > 0
      ? "uncertain"
      : hitStepLimit
        ? "turn-limit"
        : assistantTurns.length > 0
          ? "completed"
          : "failed";
  const buildMeta = readExtensionBuildMeta({ fallbackVersion: options.extensionVersion });

  return {
    schemaVersion: 1,
    kind: "duoflow-normalized-trajectory",
    id: baseline.id,
    sourceFormat: baseline.sourceFormat,
    title: baseline.title,
    origin: baseline.origin,
    replayMode: "offline",
    extensionVersion: options.extensionVersion ?? buildMeta.extensionVersion,
    buildId: options.buildId ?? buildMeta.buildId,
    model: options.model ?? (options.dryRun ? "dry-run" : null),
    userTurns: sanitizedUserTurns,
    assistantTurns,
    toolEvents,
    telemetry: {
      runStatus,
      taskOutcome: "not_evaluated",
      durationMs,
      modelWorkMs: durationMs,
      modelCalls,
      toolCalls: toolEvents.length,
      toolErrors,
      toolErrorRate:
        toolEvents.length > 0 ? Math.round((toolErrors / toolEvents.length) * 10000) / 10000 : 0,
      repeatedNoOpPairs: countRepeatedNoOpPairs(toolEvents),
      inputTokens: hasUsage ? inputTokens : null,
      outputTokens: hasUsage ? outputTokens : null,
      cacheReadTokens: hasCacheUsage ? cacheReadTokens : null,
      totalTokens: hasUsage ? inputTokens + outputTokens : null,
      promptCacheHitRate:
        hasUsage && inputTokens > 0 && hasCacheUsage
          ? Math.round((cacheReadTokens / inputTokens) * 10000) / 10000
          : null,
    },
    metadata: {
      ...baseline.metadata,
      replayEngine: options.replayEngine ?? "offline-recorded-world-strict",
      preRedacted: true,
      evidenceGrade: worldStats.evidenceGrade,
      worldCacheStats: worldStats,
    },
  };
}

async function runCli() {
  loadLocalEvalEnv();
  const args = process.argv.slice(2);
  let inputPath = "";
  let outPath = "";
  let dryRun = false;
  let extensionVersion;

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--input" && args[i + 1]) inputPath = args[++i];
    else if (a === "--out" && args[i + 1]) outPath = args[++i];
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--extension-version" && args[i + 1]) extensionVersion = args[++i];
  }

  if (!inputPath || !outPath) {
    console.error(
      "Usage: node scripts/trajectory-replay-offline.mjs --input <baseline.json> --out <candidate.json> [--dry-run]",
    );
    process.exit(2);
  }

  const baseUrl = process.env.DUOFLOW_EVAL_BASE_URL?.trim();
  const model = process.env.DUOFLOW_EVAL_MODEL?.trim();
  const apiKey = process.env.DUOFLOW_EVAL_API_KEY?.trim();

  if (!dryRun && (!baseUrl || !model || !apiKey)) {
    console.error(
      "Missing DUOFLOW_EVAL_BASE_URL / DUOFLOW_EVAL_MODEL / DUOFLOW_EVAL_API_KEY (or pass --dry-run).",
    );
    process.exit(2);
  }

  const baseline = await loadTrajectory(inputPath);
  const candidate = await replayTrajectoryOffline(baseline, {
    baseUrl,
    model,
    apiKey,
    dryRun,
    extensionVersion,
  });

  const absOut = resolve(outPath);
  await mkdir(dirname(absOut), { recursive: true });
  await writeFile(absOut, `${JSON.stringify(candidate, null, 2)}\n`, "utf8");

  console.log(
    `Offline replay complete: ${candidate.id} -> ${absOut} (runStatus=${candidate.telemetry.runStatus}, grade=${candidate.metadata.evidenceGrade}, calls=${candidate.telemetry.modelCalls}, tools=${candidate.telemetry.toolCalls}, unrecorded=${candidate.metadata.worldCacheStats.unrecordedHits})`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
