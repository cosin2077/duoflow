import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import { serverToolDefinitions } from "../../tools.js";
import { SERVER_VERSION } from "../../version.js";
import {
  ErrorResponseSchema,
  HealthResponseSchema,
  LiveResponseSchema,
  ReadyResponseSchema,
  ToolsResponseSchema,
} from "../contracts.js";
import type { RouteContext } from "../route-context.js";

const BASE_CAPABILITIES = [
  "fetch",
  "fetch_batch",
  "fs",
  "tts",
  "remote_control",
  "archive_v5",
] as const;

// capabilities 按配置计算：VPS 能力开启（含 judge 可用）才追加 vps
function capabilitiesFor(context: RouteContext): readonly string[] {
  const vpsReady = context.config.vpsEnabled && context.vpsJudge.available;
  const capabilities = context.driveAuthBroker
    ? [...BASE_CAPABILITIES, "drive_auth_managed"]
    : [...BASE_CAPABILITIES];
  return vpsReady ? [...capabilities, "vps"] : capabilities;
}

export async function registerHealthRoutes(
  app: FastifyInstance,
  context: RouteContext,
): Promise<void> {
  const { apiMount } = context;
  const prepareVps = async () => {
    if (!context.config.vpsEnabled) return;
    const user = context.authConfig.users[0];
    if (!user) throw new AppError(503, "NOT_READY", "Server 未配置运行用户");
    await context.vpsGateway.ready(user);
  };
  app.addHook("onReady", async () => {
    try {
      await prepareVps();
    } catch (error) {
      app.log.error({ err: error }, "vps sandbox preflight failed");
    }
  });
  app.get(
    `${apiMount}/health/live`,
    { schema: { security: [], response: { 200: LiveResponseSchema } } },
    async () => ({
      ok: true,
      name: "web-assist-server",
      status: "live",
    }),
  );
  app.get(
    `${apiMount}/health/ready`,
    { schema: { security: [], response: { 200: ReadyResponseSchema, 503: ErrorResponseSchema } } },
    async (_request, reply) => {
      try {
        await Promise.all([
          prepareVps(),
          ...context.authConfig.users.flatMap((user) => {
            const tenant = context.tenantFor(user);
            return [tenant.storagePolicy.assertHealthy(), tenant.remote.ready()];
          }),
        ]);
        return { ok: true, name: "web-assist-server", status: "ready" };
      } catch (error) {
        app.log.error({ err: error }, "readiness failed");
        if (error instanceof AppError && error.code === "VPS_SANDBOX_INIT_FAILED") {
          return reply.code(503).send({
            ok: false,
            code: error.code,
            error: "Server Shell 沙箱不可用，请检查 Bubblewrap 与服务隔离配置",
          });
        }
        return reply.code(503).send({ ok: false, code: "NOT_READY", error: "Server 尚未就绪" });
      }
    },
  );
  app.get(
    `${apiMount}/health`,
    { schema: { response: { 200: HealthResponseSchema } } },
    async (request) => {
      const tenant = context.getTenant(request);
      return {
        ok: true,
        name: "web-assist-server",
        version: SERVER_VERSION,
        serverVersion: SERVER_VERSION,
        basePath: apiMount,
        capabilities: capabilitiesFor(context),
        root: tenant.paths.files,
        uptime: Math.round(process.uptime()),
      };
    },
  );
  app.get(
    `${apiMount}/tools`,
    { schema: { response: { 200: ToolsResponseSchema } } },
    async () => ({
      ok: true,
      version: SERVER_VERSION,
      tools: serverToolDefinitions(context.config.vpsEnabled && context.vpsJudge.available),
    }),
  );
  app.get(
    `${apiMount}/metrics`,
    {
      schema: {
        description: "仅接受独立服务级 WA_METRICS_TOKEN 的 Bearer 凭据，不使用租户鉴权。",
        security: [{ bearerAuth: [] }],
        response: {
          200: {
            description: "Prometheus metrics",
            content: { "text/plain": { schema: z.string() } },
          },
          401: ErrorResponseSchema,
          404: ErrorResponseSchema,
          429: ErrorResponseSchema,
        },
      },
    },
    async (_request, reply) =>
      reply
        .type("text/plain; version=0.0.4; charset=utf-8")
        .send(context.metrics.render(await context.metricsSnapshot())),
  );
}
