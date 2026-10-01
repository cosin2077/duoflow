import {
  type Conversation,
  ConversationIdSchema,
  ConversationSchema,
  domainError,
  GlobalJsonDirectoryBaselineSchema,
} from "@web-assist/contracts";
import { z } from "zod";

import type { WebAssistDatabase } from "../../platform/storage/database";
import type { ToolExecutionContext } from "../tools/registry";
import {
  assertGlobalMutationNotAborted,
  withAbortableGlobalStateTransaction,
  withGlobalStateMutationLock,
} from "./global-state-mutation-lock";

const STORE_KEY = "web-assist:global-json:v1";
const MAX_ITEM_CHARS = 128 * 1024;
const MAX_TOTAL_CHARS = 2 * 1024 * 1024;
const DEFAULT_READ_CHARS = 8_000;
const MAX_READ_CHARS = 20_000;
const MAX_DESCRIPTION_CHARS = 160;

const GlobalJsonRecordSchema = z
  .object({
    description: z.string().max(MAX_DESCRIPTION_CHARS),
    revision: z.number().int().positive(),
    updatedAt: z.number().int().nonnegative(),
    value: z.unknown(),
    size: z.number().int().nonnegative(),
  })
  .strict();
const GlobalJsonTreeSchema = z.record(z.string(), z.record(z.string(), GlobalJsonRecordSchema));
const NamespaceTreeSchema = z.record(z.string(), GlobalJsonRecordSchema);

const pageOptions = {
  offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  limit: z.number().int().min(1).max(100).optional(),
};

export const GlobalJsonActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("info") }).strict(),
  z
    .object({
      action: z.literal("list"),
      namespace: z.string().max(256).optional(),
      ...pageOptions,
    })
    .strict(),
  z
    .object({
      action: z.literal("search"),
      namespace: z.string().max(256).optional(),
      query: z.string().trim().min(1).max(8_192),
      ...pageOptions,
    })
    .strict(),
  z
    .object({
      action: z.literal("read"),
      namespace: z.string().min(1).max(256),
      key: z.string().min(1).max(120),
      offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
      maxChars: z.number().int().min(1).max(MAX_READ_CHARS).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("write"),
      namespace: z.string().min(1).max(256),
      key: z.string().min(1).max(120),
      value: z.string().max(MAX_ITEM_CHARS),
      description: z.string().max(MAX_DESCRIPTION_CHARS).optional(),
      expectedRevision: z
        .string()
        .regex(/^(?:0|[1-9][0-9]*)$/u)
        .optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("remove"),
      namespace: z.string().min(1).max(256),
      key: z.string().min(1).max(120),
      expectedRevision: z.string().regex(/^(?:0|[1-9][0-9]*)$/u),
    })
    .strict(),
  z.object({ action: z.literal("link_task"), namespace: z.string().min(1).max(256) }).strict(),
]);

export type GlobalJsonAction = z.infer<typeof GlobalJsonActionSchema>;

type GlobalJsonContext = Pick<
  ToolExecutionContext,
  "site" | "conversationId" | "surface" | "signal" | "verifyLease"
>;
type GlobalJsonRecord = z.infer<typeof GlobalJsonRecordSchema>;
type GlobalJsonTree = z.infer<typeof GlobalJsonTreeSchema>;
type GlobalJsonDirectoryBaseline = z.infer<typeof GlobalJsonDirectoryBaselineSchema>;

const DIRECTORY_PROMPT_MAX_CHARS = 1_500;
const DIRECTORY_STATUS_MAX_CHARS = 180;

function namespaceValue(value: string): string {
  const name = value.trim();
  if (name === "global") return name;
  if (name.startsWith("site:")) {
    const origin = name.slice("site:".length);
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw domainError("INVALID_MESSAGE", "site namespace 必须是完整 HTTP(S) origin");
    }
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.origin !== origin ||
      url.username ||
      url.password
    ) {
      throw domainError("INVALID_MESSAGE", "site namespace 必须是完整 HTTP(S) origin");
    }
    return name;
  }
  if (/^task:[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(name)) return name;
  throw domainError("INVALID_MESSAGE", "namespace 必须是 global、site:<origin> 或 task:<taskId>");
}

function keyValue(value: string): string {
  const key = value.trim();
  if (
    !/^(?:_meta|[A-Za-z0-9][A-Za-z0-9._-]{0,119})$/u.test(key) ||
    ["__proto__", "constructor", "prototype"].includes(key)
  ) {
    throw domainError("INVALID_MESSAGE", "key 只能包含字母、数字、点、下划线或连字符");
  }
  return key;
}

function parseTree(value: unknown): GlobalJsonTree {
  if (value === undefined) return {};
  const result = GlobalJsonTreeSchema.safeParse(value);
  if (!result.success) throw domainError("INTERNAL", "全局 JSON 存储结构损坏");
  return result.data;
}

function metadata(namespace: string, key: string, record: GlobalJsonRecord) {
  return {
    namespace,
    key,
    description: record.description,
    size: record.size,
    updatedAt: record.updatedAt,
    revision: String(record.revision),
  };
}

function expectedRevision(value: string | undefined): number | null {
  if (value === undefined) return null;
  const revision = Number(value);
  return Number.isSafeInteger(revision) ? revision : null;
}

function directory(tree: GlobalJsonTree) {
  return Object.keys(tree)
    .sort()
    .flatMap((namespace) => {
      try {
        if (namespaceValue(namespace) !== namespace) return [];
      } catch {
        return [];
      }
      const entries = NamespaceTreeSchema.parse(tree[namespace]);
      const items = Object.keys(entries)
        .sort()
        .flatMap((key) => {
          try {
            if (keyValue(key) !== key) return [];
          } catch {
            return [];
          }
          return [metadata(namespace, key, entries[key] as GlobalJsonRecord)];
        });
      const meta = entries._meta?.value;
      const description =
        meta && typeof meta === "object" && !Array.isArray(meta)
          ? String(
              (meta as Record<string, unknown>).description ??
                (meta as Record<string, unknown>).title ??
                "",
            ).slice(0, MAX_DESCRIPTION_CHARS)
          : "";
      return [{ namespace, count: items.length, description, items }];
    });
}

function relevantNamespaces(conversation: {
  globalJsonTaskId?: string | undefined;
  siteOrigin?: string | undefined;
}): string[] {
  const namespaces: string[] = [];
  const taskId = String(conversation.globalJsonTaskId ?? "").trim();
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/u.test(taskId)) {
    namespaces.push(`task:${taskId}`);
  }
  const siteOrigin = String(conversation.siteOrigin ?? "");
  try {
    const url = new URL(siteOrigin);
    if (["http:", "https:"].includes(url.protocol) && url.origin === siteOrigin) {
      namespaces.push(`site:${siteOrigin}`);
    }
  } catch {
    // Conversations without an HTTP(S) origin still receive global workspace context.
  }
  namespaces.push("global");
  return namespaces;
}

function boundedCount(value: unknown): number {
  const number = Number(value);
  return Number.isSafeInteger(number) ? Math.min(1_000_000, Math.max(0, number)) : 0;
}

function statusText(value: unknown, maxChars: number): string {
  return String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, maxChars);
}

function parseBaseline(value: unknown): GlobalJsonDirectoryBaseline | undefined {
  const parsed = GlobalJsonDirectoryBaselineSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const namespaces = parsed.data.namespaces.flatMap((entry) => {
    try {
      if (namespaceValue(entry.namespace) !== entry.namespace) return [];
    } catch {
      return [];
    }
    return [
      {
        ...entry,
        items: entry.items.filter((item) => {
          try {
            return keyValue(item.key) === item.key;
          } catch {
            return false;
          }
        }),
      },
    ];
  });
  return { ...parsed.data, namespaces };
}

export function globalJsonDirectoryPrompt(value: unknown): string {
  const baseline = parseBaseline(value);
  if (!baseline) return "";
  if (
    baseline.namespaces.length === 0 &&
    baseline.siteNamespaceCount === 0 &&
    baseline.taskNamespaceCount === 0
  ) {
    return "";
  }
  const payload = {
    namespaces: baseline.namespaces.map((entry) => ({
      namespace: entry.namespace,
      count: entry.count,
      keys: entry.items.map(({ key }) => key),
    })),
    siteNamespaces: baseline.siteNamespaceCount,
    taskNamespaces: baseline.taskNamespaceCount,
  };
  let serialized = JSON.stringify(payload);
  while (serialized.length > DIRECTORY_PROMPT_MAX_CHARS) {
    const row = [...payload.namespaces].reverse().find((entry) => entry.keys.length > 0);
    if (!row) break;
    row.keys.pop();
    serialized = JSON.stringify(payload);
  }
  if (serialized.length > DIRECTORY_PROMPT_MAX_CHARS) {
    serialized = JSON.stringify({
      siteNamespaces: payload.siteNamespaces,
      taskNamespaces: payload.taskNamespaces,
    });
  }
  return `共享 JSON 目录（本会话首次运行时的导航快照，仅含空间名、键名和数量）：\n${serialized}\n需要当前目录、条目说明或正文时用 file_system(scope="global") 的 list/search/read 按需获取。`;
}

function totalCharacters(tree: GlobalJsonTree): number {
  return Object.values(tree).reduce(
    (total, entries) =>
      total +
      Object.values(entries).reduce((namespaceTotal, record) => namespaceTotal + record.size, 0),
    0,
  );
}

export class GlobalJsonFileSystem {
  constructor(
    private readonly database: WebAssistDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async captureDirectoryBaseline(
    conversation: Pick<Conversation, "globalJsonTaskId" | "siteOrigin">,
  ): Promise<GlobalJsonDirectoryBaseline> {
    const capturedAt = this.now();
    try {
      const spaces = directory(await this.readTree());
      const all = spaces;
      const byName = new Map(all.map((space) => [space.namespace, space]));
      let remaining = 15;
      const namespaces: GlobalJsonDirectoryBaseline["namespaces"] = [];
      for (const name of relevantNamespaces(conversation)) {
        const current = byName.get(name);
        if (!current) continue;
        const items = [...current.items]
          .sort((left, right) => Number(right.updatedAt) - Number(left.updatedAt))
          .slice(0, Math.min(5, remaining))
          .map((item) => ({
            key: item.key,
            description: statusText(item.description, 80),
            revision: boundedCount(item.revision),
          }));
        remaining -= items.length;
        namespaces.push({
          namespace: name,
          description: statusText(current.description, 80),
          count: boundedCount(current.count),
          items,
        });
      }
      return GlobalJsonDirectoryBaselineSchema.parse({
        version: 1,
        capturedAt,
        namespaces,
        siteNamespaceCount: all.filter((space) => space.namespace.startsWith("site:")).length,
        taskNamespaceCount: all.filter((space) => space.namespace.startsWith("task:")).length,
      });
    } catch {
      return GlobalJsonDirectoryBaselineSchema.parse({
        version: 1,
        capturedAt,
        error: true,
        namespaces: [],
        siteNamespaceCount: 0,
        taskNamespaceCount: 0,
      });
    }
  }

  async projectDirectoryUpdates(
    conversation: Pick<
      Conversation,
      "globalJsonDirectoryBaseline" | "globalJsonTaskId" | "siteOrigin"
    >,
  ): Promise<string[]> {
    const baseline = parseBaseline(conversation.globalJsonDirectoryBaseline);
    if (!baseline) return [];
    let all: ReturnType<typeof directory>;
    try {
      all = directory(await this.readTree());
    } catch {
      return ["目录暂不可读，请稍后重新 list"];
    }
    const currentByName = new Map(all.map((space) => [space.namespace, space]));
    const originalByName = new Map(baseline.namespaces.map((space) => [space.namespace, space]));
    const changes: string[] = [];
    if (baseline.error) changes.push("目录现已可读，请 list 查看");
    for (const name of relevantNamespaces(conversation)) {
      const current = currentByName.get(name);
      const original = originalByName.get(name);
      if (!current && original) {
        changes.push(`${name} 已移除，请重新 list`);
        continue;
      }
      if (!current) continue;
      if (name.startsWith("task:") && !original && current.items.length > 0) {
        changes.push(`当前任务 ${name} 有 ${current.count} 条资料，可按需 list`);
        continue;
      }
      if (original && original.count !== current.count) {
        changes.push(`${name} 条目数由 ${original.count} 变为 ${current.count}，请 list 核实`);
      }
      const originalItems = new Map((original?.items ?? []).map((item) => [item.key, item]));
      for (const item of current.items) {
        const before = originalItems.get(item.key);
        if (
          before &&
          before.revision === boundedCount(item.revision) &&
          before.description === statusText(item.description, 80)
        ) {
          continue;
        }
        if (!before && original && Number(item.updatedAt) < baseline.capturedAt) continue;
        const label = before ? "已更新" : original ? "新增或变动" : "新增";
        changes.push(
          `${name}/${item.key} ${label}${item.description ? `：${statusText(item.description, 80)}` : ""}`,
        );
      }
      for (const item of original?.items ?? []) {
        if (!current.items.some(({ key }) => key === item.key)) {
          changes.push(`${name}/${item.key} 已移除`);
        }
      }
    }
    const siteCount = all.filter((space) => space.namespace.startsWith("site:")).length;
    const taskCount = all.filter((space) => space.namespace.startsWith("task:")).length;
    if (siteCount !== baseline.siteNamespaceCount) {
      changes.push(`站点空间数由 ${baseline.siteNamespaceCount} 变为 ${siteCount}`);
    }
    if (taskCount !== baseline.taskNamespaceCount) {
      changes.push(`任务空间数由 ${baseline.taskNamespaceCount} 变为 ${taskCount}`);
    }
    const projected: string[] = [];
    for (const change of changes) {
      if (projected.length >= 4) break;
      const candidate = [...projected, statusText(change, DIRECTORY_STATUS_MAX_CHARS)];
      if (JSON.stringify(candidate).length > 1_000) break;
      projected.push(candidate.at(-1) ?? "");
    }
    if (changes.length > projected.length) {
      projected.push(`另有 ${changes.length - projected.length} 项变化，请 list 查看`);
    }
    return projected;
  }

  async execute(
    input: GlobalJsonAction,
    context: GlobalJsonContext,
  ): Promise<Record<string, unknown>> {
    if (input.action === "link_task") return this.linkTask(input.namespace, context);
    if (context.surface === "subagent") {
      throw domainError("PERMISSION_DENIED", "子代理不能访问全局 JSON 工作区");
    }
    if (input.action === "info") {
      const spaces = directory(await this.readTree());
      return {
        ok: true,
        scope: "global",
        namespaceCount: spaces.length,
        itemCount: spaces.reduce((sum, space) => sum + space.count, 0),
        maxItemChars: MAX_ITEM_CHARS,
        maxTotalChars: MAX_TOTAL_CHARS,
      };
    }
    if (input.action === "list") {
      const tree = await this.readTree();
      const value = input.namespace?.trim();
      const namespace = value ? namespaceValue(value) : undefined;
      const spaces = directory(tree);
      const items = namespace
        ? (spaces.find((space) => space.namespace === namespace)?.items ?? [])
        : spaces.map(({ namespace: name, count, description }) => ({
            namespace: name,
            count,
            description,
          }));
      return this.page(
        items,
        input.offset,
        input.limit,
        namespace === undefined ? {} : { namespace },
      );
    }
    if (input.action === "search") {
      const tree = await this.readTree();
      const value = input.namespace?.trim();
      const namespace = value ? namespaceValue(value) : undefined;
      const query = input.query.trim().toLocaleLowerCase();
      const items = directory(tree)
        .filter((space) => namespace === undefined || space.namespace === namespace)
        .flatMap((space) =>
          space.items.filter((item) =>
            `${space.namespace} ${space.description} ${item.key} ${item.description}`
              .toLocaleLowerCase()
              .includes(query),
          ),
        );
      return this.page(items, input.offset, input.limit, { query });
    }
    if (input.action === "read") {
      const namespace = namespaceValue(input.namespace);
      const key = keyValue(input.key);
      const record = (await this.readTree())[namespace]?.[key];
      if (!record)
        return { ok: false, code: "not_found", error: "全局 JSON 条目不存在", namespace, key };
      const content = JSON.stringify(record.value);
      if (typeof content !== "string") {
        return { ok: false, code: "storage_corrupt", error: "全局 JSON 条目内容无效" };
      }
      const offset = input.offset ?? 0;
      const maxChars = input.maxChars ?? DEFAULT_READ_CHARS;
      const chunk = content.slice(offset, offset + maxChars);
      const nextOffset = offset + chunk.length < content.length ? offset + chunk.length : null;
      return {
        ok: true,
        ...metadata(namespace, key, record),
        totalChars: content.length,
        offset,
        content: chunk,
        truncated: nextOffset !== null,
        nextOffset,
      };
    }
    if (input.action === "write") return this.write(input, context);
    return this.remove(input, context);
  }

  private async readTree(): Promise<GlobalJsonTree> {
    const stored = await this.database.globalState.get(STORE_KEY);
    return parseTree(stored?.value);
  }

  private page(items: unknown[], offset = 0, limit = 15, extra: Record<string, unknown> = {}) {
    const page = items.slice(offset, offset + limit);
    return {
      ok: true,
      ...extra,
      total: items.length,
      items: page,
      nextOffset: offset + page.length < items.length ? offset + page.length : null,
    };
  }

  private async write(
    input: Extract<GlobalJsonAction, { action: "write" }>,
    context: GlobalJsonContext,
  ): Promise<Record<string, unknown>> {
    const namespace = namespaceValue(input.namespace);
    const key = keyValue(input.key);
    let parsedValue: unknown;
    try {
      parsedValue = JSON.parse(input.value) as unknown;
    } catch {
      return { ok: false, code: "invalid_arguments", error: "value 不是有效 JSON 文本" };
    }
    const serialized = JSON.stringify(parsedValue);
    if (serialized.length > MAX_ITEM_CHARS) {
      return { ok: false, code: "too_large", error: `JSON 内容超过 ${MAX_ITEM_CHARS} 字符上限` };
    }
    const revision = expectedRevision(input.expectedRevision);
    const timestamp = this.now();
    const result = await withGlobalStateMutationLock(this.database, context, async () =>
      withAbortableGlobalStateTransaction(this.database, context, async () => {
        assertGlobalMutationNotAborted(context.signal);
        const stored = await this.database.globalState.get(STORE_KEY);
        const tree = parseTree(stored?.value);
        const current = tree[namespace]?.[key];
        if (
          (current && (revision === null || revision !== current.revision)) ||
          (!current && input.expectedRevision !== undefined && revision !== 0)
        ) {
          return {
            ok: false,
            code: "revision_conflict",
            error: "写入前先读取当前条目并传入 expectedRevision",
            actualRevision: String(current?.revision ?? 0),
          };
        }
        const next: GlobalJsonRecord = {
          description: input.description ?? current?.description ?? "",
          revision: (current?.revision ?? 0) + 1,
          updatedAt: timestamp,
          value: parsedValue,
          size: serialized.length,
        };
        const nextTree: GlobalJsonTree = {
          ...tree,
          [namespace]: { ...(tree[namespace] ?? {}), [key]: next },
        };
        if (totalCharacters(nextTree) > MAX_TOTAL_CHARS) {
          return {
            ok: false,
            code: "too_large",
            error: `全局 JSON 工作区超过 ${MAX_TOTAL_CHARS} 字符上限`,
          };
        }
        assertGlobalMutationNotAborted(context.signal);
        await this.database.globalState.put({
          key: STORE_KEY,
          value: nextTree,
          updatedAt: timestamp,
        });
        return { ok: true, ...metadata(namespace, key, next), created: current === undefined };
      }),
    );
    if (result.ok && namespace.startsWith("task:")) {
      try {
        await this.linkTask(namespace, context);
      } catch (error) {
        return {
          ...result,
          taskLinkError: error instanceof Error ? error.message : "task link failed",
        };
      }
    }
    return result;
  }

  private async remove(
    input: Extract<GlobalJsonAction, { action: "remove" }>,
    context: GlobalJsonContext,
  ): Promise<Record<string, unknown>> {
    const namespace = namespaceValue(input.namespace);
    const key = keyValue(input.key);
    const revision = expectedRevision(input.expectedRevision);
    const result = await withGlobalStateMutationLock(this.database, context, async () =>
      withAbortableGlobalStateTransaction(this.database, context, async () => {
        assertGlobalMutationNotAborted(context.signal);
        const stored = await this.database.globalState.get(STORE_KEY);
        const tree = parseTree(stored?.value);
        const current = tree[namespace]?.[key];
        if (!current) return { ok: false, code: "not_found", error: "全局 JSON 条目不存在" };
        if (revision === null || current.revision !== revision) {
          return {
            ok: false,
            code: "revision_conflict",
            error: "删除前先读取当前条目并传入 expectedRevision",
            actualRevision: String(current.revision),
          };
        }
        const nextTree: GlobalJsonTree = { ...tree, [namespace]: { ...tree[namespace] } };
        delete nextTree[namespace]?.[key];
        if (Object.keys(nextTree[namespace] ?? {}).length === 0) delete nextTree[namespace];
        assertGlobalMutationNotAborted(context.signal);
        await this.database.globalState.put({
          key: STORE_KEY,
          value: nextTree,
          updatedAt: this.now(),
        });
        return { ok: true, namespace, key, removed: true };
      }),
    );
    return result;
  }

  private async linkTask(namespaceInput: string, context: GlobalJsonContext) {
    const namespace = namespaceValue(namespaceInput);
    if (!namespace.startsWith("task:")) {
      throw domainError("INVALID_MESSAGE", "link_task 只能关联 task:<taskId> namespace");
    }
    if (context.surface !== "agent" || !context.conversationId) {
      throw domainError("PERMISSION_DENIED", "任务空间只能关联主 Agent 当前会话");
    }
    const taskId = namespace.slice("task:".length);
    const conversationId = ConversationIdSchema.parse(context.conversationId);
    await this.database.transaction(
      "rw",
      [this.database.globalState, this.database.conversations],
      async () => {
        const [stored, conversation] = await Promise.all([
          this.database.globalState.get(STORE_KEY),
          this.database.conversations.get(conversationId),
        ]);
        const tree = parseTree(stored?.value);
        if (!tree[namespace] || Object.keys(tree[namespace] ?? {}).length === 0) {
          throw domainError("NOT_FOUND", "先 list/search 找到已有 task namespace");
        }
        if (!conversation) throw domainError("NOT_FOUND", "当前会话不存在");
        const parsed = ConversationSchema.parse(conversation);
        if (parsed.globalJsonTaskId === taskId) return;
        await this.database.conversations.put(
          ConversationSchema.parse({
            ...parsed,
            globalJsonTaskId: taskId,
            revision: parsed.revision + 1,
            updatedAt: this.now(),
          }),
        );
      },
    );
    return { ok: true, namespace, linked: true };
  }
}
