import type { ModelProvider } from "@web-assist/agent-core";
import {
  CanonicalMessageSchema,
  ConversationIdSchema,
  createId,
  domainError,
  type ProviderProfile,
} from "@web-assist/contracts";

export interface SubAgentRunnerDependencies {
  loadProvider(): Promise<ProviderProfile>;
  createProvider(profile: ProviderProfile): ModelProvider;
}

export function createSubAgentRunner(dependencies: SubAgentRunnerDependencies) {
  return async (
    input: { prompt: string; context?: string },
    signal: AbortSignal,
  ): Promise<string> => {
    const provider = dependencies.createProvider(await dependencies.loadProvider());
    const now = Date.now();
    const message = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: ConversationIdSchema.parse(createId("conversation")),
      role: "user",
      content: input.context ? `${input.prompt}\n\n上下文：\n${input.context}` : input.prompt,
      createdAt: now,
      updatedAt: now,
    });
    let output = "";
    for await (const event of provider.stream(
      { messages: [message], tools: [], maxOutputTokens: 8_192, temperature: 0.2 },
      signal,
    )) {
      if (event.type === "text") output += event.delta;
    }
    if (!output.trim()) throw domainError("PROVIDER_ERROR", "子任务没有返回文本结果", true);
    return output.slice(0, 200_000);
  };
}
