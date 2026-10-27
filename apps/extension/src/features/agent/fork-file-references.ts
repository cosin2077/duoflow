import type { CanonicalMessage } from "@web-assist/contracts";

const LOCAL_FILE_SOURCE_KINDS = new Set(["local", "local_file", "file", "file_version"]);

function collectFileReferences(value: unknown, fileRefs: Set<string>): void {
  if (Array.isArray(value)) {
    for (const child of value) collectFileReferences(child, fileRefs);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  for (const key of ["fileRef", "file_ref"]) {
    const ref = record[key];
    if (typeof ref === "string" && ref.trim()) fileRefs.add(ref.trim());
  }
  for (const child of Object.values(record)) collectFileReferences(child, fileRefs);
}

function collectLocalSourceReferences(
  value: unknown,
  fileRefs: Set<string>,
  seen = new WeakSet<object>(),
): void {
  if (!value || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const child of value) collectLocalSourceReferences(child, fileRefs, seen);
    return;
  }
  const record = value as Record<string, unknown>;
  const sourceRef = record.sourceRef;
  if (sourceRef && typeof sourceRef === "object" && !Array.isArray(sourceRef)) {
    const source = sourceRef as Record<string, unknown>;
    if (LOCAL_FILE_SOURCE_KINDS.has(String(source.kind ?? "").toLowerCase())) {
      for (const key of ["fileRef", "ref", "id"]) {
        const ref = source[key];
        if (typeof ref === "string" && ref.trim()) fileRefs.add(ref.trim());
      }
    }
  }
  for (const child of Object.values(record)) collectLocalSourceReferences(child, fileRefs, seen);
}

function parseJsonValue(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function remapForkFileReferenceValue(
  value: unknown,
  aliases: Record<string, string>,
  seen = new WeakSet<object>(),
): boolean {
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    let changed = false;
    for (const child of value)
      changed = remapForkFileReferenceValue(child, aliases, seen) || changed;
    return changed;
  }

  const record = value as Record<string, unknown>;
  let changed = false;
  for (const [key, child] of Object.entries(record)) {
    if (key === "sourceRef" && child && typeof child === "object" && !Array.isArray(child)) {
      const source = child as Record<string, unknown>;
      if (!LOCAL_FILE_SOURCE_KINDS.has(String(source.kind ?? "").toLowerCase())) continue;
      for (const sourceKey of ["fileRef", "ref", "id"]) {
        const ref = source[sourceKey];
        if (typeof ref !== "string" || !Object.hasOwn(aliases, ref)) continue;
        source[sourceKey] = aliases[ref];
        changed = true;
      }
      changed = remapForkFileReferenceValue(source, aliases, seen) || changed;
    } else if (
      (key === "fileRef" || key === "file_ref") &&
      typeof child === "string" &&
      Object.hasOwn(aliases, child)
    ) {
      record[key] = aliases[child];
      changed = true;
    } else if ((key === "arguments" || key === "result") && typeof child === "string") {
      const parsed = parseJsonValue(child);
      if (parsed !== undefined && remapForkFileReferenceValue(parsed, aliases)) {
        record[key] = JSON.stringify(parsed);
        changed = true;
      }
    } else {
      changed = remapForkFileReferenceValue(child, aliases, seen) || changed;
    }
  }
  return changed;
}

export function remapForkFileReferences(
  messages: CanonicalMessage[],
  aliases: Record<string, string>,
): void {
  for (const message of messages) {
    remapForkFileReferenceValue(message, aliases);
    if (message.toolResult) {
      const parsedResult = parseJsonValue(message.toolResult.result);
      if (parsedResult !== undefined && remapForkFileReferenceValue(parsedResult, aliases)) {
        message.toolResult.result = JSON.stringify(parsedResult);
      }
      if (message.role === "tool") {
        const parsedContent = parseJsonValue(message.content);
        if (parsedContent !== undefined && remapForkFileReferenceValue(parsedContent, aliases)) {
          message.content = JSON.stringify(parsedContent);
        }
      }
    }
  }
}

export function conversationFileReferences(
  messages: readonly CanonicalMessage[],
  ownerWorkspaceId: string,
): string[] {
  const calls = new Map<string, NonNullable<CanonicalMessage["toolCalls"]>[number]>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) calls.set(call.id, call);
  }

  const fileRefs = new Set<string>();
  for (const message of messages) {
    const result = message.toolResult;
    if (!result) continue;
    const parsedResult = parseJsonValue(result.result);
    const resultRecord =
      parsedResult && typeof parsedResult === "object" && !Array.isArray(parsedResult)
        ? (parsedResult as Record<string, unknown>)
        : undefined;
    const failed =
      result.status === "failed" ||
      resultRecord?.ok === false ||
      Boolean(resultRecord?.error) ||
      ["failed", "error"].includes(String(resultRecord?.status ?? "").toLowerCase());
    const call = calls.get(result.toolCallId);
    const callArguments = call?.arguments;
    const targetWorkspaceId =
      call?.name.toLowerCase() === "file_system"
        ? String(callArguments?.workspaceId ?? "").trim()
        : "";
    if (targetWorkspaceId && targetWorkspaceId !== ownerWorkspaceId) continue;
    if (failed) {
      if (
        result.name.toLowerCase() === "file_system" &&
        resultRecord?.resultType === "file" &&
        resultRecord.saved === true &&
        typeof resultRecord.fileRef === "string"
      ) {
        collectFileReferences(parsedResult, fileRefs);
      } else if (
        result.name.toLowerCase() === "llm_process" &&
        resultRecord?.output &&
        typeof resultRecord.output === "object" &&
        !Array.isArray(resultRecord.output) &&
        (resultRecord.output as Record<string, unknown>).saved === true &&
        (resultRecord.output as Record<string, unknown>).file &&
        typeof (resultRecord.output as Record<string, unknown>).file === "object" &&
        typeof ((resultRecord.output as Record<string, unknown>).file as Record<string, unknown>)
          .fileRef === "string"
      ) {
        collectFileReferences((resultRecord.output as Record<string, unknown>).file, fileRefs);
      }
      continue;
    }
    if (result.name.toLowerCase() === "file_system") {
      collectFileReferences(parsedResult, fileRefs);
    }
    if (call) collectLocalSourceReferences(call.arguments, fileRefs);
  }
  return [...fileRefs];
}

function invalidateSerializedFileCursors(value: unknown): boolean {
  if (Array.isArray(value)) {
    let invalidated = false;
    for (const child of value) invalidated = invalidateSerializedFileCursors(child) || invalidated;
    return invalidated;
  }
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  let invalidated = false;
  for (const [key, child] of Object.entries(record)) {
    if (key === "nextCursor" && typeof child === "string" && child) {
      delete record[key];
      invalidated = true;
    } else {
      invalidated = invalidateSerializedFileCursors(child) || invalidated;
    }
  }
  if (invalidated && record.complete === false) record.cursorInvalidated = true;
  return invalidated;
}

export function invalidateForkFileCursors(messages: CanonicalMessage[]): void {
  const readCalls = new Set<string>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (
        call.name.toLowerCase() !== "file_system" ||
        String(call.arguments.action ?? "").toLowerCase() !== "read"
      ) {
        continue;
      }
      readCalls.add(call.id);
      delete call.arguments.cursor;
    }
  }

  for (const message of messages) {
    const result = message.toolResult;
    if (result?.name.toLowerCase() !== "file_system") continue;
    if (!readCalls.has(result.toolCallId)) continue;
    const parsedResult = parseJsonValue(result.result);
    if (parsedResult === undefined || !invalidateSerializedFileCursors(parsedResult)) continue;
    const serialized = JSON.stringify(parsedResult);
    const original = result.result;
    result.result = serialized;
    if (message.content === original) message.content = serialized;
    else {
      const parsedContent = parseJsonValue(message.content);
      if (parsedContent !== undefined && invalidateSerializedFileCursors(parsedContent)) {
        message.content = JSON.stringify(parsedContent);
      }
    }
  }
}
