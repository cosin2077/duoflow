import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  domainError,
  type ToolCall,
  ToolCallSchema,
} from "@web-assist/contracts";

import type { SessionStorageArea } from "./grants";

const STORAGE_PREFIX = "web-assist.tool-call-arguments.";

function storageKey(toolCallId: ToolCall["id"]): string {
  return `${STORAGE_PREFIX}${toolCallId}`;
}

function protectedHeaders(
  call: Pick<ToolCall, "name" | "arguments">,
): unknown {
  if (call.name !== "download_file" && call.name !== "llm_process") return undefined;
  const arguments_ = call.arguments;
  if (call.name === "llm_process") {
    return Object.hasOwn(arguments_, "headers") ? arguments_.headers : undefined;
  }
  const headers = arguments_.headers;
  if (headers === null || typeof headers !== "object" || Array.isArray(headers)) return undefined;
  const filtered = Object.fromEntries(
    Object.entries(headers).filter(
      ([name, value]) =>
        name.trim() &&
        (call.name === "llm_process" || (value != null && String(value).trim())),
    ),
  );
  return Object.keys(filtered).length === 0 ? undefined : filtered;
}

function redactArguments(call: Pick<ToolCall, "name" | "arguments">): Record<string, unknown> {
  const headers = protectedHeaders(call);
  if (headers === undefined) return call.arguments;
  const { headers: _, ...visible } = call.arguments;
  const headerNames =
    headers !== null && typeof headers === "object" && !Array.isArray(headers)
      ? Object.keys(headers as Record<string, unknown>)
      : [];
  return { ...visible, headerNames };
}

export function createSessionToolCallProtection(storage: SessionStorageArea) {
  return {
    async protect(call: ToolCall): Promise<ToolCall> {
      const headers = protectedHeaders(call);
      if (headers === undefined) return call;
      await storage.set({ [storageKey(call.id)]: headers });
      return ToolCallSchema.parse({ ...call, arguments: redactArguments(call) });
    },

    async restore(call: ToolCall): Promise<ToolCall> {
      if (
        (call.name !== "download_file" && call.name !== "llm_process") ||
        !Array.isArray(call.arguments.headerNames) ||
        call.arguments.headers !== undefined
      ) {
        return call;
      }
      const key = storageKey(call.id);
      const stored = (await storage.get(key))[key];
      if (call.name === "llm_process") {
        if (stored === undefined) {
          throw domainError("INVALID_CONFIGURATION", "受保护的 LLM headers 已过期，请重新发起调用");
        }
        const { headerNames: _, ...arguments_ } = call.arguments;
        return ToolCallSchema.parse({ ...call, arguments: { ...arguments_, headers: stored } });
      }
      if (stored === null || typeof stored !== "object" || Array.isArray(stored)) {
        throw domainError("INVALID_CONFIGURATION", "受保护的下载请求参数已过期，请重新发起下载");
      }
      const { headerNames: _, ...arguments_ } = call.arguments;
      return ToolCallSchema.parse({ ...call, arguments: { ...arguments_, headers: stored } });
    },

    sanitizeMessage(message: CanonicalMessage): CanonicalMessage {
      if (message.toolCalls === undefined) return message;
      return CanonicalMessageSchema.parse({
        ...message,
        toolCalls: message.toolCalls.map((call) => ({
          ...call,
          arguments: redactArguments(call),
        })),
      });
    },

    clear(toolCallId: ToolCall["id"]): Promise<void> {
      return storage.remove(storageKey(toolCallId));
    },
  };
}
