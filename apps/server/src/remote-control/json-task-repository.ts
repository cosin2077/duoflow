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
    conversation: z.object({
      mode: z.enum(["last", "new", "id", "session"]),
      id: z.string(),
      sessionKey: z.string().min(1).max(200).optional(),
      ephemeral: z.boolean().optional(),
    }),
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
  notBefore: timestamp.optional(),
  parentTaskId: id.optional(),
  controllerId: z.string().min(1).max(200).optional(),
  runProgress: z
    .object({
      revision: z.number().int().nonnegative(),
      state: z.enum(["working", "approval", "paused", "uncertain"]),
    })
    .optional(),
  queueSeq: z.number().int().nonnegative().optional(),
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
const CORRUPT_DIR = ".corrupt";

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
      const file = path.join(this.#tasksDir, entry.name);
      try {
        const parsed: unknown = JSON.parse(await fs.promises.readFile(file, "utf8"));
        if (!isStoredTask(parsed) || entry.name !== `${parsed.taskId}.json`) {
          throw new Error("任务结构或文件名不匹配");
        }
        tasks.push(parsed);
      } catch (error) {
        // 逐文件容错：一个坏文件（历史版本缺字段、写一半的 JSON）只代表它自己那一份任务丢失，
        // 不能连带阻塞启动——否则该租户所有 remote 路由恒 500，且重启前无法恢复。
        this.#warn(
          `无法加载 Remote Control task，已隔离 ${entry.name}：${errorMessage(error).slice(0, 200)}`,
        );
        await this.#quarantine(file, entry.name);
      }
    }
    return tasks;
  }

  // 移出 tasks/ 而不是删除：保留现场供人工排查，同时让下次 loadAll 不再重复失败。
  async #quarantine(file: string, name: string): Promise<void> {
    const corruptDir = path.join(this.#tasksDir, CORRUPT_DIR);
    try {
      await fs.promises.mkdir(corruptDir, { recursive: true, mode: 0o700 });
      await fs.promises.rename(file, path.join(corruptDir, `${Date.now()}-${name}`));
    } catch (error) {
      // 隔离本身失败（只读挂载、跨设备）也必须继续启动：跳过该文件即可。
      this.#warn(`无法隔离损坏任务文件 ${name}：${errorMessage(error).slice(0, 200)}`);
    }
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
