import { isNormalModelCompletion, type ModelProvider } from "@web-assist/agent-core";
import {
  CanonicalMessageSchema,
  createId,
  domainError,
  type ProviderProfile,
} from "@web-assist/contracts";

export type ResearchCompletionInput =
  | {
      kind: "translate";
      text: string;
      targetLanguage: string;
      pageUrl: string;
    }
  | {
      kind: "explain";
      text: string;
      pageUrl: string;
    }
  | {
      kind: "ask";
      text: string;
      question: string;
      pageUrl: string;
    };

export interface ResearchCompletionDependencies {
  loadProfile(pageUrl: string): Promise<ProviderProfile>;
  createProvider(profile: ProviderProfile): ModelProvider;
}

export async function completeResearchRequest(
  input: ResearchCompletionInput,
  dependencies: ResearchCompletionDependencies,
  signal: AbortSignal = AbortSignal.timeout(60_000),
): Promise<{ text: string; model: string }> {
  const profile = await dependencies.loadProfile(input.pageUrl);
  const model = profile.translationModel || profile.model;
  const provider = dependencies.createProvider({ ...profile, model });
  const conversationId = createId("conversation");
  const prompt =
    input.kind === "translate"
      ? `把以下网页选中文本翻译为 ${input.targetLanguage}。只返回准确、自然的译文。\n\n${input.text}`
      : input.kind === "explain"
        ? `解释以下网页选中文本，说明其含义、上下文和必要的例子。只返回清晰、准确的解释。\n\n${input.text}`
        : `基于网页选中文本回答问题。\n\n选中文本：${input.text}\n\n问题：${input.question}`;
  const message = CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId,
    role: "user",
    content: prompt,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  let text = "";
  let finished = false;
  for await (const event of provider.stream(
    { sessionId: conversationId, messages: [message], tools: [] },
    signal,
  )) {
    if (event.type === "text") text += event.delta;
    if (event.type === "finish") finished = isNormalModelCompletion(event.reason);
  }
  if (!finished || !text.trim()) {
    throw domainError("PROVIDER_ERROR", "Research model returned no answer", true);
  }
  return { text: text.trim(), model };
}
