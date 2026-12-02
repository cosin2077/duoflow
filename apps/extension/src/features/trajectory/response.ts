type Row = Record<string, unknown>;
function object(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}
export function createResponseAccumulator(
  kind: "openai-compatible" | "openai-responses" | "anthropic" | "gemini",
) {
  const choices = new Map<number, { index: number; message: Row; finish_reason: unknown }>();
  const blocks = new Map<number, Row>();
  const responseItems = new Map<number, Row>();
  const candidates = new Map<number, Row>();
  let base: Row = {};
  let bytes = 0;
  let truncated = false;
  let seen = false;
  const take = (value: unknown) => {
    if (typeof value !== "string") return "";
    let end = Math.min(value.length, Math.floor(Math.max(0, 16 * 1024 * 1024 - bytes) / 4));
    if (end < value.length && end > 0 && /[\uD800-\uDBFF]/u.test(value[end - 1] ?? "")) end--;
    const result = value.slice(0, end);
    bytes += result.length * 4;
    truncated ||= end !== value.length;
    return result;
  };
  const add = (input: unknown) => {
    const parsed = object(input);
    if (!Object.keys(parsed).length) return;
    seen = true;
    if (kind === "openai-compatible") {
      for (const key of ["id", "model", "created", "usage", "system_fingerprint"])
        if (parsed[key] != null) base[key] = parsed[key];
      const values = Array.isArray(parsed.choices) ? parsed.choices : [];
      for (const [position, item] of values.entries()) {
        const value = object(item);
        const index = Number.isInteger(value.index) ? Number(value.index) : position;
        if (!choices.has(index) && choices.size >= 32) {
          truncated = true;
          continue;
        }
        const row = choices.get(index) ?? {
          index,
          message: { role: "assistant", content: "", reasoning_content: "", tool_calls: [] },
          finish_reason: null,
        };
        choices.set(index, row);
        if (value.finish_reason != null) row.finish_reason = value.finish_reason;
        const delta = object(value.delta ?? value.message);
        if (delta.role) row.message.role = String(delta.role);
        row.message.content = String(row.message.content) + take(delta.content);
        if (typeof delta.refusal === "string")
          row.message.refusal = String(row.message.refusal ?? "") + take(delta.refusal);
        let thinking = [delta.reasoning_content, delta.reasoning, delta.thinking].find(
          (value) => typeof value === "string" && value,
        );
        if (!thinking && Array.isArray(delta.reasoning_details))
          thinking = delta.reasoning_details.map((value) => object(value).text ?? "").join("");
        row.message.reasoning_content = String(row.message.reasoning_content) + take(thinking);
        const tools = row.message.tool_calls as Array<Row | undefined>;
        for (const [position, item] of (Array.isArray(delta.tool_calls)
          ? delta.tool_calls
          : []
        ).entries()) {
          const fragment = object(item);
          const slot = Number.isInteger(fragment.index) ? Number(fragment.index) : position;
          if (slot < 0 || slot >= 256) {
            truncated = true;
            continue;
          }
          const tool = tools[slot] ?? {
            id: "",
            type: "function",
            function: { name: "", arguments: "" },
          };
          tools[slot] = tool;
          if (fragment.id) tool.id = String(fragment.id);
          if (fragment.type) tool.type = String(fragment.type);
          const fn = object(tool.function),
            part = object(fragment.function);
          fn.name = String(fn.name) + take(part.name);
          fn.arguments = String(fn.arguments) + take(part.arguments);
          tool.function = fn;
        }
        if (delta.function_call) {
          const fn = object(row.message.function_call),
            part = object(delta.function_call);
          row.message.function_call = {
            name: String(fn.name ?? "") + take(part.name),
            arguments: String(fn.arguments ?? "") + take(part.arguments),
          };
        }
      }
    } else if (kind === "openai-responses") {
      const eventType = String(parsed.type ?? "");
      if (
        eventType === "response.created" ||
        eventType === "response.in_progress" ||
        eventType === "response.completed" ||
        eventType === "response.incomplete" ||
        eventType === "response.failed"
      ) {
        const res = object(parsed.response);
        for (const key of [
          "id",
          "model",
          "status",
          "created_at",
          "usage",
          "incomplete_details",
          "error",
        ]) {
          if (res[key] !== undefined) base[key] = structuredClone(res[key]);
        }
      } else if (
        eventType === "response.output_item.added" ||
        eventType === "response.output_item.done"
      ) {
        const index =
          typeof parsed.output_index === "number" ? parsed.output_index : responseItems.size;
        if (!responseItems.has(index) && responseItems.size >= 128) {
          truncated = true;
          return;
        }
        const incoming = structuredClone(object(parsed.item));
        const existing = responseItems.get(index);
        responseItems.set(index, existing ? { ...existing, ...incoming } : incoming);
      } else if (eventType === "response.output_text.delta") {
        const index = typeof parsed.output_index === "number" ? parsed.output_index : 0;
        const item = responseItems.get(index) ?? {
          type: "message",
          role: "assistant",
          text: "",
        };
        if (!responseItems.has(index) && responseItems.size >= 128) {
          truncated = true;
          return;
        }
        item.text = String(item.text ?? "") + take(parsed.delta);
        responseItems.set(index, item);
      } else if (
        eventType === "response.reasoning_summary_text.delta" ||
        eventType === "response.reasoning_text.delta"
      ) {
        const index = typeof parsed.output_index === "number" ? parsed.output_index : 0;
        const item = responseItems.get(index) ?? {
          type: "reasoning",
          summary: "",
        };
        if (!responseItems.has(index) && responseItems.size >= 128) {
          truncated = true;
          return;
        }
        item.summary = String(item.summary ?? "") + take(parsed.delta);
        responseItems.set(index, item);
      } else if (eventType === "response.function_call_arguments.delta") {
        const index = typeof parsed.output_index === "number" ? parsed.output_index : 0;
        const item = responseItems.get(index) ?? {
          type: "function_call",
          arguments: "",
        };
        if (!responseItems.has(index) && responseItems.size >= 128) {
          truncated = true;
          return;
        }
        item.arguments = String(item.arguments ?? "") + take(parsed.delta);
        responseItems.set(index, item);
      } else if (eventType === "response.function_call_arguments.done") {
        const index = typeof parsed.output_index === "number" ? parsed.output_index : 0;
        const item = responseItems.get(index);
        if (item && typeof parsed.arguments === "string") {
          item.arguments = take(parsed.arguments);
        }
      } else if (eventType === "error") {
        base.error = structuredClone(parsed.error ?? parsed);
      }
    } else if (kind === "anthropic") {
      const index = typeof parsed.index === "number" ? parsed.index : 0;
      if (parsed.type === "message_start") base = structuredClone(object(parsed.message));
      else if (parsed.type === "content_block_start") {
        if (blocks.size >= 128) {
          truncated = true;
          return;
        }
        blocks.set(index, structuredClone(object(parsed.content_block)));
      } else if (parsed.type === "content_block_delta") {
        const block = blocks.get(index);
        if (!block) return;
        const delta = object(parsed.delta);
        if (delta.type === "text_delta") block.text = String(block.text ?? "") + take(delta.text);
        if (delta.type === "thinking_delta")
          block.thinking = String(block.thinking ?? "") + take(delta.thinking);
        if (delta.type === "input_json_delta")
          block.partial_json = String(block.partial_json ?? "") + take(delta.partial_json);
        if (delta.type === "signature_delta")
          block.signature = String(block.signature ?? "") + take(delta.signature);
      } else if (parsed.type === "message_delta") {
        Object.assign(base, object(parsed.delta));
        base.usage = { ...object(base.usage), ...object(parsed.usage) };
      } else if (parsed.type === "error") base.error = parsed.error;
    } else {
      for (const key of ["usageMetadata", "modelVersion", "responseId", "promptFeedback"])
        if (parsed[key] !== undefined) base[key] = structuredClone(parsed[key]);
      for (const [position, input] of (Array.isArray(parsed.candidates)
        ? parsed.candidates
        : []
      ).entries()) {
        const value = object(input),
          index = typeof value.index === "number" ? value.index : position;
        if (!candidates.has(index) && candidates.size >= 32) {
          truncated = true;
          continue;
        }
        const row = candidates.get(index) ?? { index, content: { role: "model", parts: [] } };
        candidates.set(index, row);
        const content = object(row.content),
          parts = content.parts as Row[];
        for (const item of (Array.isArray(object(value.content).parts)
          ? object(value.content).parts
          : []) as unknown[]) {
          const part = object(item);
          if (typeof part.text === "string") {
            const last = parts.at(-1);
            if (
              last &&
              typeof last.text === "string" &&
              Boolean(last.thought) === Boolean(part.thought)
            )
              last.text += take(part.text);
            else if (parts.length < 256) parts.push({ ...part, text: take(part.text) });
            else truncated = true;
          } else if (parts.length < 256) parts.push(structuredClone(part));
          else truncated = true;
        }
        for (const [key, item] of Object.entries(value))
          if (key !== "content") row[key] = structuredClone(item);
      }
      if (parsed.error) base.error = structuredClone(parsed.error);
    }
  };
  const snapshot = () => {
    const capture = {
      complete: !truncated,
      truncated,
      ...(truncated ? { reason: "response_capture_limit" } : {}),
    };
    if (kind === "openai-compatible")
      return structuredClone({
        id: base.id ?? null,
        object: "chat.completion",
        model: base.model ?? null,
        created: base.created ?? null,
        usage: base.usage ?? null,
        system_fingerprint: base.system_fingerprint ?? null,
        choices: [...choices.values()]
          .sort((a, b) => a.index - b.index)
          .map((row) => ({
            ...row,
            message: {
              ...row.message,
              tool_calls: (row.message.tool_calls as Array<Row | undefined>).filter(Boolean),
            },
          })),
        capture,
      });
    if (kind === "openai-responses")
      return structuredClone({
        id: base.id ?? null,
        object: "response",
        model: base.model ?? null,
        status: base.status ?? null,
        created_at: base.created_at ?? null,
        usage: base.usage ?? null,
        ...(base.incomplete_details !== undefined
          ? { incomplete_details: base.incomplete_details }
          : {}),
        ...(base.error !== undefined ? { error: base.error } : {}),
        output: [...responseItems.entries()].sort(([a], [b]) => a - b).map(([, item]) => item),
        capture,
      });
    if (kind === "anthropic")
      return structuredClone({
        ...base,
        content: [...blocks.entries()]
          .sort(([a], [b]) => a - b)
          .map(([, block]) => {
            const row = { ...block };
            if (typeof row.partial_json === "string") {
              try {
                row.input = JSON.parse(row.partial_json);
                delete row.partial_json;
              } catch {
                capture.complete = false;
                capture.truncated = true;
              }
            }
            return row;
          }),
        capture,
      });
    return structuredClone({
      ...base,
      candidates: [...candidates.values()].sort((a, b) => Number(a.index) - Number(b.index)),
      capture,
    });
  };
  return { add, snapshot, hasFrames: () => seen };
}
