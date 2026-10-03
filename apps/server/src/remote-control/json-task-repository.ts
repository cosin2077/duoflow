import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { AppError, errorMessage } from "../shared/errors.js";
import { durableWriteFile } from "../storage/durable-file.js";
import type { StoragePolicy } from "../storage/storage-policy.js";
import type { RemoteTask } from "./model.js";
import type { RemoteTaskRepository } from "./task-repository.js";

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/);
const timestamp = z.number().finite().nonnegative();
const taskSchema = z.object({
  taskId: id,
  idempotencyKey: z.string(),
  action: z.enum(["agent.run", "agent.steer", "tab.open_run"]),
  target: z.object({
    clientId: z.string(),
    tabId: z.string(),
    host: z.string(),
    conversation: z.object({ mode: z.enum(["last", "new", "id"]), id: z.string() }),
  }),
  input: z.object({ text: z.string(), url: z.string() }),
  resolvedClientId: z.string(),
  resolvedTabId: z.string(),
  resolvedConvId: z.string(),
  status: z.enum([
    "queued",
    "claimed",
    "opening",
    "dispatched",
    "running",
    "cancel_requested",
    "uncertain",
    "completed",
    "failed",
    "cancelled",
  ]),
  blockedReason: z.string(),
  result: z.string(),
  error: z.string(),
  requestHash: z.string(),
  claim: z
    .object({
      token: z.string().min(1),
      clientId: z.string().min(1),
      tabId: z.string().min(1),
      documentId: z.string().min(1),
      claimedAt: timestamp,
      expiresAt: timestamp,
    })
    .nullable(),
  execution: z
    .object({
      id: z.string().min(1),
      token: z.string().min(1),
      claimToken: z.string().min(1),
      phase: z.enum(["accepted", "queued", "running"]),
      origin: z.string(),
      navigation: z.object({ url: z.string().url(), expiresAt: timestamp }).nullable(),
      clientId: z.string().min(1),
      tabId: z.string().min(1),
      convId: z.string().min(1),
      acceptedAt: timestamp,
      lastEventAt: timestamp,
      lastSequence: z.number().int().nonnegative(),
      lastEventHash: z.string(),
    })
    .nullable(),
  opening: z
    .object({
      clientId: z.string(),
      tabId: z.string(),
      url: z.string().url(),
      expiresAt: timestamp,
    })
    .nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  expiresAt: timestamp,
  stateDeadlineAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
});
function validTaskId(taskId: string): boolean {
  return id.safeParse(taskId).success;
}
function isStoredTask(value: unknown): value is RemoteTask {
  return taskSchema.safeParse(value).success;
}

export interface JsonRemoteTaskRepositoryOptions {
  readonly warn?: (message: string) => void;
  readonly policy?: StoragePolicy;
}

export class JsonRemoteTaskRepository implements RemoteTaskRepository {
  readonly #tasksDir: string;
  readonly #warn: (message: string) => void;
  readonly #policy: StoragePolicy | undefined;

  constructor(root: string, options: JsonRemoteTaskRepositoryOptions = {}) {
    this.#tasksDir = path.join(path.resolve(root), "tasks");
    this.#warn = options.warn ?? (() => undefined);
    this.#policy = options.policy;
  }

  #taskFile(taskId: string): string {
    if (!validTaskId(taskId))
      throw new AppError(400, "REMOTE_TASK_ID_INVALID", "Remote Control taskId 无效");
    return path.join(this.#tasksDir, `${taskId}.json`);
  }

  async ready(): Promise<void> {
    await fs.promises.mkdir(this.#tasksDir, { recursive: true, mode: 0o700 });
    await fs.promises.access(this.#tasksDir, fs.constants.R_OK | fs.constants.W_OK);
  }

  async loadAll(): Promise<RemoteTask[]> {
    await this.ready();
    const tasks: RemoteTask[] = [];
    for (const entry of await fs.promises.readdir(this.#tasksDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const parsed: unknown = JSON.parse(
          await fs.promises.readFile(path.join(this.#tasksDir, entry.name), "utf8"),
        );
        if (!isStoredTask(parsed) || entry.name !== `${parsed.taskId}.json`) {
          throw new Error("任务结构或文件名不匹配");
        }
        tasks.push(parsed);
      } catch (error) {
        this.#warn(`无法加载 Remote Control task：${entry.name}`);
        throw new AppError(
          500,
          "REMOTE_TASK_STORAGE_INVALID",
          `无法加载任务文件 ${entry.name}：${errorMessage(error).slice(0, 200)}`,
        );
      }
    }
    return tasks;
  }

  async save(task: RemoteTask): Promise<void> {
    const target = this.#taskFile(task.taskId);
    if (!isStoredTask(task))
      throw new AppError(400, "REMOTE_TASK_INVALID", "Remote Control task 格式无效");
    const serialized = JSON.stringify(task);
    await durableWriteFile(target, serialized, { policy: this.#policy });
  }

  async delete(taskId: string): Promise<void> {
    await fs.promises.rm(this.#taskFile(taskId), { force: true });
  }
}
