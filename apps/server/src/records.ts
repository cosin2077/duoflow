import { readdir } from "node:fs/promises";
import path from "node:path";

import { ServerError } from "./errors";
import {
  atomicWriteJson,
  conversationStorageSegment,
  originStorageSegment,
  readJson,
  type UserStoragePaths,
} from "./storage";

function record(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ServerError(400, message);
  }
  return value as Record<string, unknown>;
}

function messages(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function messageText(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const content = (value as Record<string, unknown>).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (!part || typeof part !== "object" || Array.isArray(part)) return "";
      const item = part as Record<string, unknown>;
      return item.type === "image_url" ? "[图片]" : typeof item.text === "string" ? item.text : "";
    })
    .join(" ")
    .trim();
}

function isEmptyState(value: Record<string, unknown>): boolean {
  const conversations =
    value.convData && typeof value.convData === "object" && !Array.isArray(value.convData)
      ? (value.convData as Record<string, unknown>).conversations
      : undefined;
  return !(
    (conversations && typeof conversations === "object" && Object.keys(conversations).length > 0) ||
    (value.siteData &&
      typeof value.siteData === "object" &&
      Object.keys(value.siteData).length > 0) ||
    value.annotations !== undefined ||
    value.taskState !== undefined ||
    value.chatSettings !== undefined
  );
}

export async function dumpState(paths: UserStoragePaths, origin: string, payload: unknown) {
  if (!origin) throw new ServerError(400, "缺少 origin");
  const state = record(payload, "缺少 payload");
  const file = path.join(paths.state, originStorageSegment(origin), "state.json");
  const existing = await readJson(file);
  if (
    isEmptyState(state) &&
    existing &&
    typeof existing === "object" &&
    !Array.isArray(existing) &&
    !isEmptyState(existing as Record<string, unknown>)
  ) {
    return { ok: true as const, protected: true, origin };
  }
  const bytes = await atomicWriteJson(file, state);
  return { ok: true as const, origin, bytes };
}

export async function loadState(paths: UserStoragePaths, origin: string) {
  if (!origin) throw new ServerError(400, "缺少 origin");
  const payload = await readJson(
    path.join(paths.state, originStorageSegment(origin), "state.json"),
  );
  return payload === undefined
    ? { ok: true as const, found: false as const, origin }
    : { ok: true as const, found: true as const, origin, payload };
}

export async function dumpConversations(
  paths: UserStoragePaths,
  origin: string,
  input: unknown,
  timestamp: string,
) {
  if (!origin) throw new ServerError(400, "缺少 origin");
  const conversations = record(input, "缺少 conversations");
  const originDirectory = path.join(paths.conversations, originStorageSegment(origin));
  const written: string[] = [];
  const protectedIds: string[] = [];
  for (const [conversationId, rawConversation] of Object.entries(conversations)) {
    const conversation = record(rawConversation, "会话格式无效");
    const file = path.join(
      originDirectory,
      conversationStorageSegment(conversationId),
      "conversation.json",
    );
    const entry = {
      origin,
      ts: timestamp,
      convId: conversationId,
      name: typeof conversation.name === "string" ? conversation.name : "",
      title: typeof conversation.title === "string" ? conversation.title : "",
      createdAt: conversation.createdAt ?? 0,
      updatedAt: conversation.updatedAt ?? 0,
      messages: messages(conversation.messages),
    };
    const previous = await readJson(file);
    const previousMessages =
      previous && typeof previous === "object" && !Array.isArray(previous)
        ? messages((previous as Record<string, unknown>).messages)
        : [];
    if (entry.messages.length === 0 && previousMessages.length > 0) {
      protectedIds.push(conversationId);
      continue;
    }
    await atomicWriteJson(file, entry);
    written.push(conversationId);
  }
  return { ok: true as const, origin, written, protected: protectedIds, count: written.length };
}

async function originDirectories(paths: UserStoragePaths, origin?: string): Promise<string[]> {
  if (origin) return [path.join(paths.conversations, originStorageSegment(origin))];
  return (await readdir(paths.conversations, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(paths.conversations, entry.name));
}

async function conversationRecords(paths: UserStoragePaths, origin?: string) {
  const records: Array<Record<string, unknown>> = [];
  for (const originDirectory of await originDirectories(paths, origin)) {
    const sessions = await readdir(originDirectory, { withFileTypes: true }).catch(() => []);
    for (const session of sessions) {
      if (!session.isDirectory()) continue;
      const value = await readJson(path.join(originDirectory, session.name, "conversation.json"));
      if (value && typeof value === "object" && !Array.isArray(value)) {
        records.push(value as Record<string, unknown>);
      }
    }
  }
  return records;
}

export async function getConversation(
  paths: UserStoragePaths,
  conversationId: string,
  origin?: string,
) {
  if (!conversationId) throw new ServerError(400, "缺少 convId");
  const found = (await conversationRecords(paths, origin)).find(
    (value) => value.convId === conversationId,
  );
  if (!found) return { ok: true as const, found: false as const, convId: conversationId };
  const storedMessages = messages(found.messages);
  return {
    ok: true as const,
    found: true as const,
    origin: found.origin,
    ts: found.ts,
    id: found.convId,
    name: found.name,
    title: found.title,
    createdAt: found.createdAt,
    updatedAt: found.updatedAt,
    messageCount: storedMessages.length,
    messages: storedMessages,
  };
}

export async function searchConversations(
  paths: UserStoragePaths,
  query: string,
  origin?: string,
  limit = 10,
) {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) throw new ServerError(400, "缺少 query");
  const results: Array<Record<string, unknown>> = [];
  for (const conversation of await conversationRecords(paths, origin)) {
    const title = typeof conversation.title === "string" ? conversation.title : "";
    const name = typeof conversation.name === "string" ? conversation.name : "";
    const storedMessages = messages(conversation.messages);
    const matches = storedMessages
      .map((message) => messageText(message))
      .filter((text) => text.toLowerCase().includes(normalizedQuery))
      .slice(0, 3);
    if (
      !`${String(conversation.convId ?? "")} ${name} ${title}`
        .toLowerCase()
        .includes(normalizedQuery) &&
      matches.length === 0
    ) {
      continue;
    }
    results.push({
      origin: conversation.origin,
      convId: conversation.convId,
      name,
      title,
      matches,
    });
    if (results.length >= Math.min(Math.max(limit, 1), 20)) break;
  }
  return { ok: true as const, query, count: results.length, results };
}
