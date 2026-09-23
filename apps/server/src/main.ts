#!/usr/bin/env node
import { buildApp, drainApp } from "./app.js";
import { loadConfig } from "./config/config.js";
import { errorMessage } from "./shared/errors.js";
import { SERVER_VERSION } from "./version.js";

const config = loadConfig();
if (config.help) {
  process.stdout.write(
    "用法: node dist/main.js [--port 8787] [--root <dir>] [--base-path <path>] [--env-file <path>] [--auth-file <path>]\n",
  );
  process.exit(0);
}

// VPS 能力层防呆互锁：root 身份下 shell 一旦被注入即等于整机沦陷，拒绝启动
if (config.vpsEnabled && typeof process.geteuid === "function" && process.geteuid() === 0) {
  process.stderr.write("WA_VPS_ENABLED 禁止以 root 运行 server（euid=0），请切换普通用户后重启\n");
  process.exit(1);
}

const app = await buildApp({ config });
let closing = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, "graceful shutdown started");
  const timeout = setTimeout(() => {
    app.log.error({ signal }, "graceful shutdown timed out");
    process.exit(1);
  }, config.shutdownTimeoutMs);
  timeout.unref();
  try {
    app.server.close();
    await drainApp(app);
    await app.close();
  } finally {
    clearTimeout(timeout);
  }
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.on("unhandledRejection", (error) => app.log.fatal({ err: error }, "unhandled rejection"));
process.on("uncaughtException", (error) => {
  app.log.fatal({ err: error }, "uncaught exception");
  void shutdown("SIGTERM").finally(() => {
    process.exitCode = 1;
  });
});

try {
  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    {
      version: SERVER_VERSION,
      address: `http://${config.host}:${config.port}${config.basePath}`,
      root: config.root,
    },
    "web-assist server started",
  );
} catch (error) {
  app.log.fatal({ err: error }, `服务启动失败: ${errorMessage(error)}`);
  process.exitCode = 1;
}
