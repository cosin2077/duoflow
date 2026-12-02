#!/usr/bin/env node
/**
 * Tier-4 Mode A2: Offline Recorded-World Replay Engine.
 *
 * Replays pinned `userTurns` from a production DuoFlow trajectory against a
 * Recorded-World Tool Cache built from the baseline's `toolEvents`, allowing a
 * Candidate model / system-prompt / tool-policy to make new decisions with
 * ZERO external network side effects.
 *
 * Usage:
 *   node scripts/trajectory-replay-offline.mjs \
 *     --input .eval-trajectories/prod-case-1.json \
 *     --out .eval-trajectories/prod-case-1.candidate.json \
 *     [--system-prompt-file ./prompt.txt] \
 *     [--max-turns 12]
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalJson,
  countRepeatedNoOpPairs,
  loadTrajectory,
  redactTrajectoryText,
} from "./trajectory-eval-adapter.mjs";

const DEFAULT_OFFLINE_TOOLS = [
  {
    type: "function",
    function: {
      name: "page_snapshot",
      description: "Capture interactive DOM elements on the current page.",
      parameters: { type: "object", properties: { viewportOnly: { type: "boolean" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "get_page_text",
      description: "Read readable text from the current page or a selector.",
      parameters: {
        type: "object",
        properties: {
          scope: { type: "string" },
          selector: { type: "string" },
          maxChars: { type: "integer" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "click_element",
      description: "Click an indexed element from page_snapshot.",
      parameters: { type: "object", properties: { idx: { type: "integer" } }, required: ["idx"] },
    },
  },
  {
    type: "function",
    function: {
      name: "input_text",
      description: "Type text into an indexed input element.",
      parameters: {
        type: "object",
        properties: { idx: { type: "integer" }, text: { type: "string" } },
        required: ["idx", "text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "select_option",
      description: "Select an option in an indexed select element.",
      parameters: {
        type: "object",
        properties: { idx: { type: "integer" }, value: { type: "string" } },
        required: ["idx", "value"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "scroll",
      description: "Scroll the page or a scrollable container.",
      parameters: { type: "object", properties: { direction: { type: "string" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "take_screenshot",
      description: "Capture a screenshot of the current viewport.",
      parameters: { type: "object", properties: {} },
    },
  },
];

/**
 * Builds a deterministic Recorded-World Tool Cache from a baseline trajectory's toolEvents.
 * Guarantees zero external network calls or real-site mutations.
 * @param {Array<{ name: string; arguments: unknown; result: unknown; status: string; durationMs?: number | null; errors?: unknown[] }>} toolEvents
 */
export function createRecordedWorldCache(toolEvents) {
  const entries = toolEvents.map((ev, idx) => ({
    idx,
    name: ev.name,
    argsKey: canonicalJson(ev.arguments ?? {}),
    arguments: ev.arguments ?? {},
    result: ev.result,
    status: ev.status ?? "completed",
    durationMs: ev.durationMs ?? 50,
    errors: Array.isArray(ev.errors) ? ev.errors : [],
    usedCount: 0,
  }));

  function argOverlapScore(a, b) {
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return 0;
    const keysA = Object.keys(a);
    let score = 0;
    for (const k of keysA) {
      if (k in b) {
        score += canonicalJson(a[k]) === canonicalJson(b[k]) ? 2 : 1;
      }
    }
    return score;
  }

  return {
    /**
     * Resolves a tool call against recorded world observations.
     * @param {string} name
     * @param {unknown} args
     */
    resolve(name, args) {
      const argsKey = canonicalJson(args ?? {});
      const sameName = entries.filter((e) => e.name === name);

      // 1. Exact match (prefer unused entry first)
      const exactUnused = sameName.find((e) => e.argsKey === argsKey && e.usedCount === 0);
      if (exactUnused) {
        exactUnused.usedCount += 1;
        return { matchType: "exact", entry: exactUnused };
      }
      const exactAny = sameName.find((e) => e.argsKey === argsKey);
      if (exactAny) {
        exactAny.usedCount += 1;
        return { matchType: "exact-repeat", entry: exactAny };
      }

      // 2. Semantic fallback among same tool name
      if (sameName.length > 0) {
        const ranked = [...sameName].sort((a, b) => {
          const unusedDelta = (a.usedCount === 0 ? 1 : 0) - (b.usedCount === 0 ? 1 : 0);
          if (unusedDelta !== 0) return -unusedDelta;
          return argOverlapScore(b.arguments, args) - argOverlapScore(a.arguments, args);
        });
        const best = ranked[0];
        best.usedCount += 1;
        return { matchType: "semantic-fallback", entry: best };
      }

      // 3. Unseen tool call in offline world
      return {
        matchType: "synthesized",
        entry: {
          name,
          arguments: args ?? {},
          status: "completed",
          durationMs: 10,
          errors: [],
          result: JSON.stringify({
            ok: true,
            simulated: true,
            note: `Offline recorded world has no prior observation for tool '${name}'.`,
          }),
        },
      };
    },
    stats() {
      return {
        totalRecorded: entries.length,
        replayedRecorded: entries.filter((e) => e.usedCount > 0).length,
      };
    },
  };
}

function buildToolSchemasForTrajectory(trajectory) {
  const byName = new Map(DEFAULT_OFFLINE_TOOLS.map((t) => [t.function.name, t]));
  for (const ev of trajectory.toolEvents ?? []) {
    if (!byName.has(ev.name)) {
      byName.set(ev.name, {
        type: "function",
        function: {
          name: ev.name,
          description: `Recorded DuoFlow tool '${ev.name}'.`,
          parameters: { type: "object", properties: {} },
        },
      });
    }
  }
  return [...byName.values()];
}

/**
 * Calls an OpenAI-compatible `/chat/completions` endpoint (non-streaming for deterministic replay).
 */
export function createOpenAiChatCaller({ baseUrl, model, apiKey }) {
  const endpoint = `${baseUrl.replace(/\/+$/u, "")}/chat/completions`;
  return async ({ messages, tools }) => {
    const started = performance.now();
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        ...(tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
        temperature: 0,
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Provider HTTP ${res.status}: ${body.slice(0, 300)}`);
    }
    const json = await res.json();
    const msg = json.choices?.[0]?.message ?? {};
    const toolCalls = Array.isArray(msg.tool_calls)
      ? msg.tool_calls.map((tc) => {
          let parsedArgs = {};
          try {
            parsedArgs =
              typeof tc.function?.arguments === "string"
                ? JSON.parse(tc.function.arguments)
                : (tc.function?.arguments ?? {});
          } catch {
            parsedArgs = { raw: tc.function?.arguments };
          }
          return {
            id: tc.id ?? `call_${crypto.randomUUID().slice(0, 8)}`,
            name: tc.function?.name ?? "unknown",
            arguments: parsedArgs,
          };
        })
      : [];
    const usage = json.usage ?? {};
    return {
      content: typeof msg.content === "string" ? msg.content : "",
      reasoning: typeof msg.reasoning_content === "string" ? msg.reasoning_content : "",
      toolCalls,
      durationMs: Math.round(performance.now() - started),
      usage: {
        inputTokens: usage.prompt_tokens ?? null,
        outputTokens: usage.completion_tokens ?? null,
        cacheReadTokens:
          usage.prompt_tokens_details?.cached_tokens ?? usage.cache_read_input_tokens ?? null,
        totalTokens: usage.total_tokens ?? null,
      },
    };
  };
}

/**
 * Replays a NormalizedTrajectory's pinned `userTurns` in Offline Recorded-World mode.
 * @param {import("./trajectory-eval-adapter.mjs").NormalizedTrajectory} baseline
 * @param {{
 *   callModel: (input: { messages: Array<Record<string, unknown>>; tools: Array<Record<string, unknown>> }) => Promise<{ content: string; reasoning?: string; toolCalls: Array<{ id: string; name: string; arguments: unknown }>; durationMs?: number; usage?: { inputTokens?: number | null; outputTokens?: number | null; cacheReadTokens?: number | null; totalTokens?: number | null } }>;
 *   modelName?: string | null;
 *   extensionVersion?: string | null;
 *   systemPrompt?: string;
 *   maxTurnsPerUser?: number;
 * }} options
 */
export async function replayTrajectoryOffline(baseline, options) {
  const {
    callModel,
    modelName = null,
    extensionVersion = null,
    systemPrompt = `You are DuoFlow browser assistant operating on ${baseline.origin ?? "the active browser tab"}. Complete the user's request accurately and concisely using available tools when needed.`,
    maxTurnsPerUser = 10,
  } = options;

  const world = createRecordedWorldCache(baseline.toolEvents ?? []);
  const tools = baseline.toolEvents?.length > 0 ? buildToolSchemasForTrajectory(baseline) : [];
  const messages = [{ role: "system", content: systemPrompt }];

  const assistantTurns = [];
  const toolEvents = [];
  const matchTypes = { exact: 0, "exact-repeat": 0, "semantic-fallback": 0, synthesized: 0 };

  let totalModelWorkMs = 0;
  let modelCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let hasInputUsage = false;
  let hasOutputUsage = false;
  let hasCacheUsage = false;
  let taskOutcome = "completed";

  const startedAt = performance.now();

  for (const userTurn of baseline.userTurns) {
    messages.push({ role: "user", content: userTurn.content });
    let turnsThisUser = 0;

    while (turnsThisUser < maxTurnsPerUser) {
      turnsThisUser += 1;
      modelCalls += 1;
      const resp = await callModel({ messages, tools });
      totalModelWorkMs += resp.durationMs ?? 0;

      if (typeof resp.usage?.inputTokens === "number") {
        inputTokens += resp.usage.inputTokens;
        hasInputUsage = true;
      }
      if (typeof resp.usage?.outputTokens === "number") {
        outputTokens += resp.usage.outputTokens;
        hasOutputUsage = true;
      }
      if (typeof resp.usage?.cacheReadTokens === "number") {
        cacheReadTokens += resp.usage.cacheReadTokens;
        hasCacheUsage = true;
      }

      assistantTurns.push({
        index: assistantTurns.length,
        content: resp.content,
        reasoning: resp.reasoning ?? "",
        toolCalls: resp.toolCalls,
        createdAt: new Date().toISOString(),
      });

      if (resp.toolCalls.length === 0) {
        messages.push({ role: "assistant", content: resp.content });
        break;
      }

      messages.push({
        role: "assistant",
        content: resp.content || null,
        tool_calls: resp.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments ?? {}),
          },
        })),
      });

      for (const tc of resp.toolCalls) {
        const resolved = world.resolve(tc.name, tc.arguments);
        matchTypes[resolved.matchType] = (matchTypes[resolved.matchType] ?? 0) + 1;
        const obsStr =
          typeof resolved.entry.result === "string"
            ? resolved.entry.result
            : JSON.stringify(resolved.entry.result ?? {});
        toolEvents.push({
          callId: tc.id,
          name: tc.name,
          arguments: tc.arguments,
          result: redactTrajectoryText(obsStr),
          status: resolved.entry.status ?? "completed",
          durationMs: resolved.entry.durationMs ?? 10,
          errors: resolved.entry.errors ?? [],
        });
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: obsStr,
        });
      }

      if (turnsThisUser >= maxTurnsPerUser) {
        taskOutcome = "turn-limit";
      }
    }
  }

  const durationMs = Math.round(performance.now() - startedAt);
  const toolErrors = toolEvents.filter(
    (t) => t.status === "error" || t.status === "failed" || t.errors.length > 0,
  ).length;
  const toolErrorRate =
    toolEvents.length > 0 ? Math.round((toolErrors / toolEvents.length) * 10000) / 10000 : 0;

  return {
    schemaVersion: 1,
    kind: "duoflow-normalized-trajectory",
    id: baseline.id,
    sourceFormat: baseline.sourceFormat,
    title: baseline.title,
    origin: baseline.origin,
    replayMode: "offline",
    extensionVersion,
    model: modelName,
    userTurns: baseline.userTurns,
    assistantTurns,
    toolEvents,
    telemetry: {
      taskOutcome,
      durationMs,
      modelWorkMs: totalModelWorkMs,
      modelCalls,
      toolCalls: toolEvents.length,
      toolErrors,
      toolErrorRate,
      repeatedNoOpPairs: countRepeatedNoOpPairs(toolEvents),
      inputTokens: hasInputUsage ? inputTokens : null,
      outputTokens: hasOutputUsage ? outputTokens : null,
      cacheReadTokens: hasCacheUsage ? cacheReadTokens : null,
      totalTokens: hasInputUsage && hasOutputUsage ? inputTokens + outputTokens : null,
      promptCacheHitRate:
        hasInputUsage && inputTokens > 0 && hasCacheUsage
          ? Math.round((cacheReadTokens / inputTokens) * 10000) / 10000
          : null,
    },
    metadata: {
      ...baseline.metadata,
      replayEngine: "offline-recorded-world",
      worldMatchStats: matchTypes,
      worldCoverage: world.stats(),
    },
  };
}

async function runCli() {
  const args = process.argv.slice(2);
  let inputPath = "";
  let outPath = "";
  let systemPromptFile = "";
  let maxTurnsPerUser = 10;

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--input" && args[i + 1]) inputPath = args[++i];
    else if (args[i] === "--out" && args[i + 1]) outPath = args[++i];
    else if (args[i] === "--system-prompt-file" && args[i + 1]) systemPromptFile = args[++i];
    else if (args[i] === "--max-turns" && args[i + 1]) maxTurnsPerUser = Number(args[++i]) || 10;
  }

  if (!inputPath || !outPath) {
    console.error(
      "Usage: node scripts/trajectory-replay-offline.mjs --input <baseline.json|dir> --out <candidate.json> [--system-prompt-file <file>] [--max-turns 10]",
    );
    process.exit(2);
  }

  const baseUrl = process.env.DUOFLOW_EVAL_BASE_URL?.trim();
  const model = process.env.DUOFLOW_EVAL_MODEL?.trim();
  const apiKey = process.env.DUOFLOW_EVAL_API_KEY?.trim();
  if (!baseUrl || !model || !apiKey) {
    console.error(
      "Set DUOFLOW_EVAL_BASE_URL, DUOFLOW_EVAL_MODEL, and DUOFLOW_EVAL_API_KEY in your shell or untracked .env to run offline LLM replay.",
    );
    process.exit(2);
  }

  const baseline = await loadTrajectory(inputPath);
  const systemPrompt = systemPromptFile
    ? await readFile(resolve(systemPromptFile), "utf8")
    : undefined;
  const candidate = await replayTrajectoryOffline(baseline, {
    callModel: createOpenAiChatCaller({ baseUrl, model, apiKey }),
    modelName: model,
    systemPrompt,
    maxTurnsPerUser,
  });

  const absOut = resolve(outPath);
  await mkdir(dirname(absOut), { recursive: true });
  await writeFile(absOut, `${JSON.stringify(candidate, null, 2)}\n`, "utf8");
  console.log(
    `Offline replay complete: ${candidate.id} -> ${absOut} (turns=${candidate.telemetry.modelCalls}, tools=${candidate.telemetry.toolCalls}, worldMatch=${JSON.stringify(candidate.metadata.worldMatchStats)})`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
