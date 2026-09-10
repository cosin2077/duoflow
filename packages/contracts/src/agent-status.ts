import { z } from "zod";

const MAX_FOCUS_CHARS = 220;
const MAX_TODO_ITEMS = 8;
const MAX_TODO_TEXT_CHARS = 180;
const MAX_TODO_ID_CHARS = 80;
const MAX_RECENT_ITEMS = 3;
const MAX_RECENT_TEXT_CHARS = 180;
const MAX_COUNTERS = 8;
const MAX_COUNTER_NAME_CHARS = 60;
const MAX_COUNTER_VALUE = 1_000_000;
const RESERVED_COUNTER_NAMES = new Set(["__proto__", "constructor", "prototype"]);

export const AgentStatusTodoStateSchema = z.enum([
  "pending",
  "in_progress",
  "completed",
  "cancelled",
]);

export const AgentStatusTodoSchema = z
  .object({
    id: z.string().trim().min(1).max(MAX_TODO_ID_CHARS),
    text: z.string().trim().min(1).max(MAX_TODO_TEXT_CHARS),
    status: AgentStatusTodoStateSchema,
  })
  .strict();

export const AgentStatusNotebookSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    focus: z.string().max(MAX_FOCUS_CHARS),
    todo: z.array(AgentStatusTodoSchema).max(MAX_TODO_ITEMS),
    recent: z.array(z.string().trim().min(1).max(MAX_RECENT_TEXT_CHARS)).max(MAX_RECENT_ITEMS),
    counters: z
      .record(
        z.string().trim().min(1).max(MAX_COUNTER_NAME_CHARS),
        z.number().int().min(0).max(MAX_COUNTER_VALUE),
      )
      .refine((value) => Object.keys(value).length <= MAX_COUNTERS, {
        message: "Agent status counters are limited to eight entries",
      }),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();

export const AgentStatusActionSchema = z.enum(["merge", "replace", "clear"]);

const AgentStatusTodoInputSchema = z
  .object({
    id: z.string().optional(),
    text: z.string().optional(),
    title: z.string().optional(),
    status: AgentStatusTodoStateSchema.optional(),
  })
  .strict();

export const AgentStatusPatchSchema = z
  .object({
    action: AgentStatusActionSchema.default("merge"),
    focus: z.string().max(MAX_FOCUS_CHARS).optional(),
    todo: z.array(AgentStatusTodoInputSchema).max(MAX_TODO_ITEMS).optional(),
    recent: z.array(z.string()).max(MAX_RECENT_ITEMS).optional(),
    counters: z.record(z.string(), z.number()).optional(),
    expected_revision: z.number().int().nonnegative().optional(),
  })
  .strict();

export type AgentStatusTodoState = z.infer<typeof AgentStatusTodoStateSchema>;
export type AgentStatusTodo = z.infer<typeof AgentStatusTodoSchema>;
export type AgentStatusNotebook = z.infer<typeof AgentStatusNotebookSchema>;
export type AgentStatusAction = z.infer<typeof AgentStatusActionSchema>;
export type AgentStatusPatch = z.infer<typeof AgentStatusPatchSchema>;

export type AgentStatusUpdateResult =
  | {
      ok: true;
      revision: number;
      status: AgentStatusNotebook;
      fields: Array<"focus" | "todo" | "recent" | "counters">;
    }
  | {
      ok: false;
      code: "status_conflict" | "invalid_status" | "not_found";
      error: string;
      currentRevision?: number;
    };

function statusText(value: unknown, max: number): string {
  if (value === undefined || value === null) return "";
  return String(value).replace(/\s+/gu, " ").trim().slice(0, max);
}

function sourceRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.keys(value).map((key) => [key, (value as Record<string, unknown>)[key]]),
  );
}

function finiteNumber(value: unknown): number | undefined {
  try {
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  } catch {
    return undefined;
  }
}

function normalizeCounterEntries(value: unknown): Record<string, number> {
  const source = sourceRecord(value);
  const counters: Array<[string, number]> = [];
  for (const key of Object.keys(source).slice(0, MAX_COUNTERS)) {
    const name = statusText(key, MAX_COUNTER_NAME_CHARS);
    const count = finiteNumber(source[key]);
    if (!name || RESERVED_COUNTER_NAMES.has(name) || count === undefined || count < 0) continue;
    counters.push([name, Math.min(Math.floor(count), MAX_COUNTER_VALUE)]);
  }
  return Object.fromEntries(counters);
}

function normalizeTodo(value: unknown): AgentStatusTodo[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item, index) => {
      const object = sourceRecord(item);
      const text = statusText(
        object.text || object.title || (typeof item === "string" ? item : ""),
        MAX_TODO_TEXT_CHARS,
      );
      if (!text) return undefined;
      const candidateStatus = String(object.status || "pending");
      const status = AgentStatusTodoStateSchema.safeParse(candidateStatus).success
        ? (candidateStatus as AgentStatusTodoState)
        : "pending";
      return {
        id: statusText(object.id || `todo_${index + 1}`, MAX_TODO_ID_CHARS),
        text,
        status,
      } satisfies AgentStatusTodo;
    })
    .filter((item): item is AgentStatusTodo => item !== undefined)
    .slice(0, MAX_TODO_ITEMS);
}

export function normalizeAgentStatusNotebook(value: unknown): AgentStatusNotebook {
  const source = sourceRecord(value);
  const revisionNumber = finiteNumber(source.revision);
  const updatedAtNumber = finiteNumber(source.updatedAt);
  return AgentStatusNotebookSchema.parse({
    revision: revisionNumber === undefined ? 0 : Math.max(0, Math.floor(revisionNumber)),
    focus: statusText(source.focus, MAX_FOCUS_CHARS),
    todo: normalizeTodo(source.todo),
    recent: Array.isArray(source.recent)
      ? source.recent
          .map((item) => statusText(item, MAX_RECENT_TEXT_CHARS))
          .filter(Boolean)
          .slice(-MAX_RECENT_ITEMS)
      : [],
    counters: normalizeCounterEntries(source.counters),
    updatedAt:
      updatedAtNumber === undefined || updatedAtNumber <= 0 ? 0 : Math.floor(updatedAtNumber),
  });
}

function parsePatch(
  value: unknown,
): { success: true; data: AgentStatusPatch } | { success: false } {
  const source = sourceRecord(value);
  const action = source.action;
  const candidate = {
    ...source,
    ...(typeof action === "string" ? { action: action.toLowerCase() } : {}),
  };
  const parsed = AgentStatusPatchSchema.safeParse(candidate);
  return parsed.success ? parsed : { success: false };
}

export function applyAgentStatusNotebook(
  currentInput: unknown,
  patchInput: unknown = {},
  updatedAt = Date.now(),
): AgentStatusUpdateResult {
  const current = normalizeAgentStatusNotebook(currentInput);
  const parsed = parsePatch(patchInput);
  if (!parsed.success) {
    return { ok: false, code: "invalid_status", error: "状态记事本更新参数无效" };
  }
  const patch = parsed.data;
  if (patch.expected_revision !== undefined && patch.expected_revision !== current.revision) {
    return {
      ok: false,
      code: "status_conflict",
      error: `状态记事本版本已变化（当前 ${current.revision}）`,
      currentRevision: current.revision,
    };
  }

  const incoming = normalizeAgentStatusNotebook(patch);
  const next =
    patch.action === "clear"
      ? { focus: "", todo: [], recent: [], counters: {} }
      : patch.action === "replace"
        ? {
            focus: incoming.focus,
            todo: incoming.todo,
            recent: incoming.recent,
            counters: incoming.counters,
          }
        : {
            focus: patch.focus === undefined ? current.focus : incoming.focus,
            todo: patch.todo === undefined ? current.todo : incoming.todo,
            recent: patch.recent === undefined ? current.recent : incoming.recent,
            counters:
              patch.counters === undefined
                ? current.counters
                : normalizeCounterEntries({ ...current.counters, ...incoming.counters }),
          };
  const status = normalizeAgentStatusNotebook({
    ...next,
    revision: current.revision + 1,
    updatedAt,
  });
  return {
    ok: true,
    revision: status.revision,
    status,
    fields: ["focus", "todo", "recent", "counters"],
  };
}

export const agentStatusLimits = {
  focus: MAX_FOCUS_CHARS,
  todo: MAX_TODO_ITEMS,
  todoText: MAX_TODO_TEXT_CHARS,
  todoId: MAX_TODO_ID_CHARS,
  recent: MAX_RECENT_ITEMS,
  recentText: MAX_RECENT_TEXT_CHARS,
  counters: MAX_COUNTERS,
  counterName: MAX_COUNTER_NAME_CHARS,
  counterValue: MAX_COUNTER_VALUE,
} as const;
