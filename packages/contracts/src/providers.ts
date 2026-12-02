import { z } from "zod";

export const ProviderKindSchema = z.enum([
  "openai-compatible",
  "openai-responses",
  "anthropic",
  "gemini",
]);
export const ModelVisionSupportSchema = z.enum(["unknown", "supported", "unsupported"]);
export const ContextCalibrationSchema = z
  .object({
    factor: z.number().finite().min(1).max(32),
    estimateTokens: z.number().int().positive().max(100_000_000),
    promptTokens: z.number().int().positive().max(100_000_000),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();
export const ContextCalibrationMapSchema = z
  .record(z.string().trim().min(1).max(2_000), ContextCalibrationSchema)
  .refine((entries) => Object.keys(entries).length <= 128, "Too many context calibration models");
export type ContextCalibration = z.infer<typeof ContextCalibrationSchema>;
export type ContextCalibrationMap = z.infer<typeof ContextCalibrationMapSchema>;

export const ModelCapabilityKeySchema = z.string().min(3).max(4_096);
export const ModelCapabilityRecordSchema = z
  .object({
    key: ModelCapabilityKeySchema,
    vision: ModelVisionSupportSchema,
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();

export const DEFAULT_CONTEXT_WINDOW = 1_000_000;
export const MAX_CONTEXT_WINDOW = 8_000_000;
export const UNKNOWN_MODEL_CONTEXT_WINDOW = DEFAULT_CONTEXT_WINDOW;
export const DEFAULT_MAX_OUTPUT_TOKENS = 131_072;
export const MAX_OUTPUT_TOKENS = 1_000_000;
export const DEFAULT_COMPACT_THRESHOLD_TOKENS = 500_000;
export const DEFAULT_COMPACT_THRESHOLD_RATIO = 0.8;
export const MIN_COMPACT_THRESHOLD_RATIO = 0.1;
export const MAX_COMPACT_THRESHOLD_RATIO = 0.95;

const ContextWindowByModelSchema = z.preprocess(
  (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const normalized: Record<string, number> = {};
    for (const [key, raw] of Object.entries(value).slice(-100)) {
      const windowSize = Number(raw);
      if (
        !key.trim() ||
        key.length > 1_000 ||
        !Number.isFinite(windowSize) ||
        windowSize < 16_384
      ) {
        continue;
      }
      normalized[key] = Math.min(MAX_CONTEXT_WINDOW, Math.floor(windowSize));
    }
    return normalized;
  },
  z.record(z.string().min(1).max(1_000), z.number().int().min(16_384).max(MAX_CONTEXT_WINDOW)),
);

const FORBIDDEN_LLM_HEADER_NAMES = new Set([
  "authorization",
  "content-type",
  "cookie",
  "cookie2",
  "host",
  "origin",
  "referer",
  "user-agent",
  "accept-encoding",
  "connection",
  "content-length",
  "dnt",
  "expect",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "via",
]);

export const LlmHeadersSchema = z.preprocess(
  (value, context) => {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      const prototype = Object.getPrototypeOf(value);
      if (prototype === null || Object.getPrototypeOf(prototype) === null) return value;
      context.addIssue({ code: "custom", message: "LLM headers 必须是普通对象" });
      return z.NEVER;
    }
    return value;
  },
  z
    .record(z.string(), z.string())
    .superRefine((headers, context) => {
      const entries = Object.entries(headers);
      if (entries.length > 32) {
        context.addIssue({ code: "custom", message: "最多配置 32 项 LLM headers" });
      }
      const seen = new Set<string>();
      let totalLength = 0;
      for (const [name, value] of entries) {
        const normalized = name.toLowerCase();
        if (
          name.length > 128 ||
          !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(name) ||
          name === "__proto__" ||
          name === "constructor" ||
          name === "prototype" ||
          FORBIDDEN_LLM_HEADER_NAMES.has(normalized) ||
          normalized.startsWith("sec-") ||
          normalized.startsWith("proxy-")
        ) {
          context.addIssue({
            code: "custom",
            path: [name],
            message: `LLM header ${name} 无效或由浏览器/协议管理`,
          });
        }
        if (seen.has(normalized)) {
          context.addIssue({
            code: "custom",
            path: [name],
            message: "LLM header 名称不能大小写重复",
          });
        }
        seen.add(normalized);
        const containsControlCharacter = Array.from(value).some((character) => {
          const codePoint = character.codePointAt(0) ?? 0;
          return codePoint <= 0x1f || codePoint === 0x7f;
        });
        if (value.length > 4_096 || containsControlCharacter) {
          context.addIssue({
            code: "custom",
            path: [name],
            message: "LLM header 值长度不能超过 4096 且不能包含控制字符",
          });
        }
        totalLength += name.length + value.length;
      }
      if (totalLength > 16_384) {
        context.addIssue({ code: "custom", message: "LLM headers 总长度不能超过 16384 字符" });
      }
    })
    .transform((headers) =>
      Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, value.trim()])),
    ),
);

export function mergeLlmHeaders(
  ...sources: Array<Record<string, string> | undefined>
): Record<string, string> {
  const result: Record<string, string> = {};
  const names = new Map<string, string>();
  for (const source of sources) {
    for (const [name, value] of Object.entries(LlmHeadersSchema.parse(source ?? {}))) {
      const normalized = name.toLowerCase();
      const previous = names.get(normalized);
      if (previous) delete result[previous];
      result[name] = value;
      names.set(normalized, name);
    }
  }
  return result;
}

export function contextWindowModelKey(profile: Pick<ProviderProfile, "baseUrl" | "model">): string {
  return `${profile.baseUrl.replace(/\/+$/u, "")}\n${profile.model.trim()}`;
}

export function contextCalibrationModelKey(
  profile: Pick<ProviderProfile, "baseUrl" | "model">,
): string {
  const url = new URL(profile.baseUrl);
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return `${url.toString().replace(/\/+$/u, "")}\n${profile.model.trim()}`;
}

export function resolveContextCalibrationFactor(
  calibration: ContextCalibrationMap | undefined,
  profile: Pick<ProviderProfile, "baseUrl" | "model">,
): number {
  return calibration?.[contextCalibrationModelKey(profile)]?.factor ?? 1;
}

export function recordContextCalibration(
  calibration: ContextCalibrationMap | undefined,
  profile: Pick<ProviderProfile, "baseUrl" | "model">,
  promptTokens: number,
  estimateTokens: number,
  updatedAt: number,
): ContextCalibrationMap {
  if (
    !Number.isFinite(promptTokens) ||
    promptTokens <= 0 ||
    !Number.isFinite(estimateTokens) ||
    estimateTokens <= 0
  ) {
    return ContextCalibrationMapSchema.parse(calibration ?? {});
  }
  const key = contextCalibrationModelKey(profile);
  const map = { ...(calibration ?? {}) };
  const previous = map[key];
  map[key] = ContextCalibrationSchema.parse({
    factor: Math.max(previous?.factor ?? 1, Math.min(32, promptTokens / estimateTokens)),
    estimateTokens: Math.min(100_000_000, Math.floor(estimateTokens)),
    promptTokens: Math.min(100_000_000, Math.floor(promptTokens)),
    updatedAt,
  });
  const keys = Object.keys(map);
  if (keys.length > 128) {
    const oldest = keys
      .filter((entryKey) => entryKey !== key)
      .sort((left, right) => (map[left]?.updatedAt ?? 0) - (map[right]?.updatedAt ?? 0))[0];
    if (oldest) delete map[oldest];
  }
  return ContextCalibrationMapSchema.parse(map);
}

export function recordContextOverflowCalibration(
  calibration: ContextCalibrationMap | undefined,
  profile: Pick<ProviderProfile, "baseUrl" | "model">,
  estimateTokens: number,
  contextWindow: number,
  outputReserveTokens: number,
  updatedAt: number,
): ContextCalibrationMap {
  if (!Number.isFinite(estimateTokens) || estimateTokens <= 0) {
    return ContextCalibrationMapSchema.parse(calibration ?? {});
  }
  const key = contextCalibrationModelKey(profile);
  const map = { ...(calibration ?? {}) };
  const previous = map[key];
  const threshold = Math.max(1, Math.floor(contextWindow * 0.8) - outputReserveTokens);
  map[key] = ContextCalibrationSchema.parse({
    factor: Math.min(
      32,
      Math.max((previous?.factor ?? 1) * 1.25, (threshold + 1) / estimateTokens),
    ),
    estimateTokens: Math.min(100_000_000, Math.floor(estimateTokens)),
    // No usage was supplied by the provider. Keep a positive marker for this
    // conservative estimate so it remains distinct from an empty calibration.
    promptTokens: Math.max(1, Math.min(100_000_000, Math.floor(estimateTokens))),
    updatedAt,
  });
  const keys = Object.keys(map);
  if (keys.length > 128) {
    const oldest = keys
      .filter((entryKey) => entryKey !== key)
      .sort((left, right) => (map[left]?.updatedAt ?? 0) - (map[right]?.updatedAt ?? 0))[0];
    if (oldest) delete map[oldest];
  }
  return ContextCalibrationMapSchema.parse(map);
}

export function resolveProviderContextWindow(profile: ProviderProfile): number {
  const modelKey = contextWindowModelKey(profile);
  const modelWindows = profile.contextWindowByModel ?? {};
  const mapped = modelWindows[modelKey];
  if (mapped !== undefined) return mapped;
  if (Object.keys(modelWindows).length > 0) return UNKNOWN_MODEL_CONTEXT_WINDOW;
  if (profile.contextWindowModelKey && profile.contextWindowModelKey !== modelKey) {
    return UNKNOWN_MODEL_CONTEXT_WINDOW;
  }
  return profile.contextWindow > 0 ? profile.contextWindow : DEFAULT_CONTEXT_WINDOW;
}

export function resolveProviderMaxOutputTokens(contextWindow: number, requested?: number): number {
  const configured =
    Number.isFinite(requested) && (requested ?? 0) > 0
      ? Math.floor(requested as number)
      : DEFAULT_MAX_OUTPUT_TOKENS;
  return Math.max(1, Math.min(configured, MAX_OUTPUT_TOKENS, Math.floor(contextWindow * 0.2)));
}

export function resolveProviderContextInputLimit(
  contextWindow: number,
  requestedOutputTokens?: number,
): number {
  return Math.max(
    1,
    Math.floor(contextWindow) -
      resolveProviderMaxOutputTokens(contextWindow, requestedOutputTokens),
  );
}

export interface CompactionThresholdOptions {
  compactThresholdTokens?: number | undefined;
  compactThresholdRatio?: number | undefined;
}

export function resolveProviderContextCompactionThreshold(
  contextWindow: number,
  requestedOutputTokens?: number,
  options?: CompactionThresholdOptions,
): number {
  const ratio =
    Number.isFinite(options?.compactThresholdRatio) &&
    (options?.compactThresholdRatio ?? 0) >= MIN_COMPACT_THRESHOLD_RATIO &&
    (options?.compactThresholdRatio ?? 0) <= MAX_COMPACT_THRESHOLD_RATIO
      ? (options?.compactThresholdRatio as number)
      : DEFAULT_COMPACT_THRESHOLD_RATIO;
  const ratioCap = Math.floor(contextWindow * ratio);
  const rawTokenCap = options?.compactThresholdTokens;
  const tokenCap =
    rawTokenCap === 0
      ? Number.POSITIVE_INFINITY
      : Number.isFinite(rawTokenCap) && (rawTokenCap ?? 0) > 0
        ? Math.floor(rawTokenCap as number)
        : DEFAULT_COMPACT_THRESHOLD_TOKENS;
  const effectiveSoftWindow = Math.min(ratioCap, tokenCap);
  return Math.max(
    1,
    effectiveSoftWindow - resolveProviderMaxOutputTokens(contextWindow, requestedOutputTokens),
  );
}

export const ProviderProfileSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1).max(100),
    kind: ProviderKindSchema,
    baseUrl: z.string().url(),
    model: z.string().min(1),
    translationModel: z.string().default(""),
    visionModel: z.string().default(""),
    contextWindow: z
      .number()
      .int()
      .min(0)
      .transform((value) => Math.min(MAX_CONTEXT_WINDOW, value))
      .default(DEFAULT_CONTEXT_WINDOW),
    contextWindowByModel: ContextWindowByModelSchema.optional(),
    contextWindowModelKey: z.string().trim().max(2_000).optional(),
    compactThresholdTokens: z.number().int().min(0).max(MAX_CONTEXT_WINDOW).optional(),
    compactThresholdRatio: z
      .number()
      .finite()
      .min(MIN_COMPACT_THRESHOLD_RATIO)
      .max(MAX_COMPACT_THRESHOLD_RATIO)
      .optional(),
    maxOutputTokens: z.number().int().min(1).max(MAX_OUTPUT_TOKENS).optional(),
    maxTurns: z.number().int().min(1).max(10_000).default(2_000),
    apiKey: z.string().min(1).optional(),
    customHeaders: LlmHeadersSchema.optional(),
  })
  .strict();

export type ProviderKind = z.infer<typeof ProviderKindSchema>;
export type ProviderProfile = z.infer<typeof ProviderProfileSchema>;
export type ModelCapabilityKey = z.infer<typeof ModelCapabilityKeySchema>;
export type ModelCapabilityRecord = z.infer<typeof ModelCapabilityRecordSchema>;
export type ModelVisionSupport = z.infer<typeof ModelVisionSupportSchema>;
