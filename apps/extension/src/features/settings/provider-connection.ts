import { isNormalModelCompletion, type ModelProvider } from "@web-assist/agent-core";
import {
  CanonicalMessageSchema,
  ConversationIdSchema,
  createId,
  domainError,
  type ProviderProfile,
  ProviderProfileSchema,
} from "@web-assist/contracts";

import type { ProviderConnectionResult } from "./contracts";

interface ProviderConnectionDependencies {
  createProvider(profile: ProviderProfile): ModelProvider;
  now(): number;
  timeoutMs: number;
}

export async function testProviderConnection(
  input: ProviderProfile,
  dependencies: ProviderConnectionDependencies,
): Promise<ProviderConnectionResult> {
  const profile = ProviderProfileSchema.parse(input);
  const provider = dependencies.createProvider(profile);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), dependencies.timeoutMs);
  const startedAt = dependencies.now();
  const timestamp = Date.now();
  const conversationId = ConversationIdSchema.parse(createId("conversation"));
  const message = CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId,
    role: "user",
    content: "请只回复 OK",
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  try {
    let finished = false;
    for await (const event of provider.stream(
      {
        sessionId: conversationId,
        messages: [message],
        tools: [],
        maxOutputTokens: 1024,
        thinking: false,
      },
      controller.signal,
    )) {
      if (event.type === "finish") {
        // A length-truncated reply (tiny budget, reasoning models spending it on
        // reasoning tokens) still proves the endpoint, key and model work.
        finished =
          isNormalModelCompletion(event.reason) ||
          ["length", "truncated", "max_tokens", "max_output_tokens"].includes(
            event.reason.trim().toLowerCase(),
          );
        break;
      }
    }
    if (!finished) throw new Error("Provider stream ended before finish");
    return { latencyMs: Math.max(0, Math.round(dependencies.now() - startedAt)) };
  } catch (cause) {
    if (controller.signal.aborted) {
      throw domainError("PROVIDER_TIMEOUT", "连接测试超时，请稍后重试", true);
    }
    const secrets = [profile.apiKey ?? "", ...Object.values(profile.customHeaders ?? {})].filter(
      (value) => value.length >= 4,
    );
    let detail = cause instanceof Error ? cause.message : "";
    for (const secret of secrets) detail = detail.split(secret).join("[redacted]");
    detail = detail.replace(/\s+/g, " ").trim().slice(0, 300);
    throw domainError(
      "PROVIDER_ERROR",
      `连接测试失败，请检查 API 地址、密钥和模型${detail ? `（${detail}）` : ""}`,
    );
  } finally {
    clearTimeout(timeout);
  }
}
