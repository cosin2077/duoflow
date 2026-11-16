/** The known prefix of the next provider request, before new input or tool results arrive. */
export function nextRequestContext(
  body: Record<string, unknown>,
  completion: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const response = completion.response;
  if (!response || typeof response !== "object" || Array.isArray(response)) return undefined;
  const result = response as Record<string, unknown>;
  const capture = result.capture;
  if (
    capture &&
    typeof capture === "object" &&
    (capture as Record<string, unknown>).complete !== true
  )
    return undefined;
  if (Array.isArray(body.messages)) {
    if (Array.isArray(result.choices)) {
      const choice = result.choices[0] as Record<string, unknown> | undefined;
      const message = choice?.message;
      if (!message || typeof message !== "object" || Array.isArray(message)) return undefined;
      return { ...body, messages: [...body.messages, message] };
    }
    if (Array.isArray(result.content))
      return {
        ...body,
        messages: [...body.messages, { role: "assistant", content: result.content }],
      };
  }
  if (Array.isArray(body.contents) && Array.isArray(result.candidates)) {
    const candidate = result.candidates[0] as Record<string, unknown> | undefined;
    const content = candidate?.content;
    if (!content || typeof content !== "object" || Array.isArray(content)) return undefined;
    return { ...body, contents: [...body.contents, content] };
  }
  return undefined;
}
