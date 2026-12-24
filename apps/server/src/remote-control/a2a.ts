import { z } from "zod";
import type { PublicRemoteTask } from "./model.js";
import type { RemoteTaskStore } from "./task-coordinator.js";

const historyLength = z.coerce.number().int().nonnegative().optional();
const a2aUrlSchema = z
  .string()
  .trim()
  .max(4096)
  .refine((value) => {
    if (!value) return true;
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
  });

const a2aContextIdSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/)
  .optional();

export const sendSchema = z.object({
  message: z.object({
    messageId: z.string().trim().min(1).max(200),
    role: z.literal("ROLE_USER"),
    parts: z
      .array(
        z
          .object({
            text: z.string(),
            mediaType: z.literal("text/plain").optional(),
            metadata: z.unknown().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(64),
    taskId: z.string().optional(),
    contextId: a2aContextIdSchema,
  }),
  configuration: z
    .object({
      returnImmediately: z.boolean().default(false),
      acceptedOutputModes: z.array(z.string()).optional(),
      taskPushNotificationConfig: z.unknown().optional(),
      historyLength,
    })
    .optional(),
  metadata: z.object({
    duoflow: z
      .object({
        clientId: z.string().trim().min(1).max(200),
        controllerId: z.string().trim().min(1).max(200).optional(),
        parentTaskId: z
          .string()
          .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/)
          .optional(),
        notBefore: z.number().int().positive().optional(),
        url: a2aUrlSchema.optional(),
      })
      .strict(),
  }),
});

const states = [
  "TASK_STATE_SUBMITTED",
  "TASK_STATE_WORKING",
  "TASK_STATE_INPUT_REQUIRED",
  "TASK_STATE_COMPLETED",
  "TASK_STATE_CANCELED",
  "TASK_STATE_FAILED",
] as const;
type State = (typeof states)[number];

function stateOf(task: PublicRemoteTask): State {
  switch (task.status) {
    case "queued":
    case "claimed":
      return "TASK_STATE_SUBMITTED";
    case "completed":
      return "TASK_STATE_COMPLETED";
    case "cancelled":
      return "TASK_STATE_CANCELED";
    case "failed":
      return "TASK_STATE_FAILED";
    case "uncertain":
      return task.finishedAt === null ? "TASK_STATE_WORKING" : "TASK_STATE_FAILED";
    case "running":
    case "dispatched":
      if (task.blockedReason.startsWith("run:")) return "TASK_STATE_INPUT_REQUIRED";
      return "TASK_STATE_WORKING";
    case "opening":
    case "cancel_requested":
      return "TASK_STATE_WORKING";
  }
}

export function asTask(task: PublicRemoteTask, includeArtifacts = true) {
  const state = stateOf(task);
  const attention = state === "TASK_STATE_INPUT_REQUIRED";
  const reason = attention ? task.blockedReason.slice(4) : task.status;
  const contextId = task.resolvedConvId || task.target.conversation.id || task.taskId;
  // Only project output. Never forward task input, raw tool errors, URLs or ownership tokens.
  return {
    id: task.taskId,
    contextId,
    status: {
      state,
      timestamp: new Date(task.updatedAt).toISOString(),
      ...(attention
        ? {
            message: {
              messageId: `${task.taskId}-${task.updatedAt}`,
              role: "ROLE_AGENT",
              parts: [
                {
                  text: "Review this task in DuoFlow on the assigned browser. Remote approval is disabled.",
                },
              ],
            },
          }
        : {}),
    },
    metadata: {
      duoflow: {
        state: reason,
        ...(task.blockedReason.startsWith("scheduled:")
          ? { notBefore: Number(task.blockedReason.slice(10)) }
          : {}),
        waitingForTarget: task.blockedReason === "waiting_target",
      },
    },
    ...(includeArtifacts
      ? {
          artifacts:
            task.status === "completed" && task.result
              ? [
                  {
                    artifactId: `${task.taskId}-result`,
                    parts: [{ text: task.result, mediaType: "text/plain" }],
                  },
                ]
              : [],
        }
      : {}),
  };
}

export const listSchema = z.object({
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  pageToken: z
    .string()
    .max(256)
    .regex(/^$|^\d+\.a2a_[a-zA-Z0-9_-]+$/)
    .optional(),
  contextId: z.string().optional(),
  status: z.enum(states).optional(),
  statusTimestampAfter: z.string().datetime({ offset: true }).optional(),
  includeArtifacts: z.enum(["true", "false"]).optional(),
  historyLength,
});

export function listTasks(tasks: PublicRemoteTask[], query: z.infer<typeof listSchema>) {
  const after = query.statusTimestampAfter ? Date.parse(query.statusTimestampAfter) : 0;
  const filtered = tasks
    .filter(
      (task) =>
        task.updatedAt >= after &&
        (!query.status || query.status === stateOf(task)) &&
        (!query.contextId ||
          query.contextId === task.taskId ||
          query.contextId === task.resolvedConvId ||
          query.contextId === task.target.conversation.id),
    )
    .sort(
      (a, b) =>
        b.updatedAt - a.updatedAt || (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0),
    );
  const [stamp, id] = query.pageToken?.split(".") ?? [];
  const remaining =
    stamp && id
      ? filtered.filter(
          (task) =>
            task.updatedAt < Number(stamp) ||
            (task.updatedAt === Number(stamp) && task.taskId > id),
        )
      : filtered;
  const page = remaining.slice(0, query.pageSize);
  const last = page.at(-1);
  return {
    tasks: page.map((task) => asTask(task, query.includeArtifacts === "true")),
    totalSize: filtered.length,
    pageSize: query.pageSize,
    nextPageToken: last && remaining.length > page.length ? `${last.updatedAt}.${last.taskId}` : "",
  };
}

function ready(task: PublicRemoteTask) {
  return task.finishedAt !== null || stateOf(task) === "TASK_STATE_INPUT_REQUIRED";
}

// Subscribe before re-reading so completion between create and subscribe cannot be lost.
export async function awaitInterruption(
  store: RemoteTaskStore,
  task: PublicRemoteTask,
  signal: AbortSignal,
) {
  if (ready(task)) return task;
  signal.throwIfAborted();
  return new Promise<PublicRemoteTask>((resolve, reject) => {
    const cleanup = () => {
      off();
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    const check = (next: PublicRemoteTask) => {
      if (next.taskId !== task.taskId || !ready(next)) return;
      cleanup();
      resolve(next);
    };
    const off = store.subscribe((event) => {
      if (event.type === "task.updated") check(event.task);
    });
    signal.addEventListener("abort", abort, { once: true });
    void store.get(task.taskId).then(
      (next) => {
        if (!next) {
          cleanup();
          reject(new Error("Task unavailable"));
          return;
        }
        check(next);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}
