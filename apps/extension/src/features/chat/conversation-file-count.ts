import type { CanonicalMessage } from "@web-assist/contracts";

import { isInternalWorkspacePath } from "./file-visibility";

const FILE_TOOLS = new Set(["file_system", "create_file", "llm_process", "read_result"]);

interface FileIdentity {
  fileRef?: string;
  path?: string;
}

function collectIdentities(value: unknown, identities: FileIdentity[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectIdentities(item, identities);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  const fileRef = typeof record.fileRef === "string" ? record.fileRef.trim() : "";
  const path = typeof record.path === "string" ? record.path.trim() : "";
  if (fileRef || path)
    identities.push({ ...(fileRef ? { fileRef } : {}), ...(path ? { path } : {}) });
  for (const nested of Object.values(record)) collectIdentities(nested, identities);
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

export function conversationFileCount(messages: readonly CanonicalMessage[]): number {
  const identities: FileIdentity[] = [];
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      if (FILE_TOOLS.has(call.name)) collectIdentities(call.arguments, identities);
    }
    const result = message.toolResult;
    if (result && FILE_TOOLS.has(result.name))
      collectIdentities(parseJson(result.result), identities);
  }
  const internalRefs = new Set(
    identities
      .filter((identity) => isInternalWorkspacePath(identity.path))
      .map((identity) => identity.fileRef)
      .filter(Boolean),
  );
  const fileRefs = new Set<string>();
  const aliasedPaths = new Set<string>();
  const standalonePaths = new Set<string>();
  for (const identity of identities) {
    if (
      isInternalWorkspacePath(identity.path) ||
      (identity.fileRef && internalRefs.has(identity.fileRef))
    )
      continue;
    if (identity.fileRef) {
      fileRefs.add(identity.fileRef);
      if (identity.path) aliasedPaths.add(identity.path);
    } else if (identity.path) {
      standalonePaths.add(identity.path);
    }
  }
  for (const path of aliasedPaths) standalonePaths.delete(path);
  return fileRefs.size + standalonePaths.size;
}
