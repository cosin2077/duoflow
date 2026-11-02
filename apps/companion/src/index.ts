#!/usr/bin/env node

import process from "node:process";

import { z } from "zod";

import { BackupCapability } from "./capabilities/backup.js";
import { DynamicToolCapability } from "./capabilities/dynamic-tools.js";
import { FilesystemCapability } from "./capabilities/filesystem.js";
import { HttpCapability } from "./capabilities/http.js";
import { TtsCapability } from "./capabilities/tts.js";
import { NativeHostSession } from "./protocol/host.js";
import { CompanionRouter } from "./protocol/router.js";

const RootSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
    path: z.string().min(1),
  })
  .strict();

const EnvironmentSchema = z.object({
  WEB_ASSIST_ROOTS: z
    .string()
    .default("[]")
    .transform((value, context) => {
      try {
        return z
          .array(RootSchema)
          .max(32)
          .parse(JSON.parse(value) as unknown);
      } catch {
        context.addIssue({ code: "custom", message: "WEB_ASSIST_ROOTS must be valid root JSON" });
        return z.NEVER;
      }
    }),
  WEB_ASSIST_BACKUP_ROOT: z.string().min(1).optional(),
  WEB_ASSIST_TOOLS_FILE: z.string().min(1).optional(),
});

async function start(): Promise<void> {
  const environment = EnvironmentSchema.parse(process.env);
  const filesystem = await FilesystemCapability.create(environment.WEB_ASSIST_ROOTS);
  const backup = environment.WEB_ASSIST_BACKUP_ROOT
    ? await BackupCapability.create(environment.WEB_ASSIST_BACKUP_ROOT)
    : undefined;
  const tools = environment.WEB_ASSIST_TOOLS_FILE
    ? await DynamicToolCapability.fromFile(environment.WEB_ASSIST_TOOLS_FILE)
    : undefined;
  const router = new CompanionRouter({
    filesystem,
    http: new HttpCapability(),
    ...(process.platform === "darwin" ? { tts: new TtsCapability() } : {}),
    ...(backup ? { backup } : {}),
    ...(tools ? { tools } : {}),
  });
  const session = new NativeHostSession(router);
  let writes = Promise.resolve();
  // In-flight dispatches: a response already being produced must finish and be
  // flushed, otherwise the process can exit with only half a frame written.
  const inflight = new Set<Promise<void>>();
  let closing: Promise<void> | undefined;
  const writeFrames = async (frames: readonly Buffer[]): Promise<void> => {
    // 背压时必须等 drain 后继续写剩余帧：直接 return 会丢掉后面的帧，
    // 大响应（文件读取、备份）会让对端永久等待一个永远不会完整的帧。
    for (const frame of frames) {
      if (process.stdout.write(frame)) continue;
      await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
    }
  };
  process.stdin.on("data", (chunk: Buffer) => {
    if (closing !== undefined) return;
    const pending: Promise<void> = session
      .push(chunk)
      .then((frames) => {
        writes = writes.then(() => writeFrames(frames));
        return writes;
      })
      .catch(fail);
    inflight.add(pending);
    void pending.finally(() => inflight.delete(pending));
  });
  process.stdin.on("end", () => {
    closing ??= shutdown();
  });
  process.stdin.on("error", fail);

  /**
   * stdin 结束是一个状态变更，不只是一次取消：拒绝新请求，等在途请求收敛，
   * 并把 writes 链上尚未落盘的响应帧写完，避免在半帧上退出进程。
   */
  async function shutdown(): Promise<void> {
    session.close();
    router.cancelAll();
    // Requests aborted above settle their own frames into the writes chain, so
    // drain the in-flight set before the last flush.
    await Promise.allSettled([...inflight]);
    await writes.catch(() => undefined);
    process.exit(process.exitCode ?? 0);
  }
}

function fail(error: unknown): void {
  const message = error instanceof Error ? error.message : "Native Companion failed";
  process.stderr.write(`${JSON.stringify({ level: "error", message })}\n`);
  process.exitCode = 1;
}

void start().catch(fail);
