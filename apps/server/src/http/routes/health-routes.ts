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

// /health 只回逻辑根：绝对路径会泄露部署布局与 users/<段>--<hash> 目录结构。
// 排障靠服务端日志 + x-request-id 关联，不靠这个字段。
const LOGICAL_ROOT = "/";

const BASE_CAPABILITIES = [
  "fetch",
  "fetch_batch",
  "fs",
  "tts",
  "remote_control",
  "archive_v5",
  "config_sync",
  "trajectories",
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
  // readiness 分两层：
  // - 全局前置条件（VPS 沙箱、租户磁盘/配额）失败就 503：探针必须能摘掉整台实例。
  // - 单个租户的 remote-control 存储故障只影响该租户自己的路由（它们已经各自返回错误），
  //   这里记 error 日志但不摘掉整台实例：/health/ready 无鉴权、是所有租户共用的探针，
  //   一个租户的坏文件不能变成全局 503，否则升级后新增字段就能毒化整个部署。
  // - 所有租户的 remote 都失败则 503，避免整项服务已不可用但探针仍然放行。
  const probeTenants = async (): Promise<void> => {
    const probes = await Promise.all(
      context.authConfig.users.map(async (user) => {
        const tenant = context.tenantFor(user);
        const [storage, remote] = await Promise.allSettled([
          tenant.storagePolicy.assertHealthy(),
          tenant.remote.ready(),
        ]);
        return { user, storage, remote };
      }),
    );
    const storageFailures: unknown[] = [];
    for (const probe of probes) {
      if (probe.remote.status === "rejected") {
        app.log.error(
          { err: probe.remote.reason, user: probe.user.username },
          "tenant remote-control readiness failed",
        );
      }
      if (probe.storage.status === "rejected") storageFailures.push(probe.storage.reason);
    }
    if (storageFailures.length > 0) throw storageFailures[0];
    if (probes.length > 0 && probes.every((probe) => probe.remote.status === "rejected"))
      throw new AppError(503, "NOT_READY", "所有租户的 remote-control 均不可用");
  };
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
      name: "duoflow-server",
      status: "live",
    }),
  );
  app.get(
    `${apiMount}/health/ready`,
    { schema: { security: [], response: { 200: ReadyResponseSchema, 503: ErrorResponseSchema } } },
    async (_request, reply) => {
      try {
        await Promise.all([prepareVps(), probeTenants()]);
        return { ok: true, name: "duoflow-server", status: "ready" };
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
    async () => {
      return {
        ok: true,
        name: "duoflow-server",
        version: SERVER_VERSION,
        serverVersion: SERVER_VERSION,
        basePath: apiMount,
        capabilities: capabilitiesFor(context),
        root: LOGICAL_ROOT,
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
