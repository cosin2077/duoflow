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
  process.stdin.on("data", (chunk: Buffer) => {
    void session
      .push(chunk)
      .then((frames) => {
        writes = writes.then(async () => {
          for (const frame of frames) {
            if (!process.stdout.write(frame)) {
              await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
            }
          }
        });
        return writes;
      })
      .catch(fail);
  });
  process.stdin.on("end", () => router.cancelAll());
  process.stdin.on("error", fail);
}

function fail(error: unknown): void {
  const message = error instanceof Error ? error.message : "Native Companion failed";
  process.stderr.write(`${JSON.stringify({ level: "error", message })}\n`);
  process.exitCode = 1;
}

void start().catch(fail);
