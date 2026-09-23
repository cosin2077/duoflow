import fs from "node:fs";
import path from "node:path";
import { AppError, errorMessage } from "../shared/errors.js";
import { durableWriteFile } from "../storage/durable-file.js";
import type { StoragePolicy } from "../storage/storage-policy.js";
import type { RemoteAction, RemoteTask, RemoteTaskStatus } from "./model.js";
import type { RemoteTaskRepository } from "./task-repository.js";

const ACTIONS = new Set<RemoteAction>(["agent.run", "agent.steer", "tab.open_run"]);
const STATUSES = new Set<RemoteTaskStatus>([
  "queued",
  "claimed",
  "dispatched",
  "running",
  "cancel_requested",
  "uncertain",
  "completed",
  "failed",
  "cancelled",
]);

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

function validTaskId(taskId: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(taskId);
}

function isStoredTask(value: unknown): value is RemoteTask {
  const candidate = record(value);
  return (
    candidate.v === 1 &&
    typeof candidate.taskId === "string" &&
    validTaskId(candidate.taskId) &&
    typeof candidate.action === "string" &&
    ACTIONS.has(candidate.action as RemoteAction) &&
    typeof candidate.status === "string" &&
    STATUSES.has(candidate.status as RemoteTaskStatus) &&
    Number.isFinite(candidate.createdAt) &&
    Number.isFinite(candidate.updatedAt) &&
    Number.isFinite(candidate.expiresAt) &&
    (candidate.stateDeadlineAt === undefined ||
      candidate.stateDeadlineAt === null ||
      Number.isFinite(candidate.stateDeadlineAt)) &&
    (candidate.finishedAt === null || Number.isFinite(candidate.finishedAt)) &&
    candidate.target !== null &&
    typeof candidate.target === "object" &&
    candidate.input !== null &&
    typeof candidate.input === "object"
  );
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
          this.#warn(`忽略无效的 Remote Control task：${entry.name}`);
          continue;
        }
        tasks.push(parsed);
      } catch (error) {
        this.#warn(`忽略损坏的 Remote Control task：${entry.name}（${errorMessage(error)}）`);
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
