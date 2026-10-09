/** Current recording v3: immutable definitions and independently expandable requests. */
export interface InputDefinition {
  type: "message" | "tools";
  id: string;
  data: unknown;
}
export interface EncodedRequestBody {
  encoding: "input_refs_v1";
  data: Record<string, unknown>;
  bodyKeys: string[];
  messageIds?: string[];
  messageField?: "messages" | "contents";
  toolsId?: string;
}
export function stableInputJson(value: unknown): string {
  const canonical = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(canonical);
    if (item && typeof item === "object")
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, canonical((item as Record<string, unknown>)[key])]),
      );
    return item;
  };
  return JSON.stringify(canonical(value));
}
async function definitionId(type: InputDefinition["type"], value: unknown): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(stableInputJson(value)),
  );
  return `${type === "message" ? "m" : "t"}_${[...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
export async function encodeRequestBody(
  body: Record<string, unknown>,
  definitions = new Map<string, InputDefinition>(),
): Promise<EncodedRequestBody> {
  const result: EncodedRequestBody = {
    encoding: "input_refs_v1",
    data: { ...body },
    bodyKeys: Object.keys(body),
  };
  const define = async (type: InputDefinition["type"], data: unknown) => {
    const id = await definitionId(type, data),
      previous = definitions.get(id);
    if (previous && stableInputJson(previous.data) !== stableInputJson(data))
      throw Error("recording_input_collision");
    definitions.set(id, previous ?? { type, id, data });
    return id;
  };
  const field = Array.isArray(body.messages)
    ? "messages"
    : Array.isArray(body.contents)
      ? "contents"
      : undefined;
  if (field) {
    result.messageField = field;
    result.messageIds = await Promise.all(
      (body[field] as unknown[]).map((message) => define("message", message)),
    );
    delete result.data[field];
  }
  if (Object.hasOwn(body, "tools")) {
    result.toolsId = await define("tools", body.tools);
    delete result.data.tools;
  }
  return result;
}
export function isEncodedRequestBody(value: unknown): value is EncodedRequestBody {
  return (
    !!value &&
    typeof value === "object" &&
    "encoding" in value &&
    value.encoding === "input_refs_v1"
  );
}
export async function expandRequestBody(
  body: EncodedRequestBody,
  lookup: (id: string) => InputDefinition | undefined,
): Promise<Record<string, unknown>> {
  const resolve = async (id: string, type: InputDefinition["type"]) => {
    if (
      typeof id !== "string" ||
      !new RegExp(`^${type === "message" ? "m" : "t"}_[a-f0-9]{64}$`, "u").test(id)
    )
      throw Error("recording_input_invalid");
    const definition = lookup(id);
    if (!definition || definition.id !== id || definition.type !== type)
      throw Error("recording_input_missing");
    if ((await definitionId(type, definition.data)) !== id) throw Error("recording_input_corrupt");
    return definition.data;
  };
  const data = { ...body.data };
  if (Object.hasOwn(body, "messageIds")) {
    if (
      !Array.isArray(body.messageIds) ||
      !["messages", "contents"].includes(body.messageField ?? "messages")
    )
      throw Error("recording_input_invalid");
    data[body.messageField ?? "messages"] = await Promise.all(
      (body.messageIds ?? []).map((id) => resolve(id, "message")),
    );
  }
  if (Object.hasOwn(body, "toolsId")) data.tools = await resolve(body.toolsId ?? "", "tools");
  if (
    !Array.isArray(body.bodyKeys) ||
    body.bodyKeys.some((key) => typeof key !== "string" || !Object.hasOwn(data, key)) ||
    body.bodyKeys.length !== Object.keys(data).length ||
    new Set(body.bodyKeys).size !== body.bodyKeys.length
  )
    throw Error("recording_input_invalid");
  return Object.fromEntries(body.bodyKeys.map((key) => [key, data[key]]));
}
export function inputDefinitions(
  payloads: ReadonlyMap<string, string>,
): Map<string, InputDefinition> {
  const definitions = new Map<string, InputDefinition>();
  for (const [id, text] of payloads)
    if (/^[mt]_[a-f0-9]{64}$/u.test(id)) {
      try {
        definitions.set(id, JSON.parse(text));
      } catch {
        /* Expansion marks this reference missing. */
      }
    }
  return definitions;
}
