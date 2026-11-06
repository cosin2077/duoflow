import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export async function startMagnetServer() {
  const root = await mkdtemp(join(tmpdir(), "wa-magnet-acceptance-"));
  const child = spawn(
    process.execPath,
    ["--import", "tsx", fileURLToPath(new URL("./magnet-server-process.mjs", import.meta.url))],
    {
      cwd: fileURLToPath(new URL("../../../server", import.meta.url)),
      env: { PATH: process.env.PATH ?? "/usr/bin", WA_MAGNET_FIXTURE_ROOT: root },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (!(child instanceof EventEmitter)) throw new Error("Child process event channel is missing");
  let stderr = "";
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            child.kill("SIGKILL");
            resolve();
          }, 5000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      await exited;
      await rm(root, { recursive: true, force: true });
    }
  };
  try {
    const info = await new Promise<{ url: string; indexPort: number }>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(
        () => reject(new Error(`Magnet Server startup timed out: ${stderr}`)),
        10_000,
      );
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new Error(`Magnet Server exited: ${stderr}`));
      });
      child.stdout.on("data", (data) => {
        output += data;
        if (!output.includes("\n")) return;
        clearTimeout(timer);
        try {
          resolve(JSON.parse(output.split("\n")[0] ?? ""));
        } catch (error) {
          reject(error);
        }
      });
    });
    return { ...info, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
