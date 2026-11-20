import { runInNewContext } from "node:vm";
import {
  CanonicalMessageSchema,
  ConversationSchema,
  contextCalibrationModelKey,
  createId,
  ProviderProfileSchema,
  recordContextCalibration,
} from "@web-assist/contracts";
import { describe, expect, it } from "vitest";
import { tryReadUpstreamFile } from "../../../../../scripts/upstream-snapshot.mjs";

import { beginTaskRequest, settleTaskRequest, taskUsageFor } from "./task-usage";
import { usageCounters } from "./usage-counters";

const upstreamSource = (await tryReadUpstreamFile())?.toString("utf8") ?? "";

function extractFunction(source: string, name: string): string {
  const match = new RegExp(`^  function ${name}\\b`, "mu").exec(source);
  if (match?.index === undefined) throw new Error(`上游函数 ${name} 不存在`);
  const start = match.index;
  let parenDepth = 0;
  let bodyStart = -1;
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === "(") parenDepth += 1;
    else if (source[index] === ")") parenDepth -= 1;
    else if (source[index] === "{" && parenDepth === 0) {
      bodyStart = index;
      break;
    }
  }
  if (bodyStart < 0) throw new Error(`上游函数 ${name} 缺少函数体`);
  const skipString = (text: string, index: number, quote: string): number => {
    index += 1;
    while (index < text.length) {
      if (text[index] === "\\") index += 2;
      else if (text[index] === quote) return index + 1;
      else index += 1;
    }
    return index;
  };
  const skipTemplate = (text: string, index: number): number => {
    while (index < text.length) {
      if (text[index] === "\\") index += 2;
      else if (text[index] === "`") return index + 1;
      else if (text[index] === "$" && text[index + 1] === "{") {
        let expressionDepth = 1;
        index += 2;
        while (index < text.length && expressionDepth > 0) {
          const character = text[index];
          if (character === "'" || character === '"') {
            index = skipString(text, index, character);
            continue;
          }
          if (character === "`") {
            index = skipTemplate(text, index + 1);
            continue;
          }
          if (character === "{") expressionDepth += 1;
          else if (character === "}") expressionDepth -= 1;
          index += 1;
        }
      } else index += 1;
    }
    return index;
  };
  let depth = 0;
  for (let index = bodyStart; index < source.length; ) {
    const character = source[index];
    if (character === "'" || character === '"') {
      index = skipString(source, index, character);
      continue;
    }
    if (character === "`") {
      index = skipTemplate(source, index + 1);
      continue;
    }
    if (character === "/" && source[index + 1] === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (character === "/" && source[index + 1] === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        index += 1;
      }
      index += 2;
      continue;
    }
    if (character === "{") depth += 1;
    else if (character === "}" && --depth === 0) return source.slice(start, index + 1);
    index += 1;
  }
  throw new Error(`上游函数 ${name} 括号未闭合`);
}

const upstreamNormalizeUsage = (
  upstreamSource
    ? runInNewContext(`(${extractFunction(upstreamSource, "normalizeCompletionUsage")})`)
    : () => null
) as (usage: unknown) => {
  inputTotal: number | null;
  outputTotal: number | null;
} | null;
const upstreamRecordAgentTurn = (
  upstreamSource
    ? runInNewContext(
        `${[
          "isPendingContinuationUserMessage",
          "currentUserTaskCycleId",
          "normalizeTaskUsage",
          "ensureTaskUsage",
          "setUsageContext",
          "contextCalibrationKey",
          "normalizeContextCalibrationMap",
        ]
          .map((name) => extractFunction(upstreamSource, name))
          .join("\n")}
(${extractFunction(upstreamSource, "recordAgentTurn")})`,
        {
          chatSettings: {
            apiBase: "https://provider.example/v1",
            model: "agent-model",
            contextWindow: 1000000,
          },
          resolveContextWindow: () => 1000000,
          normalizeCompletionUsage: upstreamNormalizeUsage,
          Date: { now: () => 123 },
        },
      )
    : () => undefined
) as (
  conversation: {
    messages?: Array<{ id: string; role: string; taskCycleId?: string | undefined }>;
    stats?: Record<string, unknown>;
  },
  state: Record<string, unknown>,
  usage: Record<string, unknown>,
  latencyMs: number,
  persist: () => void,
  onUpdated: () => void,
  requestMeta?: Record<string, unknown>,
) => void;

const initial = {
  turns: 3,
  totalTokens: 20,
  lastPromptTokens: 7,
  lastLatencyMs: 11,
};
const profile = ProviderProfileSchema.parse({
  id: "primary",
  name: "Primary",
  kind: "openai-compatible",
  baseUrl: "https://provider.example/v1",
  model: "agent-model",
  apiKey: "fixture-key",
  contextWindow: 1000000,
});
const contextConfig = {
  apiBase: profile.baseUrl,
  model: profile.model,
  contextWindow: profile.contextWindow,
};

describe.skipIf(!upstreamSource)(
  "conversation usage counters against the current userscript",
  () => {
    it.each([
      [
        "reported total",
        {
          prompt_tokens: 10,
          completion_tokens: 4,
          total_tokens: 19,
        },
        { inputTokens: 10, outputTokens: 4, totalTokens: 19 },
      ],
      [
        "missing total falls back to input plus output",
        { prompt_tokens: 10, completion_tokens: 4 },
        { inputTokens: 10, outputTokens: 4, totalTokens: null },
      ],
      [
        "missing input leaves the previous prompt count",
        { completion_tokens: 4 },
        { inputTokens: null, outputTokens: 4, totalTokens: null },
      ],
      [
        "reported total can be counted without prompt tokens",
        { total_tokens: 9 },
        { inputTokens: null, outputTokens: null, totalTokens: 9 },
      ],
      [
        "invalid total falls back when both token classes are known",
        { prompt_tokens: "8", completion_tokens: "2", total_tokens: "invalid" },
        { inputTokens: 8, outputTokens: 2, totalTokens: null },
      ],
      [
        "empty usage advances only the turn and latency",
        {},
        { inputTokens: null, outputTokens: null, totalTokens: null },
      ],
    ])("matches conversation accounting for %s", (_name, rawUsage, providerUsage) => {
      const upstreamUsage = upstreamNormalizeUsage(rawUsage);
      const counters = usageCounters(providerUsage);
      const conversationId = createId("conversation");
      const request = CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: "检查页面",
        createdAt: 1,
        updatedAt: 1,
      });
      const key = contextCalibrationModelKey(profile);
      const calibration = {
        [key]: { factor: 3, estimateTokens: 100, promptTokens: 300, updatedAt: 10 },
      };
      const savedConversation = ConversationSchema.parse({
        id: conversationId,
        title: "fixture",
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
        stats: { ...initial, contextCalibrationByModel: calibration },
      });
      const nativeTask = taskUsageFor(savedConversation, [request]);
      if (!nativeTask) throw new Error("missing native task usage");
      const pendingTask = beginTaskRequest(nativeTask);
      const conversation = {
        ...savedConversation,
        messages: [request],
        stats: { ...savedConversation.stats, taskUsage: pendingTask },
      };
      const state: Record<string, unknown> = { ...initial, usageRequestPending: true };
      const latencyMs = 42;
      const estimatedPromptTokens = 2;
      const requestMeta = {
        taskCycleId: request.id,
        estimatedPromptTokens,
        config: contextConfig,
      };

      upstreamRecordAgentTurn(
        conversation,
        state,
        rawUsage,
        latencyMs,
        () => {},
        () => {},
        requestMeta,
      );

      const expected = {
        turns: initial.turns + 1,
        totalTokens:
          initial.totalTokens +
          (counters.totalTokens ??
            (upstreamUsage?.inputTotal !== null &&
            upstreamUsage?.inputTotal !== undefined &&
            upstreamUsage.outputTotal !== null &&
            upstreamUsage.outputTotal !== undefined
              ? upstreamUsage.inputTotal + upstreamUsage.outputTotal
              : 0)),
        lastPromptTokens: counters.inputTokens ?? initial.lastPromptTokens,
        lastLatencyMs: latencyMs,
      };

      expect(state).toMatchObject(expected);
      expect(conversation.stats).toMatchObject(expected);
      const nextNativeTask = settleTaskRequest(pendingTask, counters, latencyMs);
      const upstreamTask = conversation.stats?.taskUsage as Record<string, unknown> | undefined;
      if (!upstreamTask) throw new Error("upstream did not persist task usage");
      const { pending: _pending, ...normalizedUpstreamTask } = upstreamTask;
      const { pending: _nativePending, ...normalizedNativeTask } = nextNativeTask;
      expect(normalizedNativeTask).toEqual(normalizedUpstreamTask);

      const expectedCalibration =
        counters.inputTokens === undefined
          ? calibration
          : recordContextCalibration(
              calibration,
              profile,
              counters.inputTokens,
              estimatedPromptTokens,
              123,
            );
      expect(state.contextCalibrationByModel).toEqual(expectedCalibration);
      expect(conversation.stats?.contextCalibrationByModel).toEqual(expectedCalibration);
    });
  },
);
