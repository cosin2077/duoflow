import { createWebAssistServer } from "./app";
import { resolveServerConfig } from "./config";
import { errorMessage } from "./errors";

async function main(): Promise<void> {
  const config = await resolveServerConfig();
  const server = createWebAssistServer(config);
  server.on("error", (error) => {
    console.error(`[web-assist-server] ${errorMessage(error)}`);
  });
  server.listen(config.port, config.host, () => {
    console.log(
      `[web-assist-server] http://${config.host}:${config.port}/remote/assist (${config.authUsers.length} users)`,
    );
  });
  const shutdown = () => {
    server.close((error) => {
      if (error) console.error(`[web-assist-server] ${errorMessage(error)}`);
      process.exitCode = error ? 1 : 0;
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

process.on("unhandledRejection", (error) => {
  console.error(`[web-assist-server] unhandled rejection: ${errorMessage(error)}`);
  process.exitCode = 1;
});
process.on("uncaughtException", (error) => {
  console.error(`[web-assist-server] uncaught exception: ${errorMessage(error)}`);
  process.exitCode = 1;
});

void main().catch((error: unknown) => {
  console.error(`[web-assist-server] startup failed: ${errorMessage(error)}`);
  process.exitCode = 1;
});
