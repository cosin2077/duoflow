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

export interface ProviderConnectionErrorPresentation {
  summary: string;
  detail: string;
}

function redactProviderErrorDetail(error: unknown, profile: ProviderProfile): string {
  const secrets = [profile.apiKey ?? "", ...Object.values(profile.customHeaders ?? {})].filter(
    (value) => value.length >= 4,
  );
  const message =
    error instanceof Error
      ? error.message
      : error &&
          typeof error === "object" &&
          "message" in error &&
          typeof error.message === "string"
        ? error.message
        : String(error ?? "");
  let detail = message;
  for (const secret of secrets) detail = detail.split(secret).join("[redacted]");
  return detail.replace(/\s+/g, " ").trim().slice(0, 300);
}

export function presentProviderConnectionError(
  error: unknown,
  profile: ProviderProfile,
): ProviderConnectionErrorPresentation {
  const detail = redactProviderErrorDetail(error, profile);
  const summary = /no_available_provider|no available provider/iu.test(detail)
    ? "网关没有该模型的可用服务，请检查模型名称或网关配置"
    : /\b401\b|unauthori[sz]ed|invalid api key|incorrect api key|authentication/iu.test(detail)
      ? "API 密钥无效或已过期，请检查密钥"
      : /\b403\b|forbidden|permission denied/iu.test(detail)
        ? "网关拒绝访问该模型或接口，请检查密钥权限"
        : /\b429\b|rate.?limit|quota|too many requests/iu.test(detail)
          ? "请求过于频繁或额度不足，请稍后重试或检查账户额度"
          : /timed? ?out|超时|deadline/iu.test(detail)
            ? "连接测试超时，请稍后重试"
            : /\b404\b|not found|unknown model|no such model/iu.test(detail)
              ? "找不到该模型或接口，请检查模型名称和 API 地址"
              : /\b50[0-4]\b|bad gateway|temporarily unavailable|upstream/iu.test(detail)
                ? "模型服务暂时不可用，请稍后重试或检查网关配置"
                : /failed to fetch|fetch failed|network|ECONN|ENOTFOUND|socket/iu.test(detail)
                  ? "无法连接模型服务，请检查网络、代理或 API 地址"
                  : "连接测试失败，请检查 API 地址、密钥和模型";
  return { summary, detail };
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
    const { detail } = presentProviderConnectionError(cause, profile);
    throw domainError(
      "PROVIDER_ERROR",
      `连接测试失败，请检查 API 地址、密钥和模型${detail ? `（${detail}）` : ""}`,
    );
  } finally {
    clearTimeout(timeout);
  }
}
