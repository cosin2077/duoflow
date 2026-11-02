import fs from "node:fs";
import path from "node:path";
import { AppError, isNodeError } from "../shared/errors.js";

interface StatFsResult {
  readonly bavail: number;
  readonly bsize: number;
}

export interface StoragePolicyOptions {
  readonly root: string;
  readonly quotaBytes?: number;
  readonly minFreeBytes?: number;
  readonly statfs?: (target: string) => Promise<StatFsResult>;
  /** 用量增量计数的最长有效期；到期后强制全树对账。默认 30s。 */
  readonly usageRecheckIntervalMs?: number;
}

export interface StorageWriteTarget {
  readonly target: string;
  readonly nextBytes: number;
}

export interface StorageWriteReservation {
  readonly beforeUsageBytes: number;
  readonly quotaBytes: number;
  readonly availableBytes: number;
}

interface NormalizedStorageWriteTarget {
  readonly target: string;
  readonly nextBytes: number;
}

async function entrySize(target: string): Promise<number> {
  try {
    const stats = await fs.promises.lstat(target);
    return stats.isFile() ? stats.size : 0;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return 0;
    throw error;
  }
}

export async function storageDirectoryUsage(root: string): Promise<number> {
  let total = 0;
  for (const entry of await fs.promises
    .readdir(root, { withFileTypes: true })
    .catch((error: unknown) => {
      if (isNodeError(error) && error.code === "ENOENT") return [];
      throw error;
    })) {
    const target = path.join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) total += await storageDirectoryUsage(target);
    else if (entry.isFile()) total += (await fs.promises.lstat(target)).size;
  }
  return total;
}

function policyError(code: string, message: string, statusCode = 507): AppError {
  return new AppError(statusCode, code, message);
}

export class StoragePolicy {
  #root: string;
  readonly #lexicalRoot: string;
  readonly #quotaBytes: number;
  readonly #minFreeBytes: number;
  readonly #statfs: (target: string) => Promise<StatFsResult>;
  #initializePromise: Promise<void> | undefined;
  #writeQueue: Promise<unknown> = Promise.resolve();
  // 用量增量计数：每次写都全树 readdir+lstat 的复杂度是 O(文件数)×写入次数
  // （archive 分块上传就是"一次请求一次写"）。这里以上一次全树扫描为基准，
  // 用受控写入的 (旧大小 → 新大小) 增量推进；#usageRecheckAt 之后或增量越界时重新对账。
  #usageBytes = 0;
  #usageKnown = false;
  #usageRecheckAt = 0;
  readonly #usageRecheckIntervalMs: number;

  constructor(options: StoragePolicyOptions) {
    this.#root = path.resolve(options.root);
    this.#lexicalRoot = this.#root;
    this.#quotaBytes = options.quotaBytes ?? 0;
    this.#minFreeBytes = options.minFreeBytes ?? 0;
    this.#statfs = options.statfs ?? ((target) => fs.promises.statfs(target));
    this.#usageRecheckIntervalMs = options.usageRecheckIntervalMs ?? 30_000;
  }

  async initialize(): Promise<void> {
    this.#initializePromise ??= (async () => {
      await fs.promises.mkdir(this.#root, { recursive: true, mode: 0o700 });
      this.#root = await fs.promises.realpath(this.#root);
    })();
    await this.#initializePromise;
  }

  async usageBytes(): Promise<number> {
    await this.initialize();
    return this.#currentUsage();
  }

  /** 全树扫描并重置增量基准。外部写入（reservation/VPS 子进程）之后必须走这里。 */
  async #rescanUsage(): Promise<number> {
    this.#usageBytes = await storageDirectoryUsage(this.#root);
    this.#usageKnown = true;
    this.#usageRecheckAt = Date.now() + this.#usageRecheckIntervalMs;
    return this.#usageBytes;
  }

  /**
   * 受控写入用的用量读数：增量命中时不做全树遍历。
   * 只对经 StoragePolicy 的写入可信——外部写入不会推进增量，所以它之后必须 #rescanUsage。
   */
  async #currentUsage(): Promise<number> {
    if (this.#usageKnown && Date.now() < this.#usageRecheckAt) return this.#usageBytes;
    return this.#rescanUsage();
  }

  /** 受控写入已经落盘后推进增量；越界（负数或超出配额太多）时下次强制重扫。 */
  #applyUsageDelta(previousTotal: number, nextTotal: number): void {
    if (!this.#usageKnown) return;
    const updated = this.#usageBytes - previousTotal + nextTotal;
    if (updated < 0) {
      this.#usageKnown = false;
      return;
    }
    this.#usageBytes = updated;
  }

  async availableBytes(): Promise<number> {
    await this.initialize();
    const stats = await this.#statfs(this.#root);
    return Number(stats.bavail) * Number(stats.bsize);
  }

  isPathWithinRoot(target: string): boolean {
    const candidate = path.resolve(target);
    return (
      candidate === this.#lexicalRoot || candidate.startsWith(`${this.#lexicalRoot}${path.sep}`)
    );
  }

  async assertHealthy(): Promise<void> {
    await this.initialize();
    if ((await this.availableBytes()) < this.#minFreeBytes) {
      throw policyError("DISK_SPACE_LOW", "Server 可用磁盘空间低于安全下限");
    }
  }

  /**
   * 校验当前目录已经满足租户存储边界。
   * 外部子进程不能通过 StoragePolicy 原子替换文件，因此 VPS 运行时需要周期调用此检查。
   */
  async assertUsageWithinLimits(): Promise<void> {
    await this.initialize();
    await this.#assertUsageWithinLimits();
  }

  async assertCanWrite(target: string, nextBytes: number): Promise<void> {
    await this.initialize();
    const normalized = this.#normalizeTarget(target, nextBytes);
    await this.#assertCanWriteMany([normalized]);
  }

  /**
   * 将一组相关文件的配额检查和写入放进同一个租户队列。
   * targets 必须列出 write 回调可能替换的每个文件，包含 sidecar。
   */
  withWrites<T>(targets: readonly StorageWriteTarget[], write: () => Promise<T>): Promise<T> {
    const operation = this.#writeQueue.then(async () => {
      await this.initialize();
      const normalized = targets.map((target) => this.#normalizeTargetInput(target));
      await this.#assertCanWriteMany(normalized);
      const before = await this.#projectedUsage(normalized);
      let result: T;
      try {
        result = await write();
      } catch (error) {
        // 写入可能已经部分落盘，增量基准已不可信；下一次读数必须重扫，
        // 否则缓存会长期低于真实用量，配额形同虚设。
        this.#usageKnown = false;
        throw error;
      }
      this.#applyUsageDelta(before.previousTotal, before.nextTotal);
      return result;
    });
    this.#writeQueue = operation.catch(() => undefined);
    return operation;
  }

  /** 单文件接口委托同一队列，避免与批量写产生 quota race。 */
  withWrite<T>(target: string, nextBytes: number, write: () => Promise<T>): Promise<T> {
    return this.withWrites([{ target, nextBytes }], write);
  }

  /**
   * 为不能预先知道写入字节数的外部写入保留一个独占写入窗口。
   * 窗口期间会阻塞同一租户的其他受控写入；调用者仍需在窗口内监控外部写入。
   */
  withWriteReservation<T>(
    operation: (reservation: StorageWriteReservation) => Promise<T>,
  ): Promise<T> {
    const queued = this.#writeQueue.then(async () => {
      await this.initialize();
      const before = await this.#assertUsageWithinLimits();
      const result = await operation({
        beforeUsageBytes: before.usageBytes,
        quotaBytes: this.#quotaBytes,
        availableBytes: before.availableBytes,
      });
      await this.#assertUsageWithinLimits();
      return result;
    });
    this.#writeQueue = queued.catch(() => undefined);
    return queued;
  }

  /** 读取也排在同一个队列中，避免看到同进程批量写入的中间组合。 */
  withRead<T>(read: () => Promise<T>): Promise<T> {
    const operation = this.#writeQueue.then(read);
    this.#writeQueue = operation.catch(() => undefined);
    return operation;
  }

  /** 供只会删除内部受控文件的维护任务使用，即使当前已经超配额也允许恢复空间。 */
  withMaintenance<T>(maintenance: () => Promise<T>): Promise<T> {
    const operation = this.#writeQueue.then(async () => {
      await this.initialize();
      try {
        return await maintenance();
      } finally {
        // A successful or partially failed deletion changes the cached usage baseline.
        this.#usageKnown = false;
      }
    });
    this.#writeQueue = operation.catch(() => undefined);
    return operation;
  }

  #normalizeTargetInput(target: StorageWriteTarget): NormalizedStorageWriteTarget {
    return this.#normalizeTarget(target.target, target.nextBytes);
  }

  #normalizeTarget(target: string, nextBytes: number): NormalizedStorageWriteTarget {
    if (typeof target !== "string" || !Number.isSafeInteger(nextBytes) || nextBytes < 0) {
      throw policyError("STORAGE_TARGET_INVALID", "存储写入目标或字节数无效", 400);
    }
    const lexicalTarget = path.resolve(target);
    const resolvedTarget =
      lexicalTarget === this.#lexicalRoot ||
      lexicalTarget.startsWith(`${this.#lexicalRoot}${path.sep}`)
        ? path.resolve(this.#root, path.relative(this.#lexicalRoot, lexicalTarget))
        : lexicalTarget;
    if (resolvedTarget !== this.#root && !resolvedTarget.startsWith(`${this.#root}${path.sep}`)) {
      throw policyError("PATH_OUTSIDE_STORAGE", "写入目标不属于当前用户存储", 400);
    }
    return { target: resolvedTarget, nextBytes };
  }

  async #projectedUsage(
    targets: readonly NormalizedStorageWriteTarget[],
  ): Promise<{ previousTotal: number; nextTotal: number }> {
    const existingBytes = await Promise.all(targets.map((target) => entrySize(target.target)));
    return {
      previousTotal: existingBytes.reduce((total, bytes) => total + bytes, 0),
      nextTotal: targets.reduce((total, target) => total + target.nextBytes, 0),
    };
  }

  async #assertCanWriteMany(targets: readonly NormalizedStorageWriteTarget[]): Promise<void> {
    await this.initialize();
    const unique = new Map<string, NormalizedStorageWriteTarget>();
    for (const target of targets) {
      if (unique.has(target.target))
        throw policyError("STORAGE_TARGET_INVALID", "批量写入目标不能重复", 400);
      unique.set(target.target, target);
    }
    const existingBytes = await Promise.all([...unique.keys()].map((target) => entrySize(target)));
    const previousTotal = existingBytes.reduce((total, bytes) => total + bytes, 0);
    const nextTotal = [...unique.values()].reduce((total, target) => total + target.nextBytes, 0);
    const usage = await this.#currentUsage();
    if (this.#quotaBytes > 0 && usage - previousTotal + nextTotal > this.#quotaBytes) {
      throw policyError("STORAGE_QUOTA_EXCEEDED", "当前用户存储配额不足");
    }
    const growth = [...unique.values()].reduce(
      (total, target, index) => total + Math.max(0, target.nextBytes - (existingBytes[index] ?? 0)),
      0,
    );
    if ((await this.availableBytes()) - growth < this.#minFreeBytes) {
      throw policyError("DISK_SPACE_LOW", "Server 可用磁盘空间低于安全下限");
    }
  }

  async #assertUsageWithinLimits(): Promise<{ usageBytes: number; availableBytes: number }> {
    // 外部写入不受增量计数约束，这里必须全量重扫。
    const [usageBytes, availableBytes] = await Promise.all([
      this.#rescanUsage(),
      this.availableBytes(),
    ]);
    if (this.#quotaBytes > 0 && usageBytes > this.#quotaBytes) {
      throw policyError("STORAGE_QUOTA_EXCEEDED", "当前用户存储已超过配额");
    }
    if (availableBytes < this.#minFreeBytes) {
      throw policyError("DISK_SPACE_LOW", "Server 可用磁盘空间低于安全下限");
    }
    return { usageBytes, availableBytes };
  }
}
