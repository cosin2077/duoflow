import crypto from "node:crypto";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from "fastify";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { type AuthUser, createAuthenticator, loadAuthConfig } from "./auth/auth-tenant.js";
import { createConsoleSessionStore } from "./auth/console-session.js";
import type { ServerConfig } from "./config/config.js";
import { createConsoleEventBus } from "./console/console-events.js";
import { type ConsoleWsGateway, createConsoleWsGateway } from "./console/console-ws-gateway.js";
import { DriveAuthBroker, type DriveAuthBrokerLike } from "./drive-auth/drive-auth-broker.js";
import { createEvalJobStore } from "./evals/job-store.js";
import { FetchGateway } from "./fetch/fetch-gateway.js";
import { FileWorkspace } from "./files/file-workspace.js";
import { registerOpenApiGenerator, registerOpenApiRoutes } from "./http/openapi.js";
import type { RouteContext, TenantModules } from "./http/route-context.js";
import { registerA2ARoutes } from "./http/routes/a2a-routes.js";
import { registerArchiveRoutes } from "./http/routes/archive-routes.js";
import { registerConfigSyncRoutes } from "./http/routes/config-sync-routes.js";
import { registerConsoleRoutes } from "./http/routes/console-routes.js";
import { registerDriveAuthRoutes } from "./http/routes/drive-auth-routes.js";
import { registerEvalRoutes } from "./http/routes/eval-routes.js";
import { registerFetchFileRoutes } from "./http/routes/fetch-file-routes.js";
import { registerHealthRoutes } from "./http/routes/health-routes.js";
import { registerRemoteControlRoutes } from "./http/routes/remote-control-routes.js";
import { registerTrajectoryRoutes } from "./http/routes/trajectory-routes.js";
import { registerTtsRoutes } from "./http/routes/tts-routes.js";
import { registerVpsRoutes } from "./http/routes/vps-routes.js";
import { MetricsRegistry, type MetricsSnapshot } from "./observability/metrics.js";
import { createConversationReadCache } from "./remote-control/conversation-read-cache.js";
import { createRemoteTaskStore } from "./remote-control/task-coordinator.js";
import { createRemoteWsGateway } from "./remote-control/ws-gateway.js";
import { AppError, errorMessage } from "./shared/errors.js";
import { StoragePolicy, type StoragePolicyOptions } from "./storage/storage-policy.js";
import { storagePaths } from "./storage/tenant-storage.js";
import { EdgeTtsAdapter } from "./tts/edge-tts-adapter.js";
import { createVpsApprovalStore, type VpsApprovalStore } from "./vps/approval-store.js";
import { createCommandJudge } from "./vps/command-judge.js";
import { createVpsExecGateway } from "./vps/exec-gateway.js";

const DEFAULT_BODY_LIMIT = 2 * 1024 * 1024;
/** 错误响应前排空请求体的上限：超过就断开，避免把超限上传当成免费下载。 */
const DRAIN_LIMIT_BYTES = 8 * 1024 * 1024;
/** 排空的最长等待：客户端既不发完也不断开时必须放弃，否则错误响应会一直挂着。 */
const DRAIN_TIMEOUT_MS = 5_000;
export const METRICS_RATE_LIMIT_MAX = 10;
export const METRICS_RATE_LIMIT_WINDOW_MS = 60_000;
export const METRICS_SNAPSHOT_TTL_MS = 1_000;
const METRICS_MAX_TENANTS = 100;
const appDrainers = new WeakMap<FastifyInstance, () => Promise<void>>();

type JsonObject = Record<string, unknown>;

function buildDriveAuthBroker(config: ServerConfig): DriveAuthBroker | undefined {
  const { driveAuthUrl, driveAuthApiKey, driveAuthClientId } = config;
  if (!driveAuthUrl || !driveAuthApiKey || !driveAuthClientId) return undefined;
  return new DriveAuthBroker({
    baseUrl: driveAuthUrl,
    apiKey: driveAuthApiKey,
    clientId: driveAuthClientId,
  });
}

export interface BuildAppOptions {
  readonly config: ServerConfig;
  readonly logger?: boolean | FastifyBaseLogger;
  readonly storagePolicyFactory?: (options: StoragePolicyOptions) => StoragePolicy;
  /** 测试注入：覆盖按 config 自动构建的 VPS judge */
  readonly vpsJudge?: import("./vps/command-judge.js").CommandJudge;
  /** 测试注入：覆盖按 app 生命周期创建的 VPS 审批存储 */
  readonly vpsApprovals?: VpsApprovalStore;
  /** 测试注入：覆盖 Linux 默认的 bwrap 命令隔离。 */
  readonly vpsSandboxCommand?: string | false;
  /** 测试注入：覆盖按配置自动构建的托管 Drive OAuth broker。 */
  readonly driveAuthBroker?: DriveAuthBrokerLike;
  /** Allows an isolated transport while exercising the real HTTP/auth/fetch pipeline. */
  readonly fetchGateway?: FetchGateway;
}

function object(value: unknown): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

function secureEqual(actual: string, expected: string): boolean {
  const actualHash = crypto.createHash("sha256").update(actual, "utf8").digest();
  const expectedHash = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(actualHash, expectedHash);
}

/**
 * 错误响应前把未读完的请求体读掉，再写响应。
 * Fastify 在 bodyLimit 触发后移除解析器监听并立即回包，此时客户端还在写；
 * 连接被关闭时对端还在写就会收到 RST，客户端表现为 fetch failed / EPIPE，
 * 看不到真正的 413。这里先把请求体读到 EOF（或到达排空上限）再回包，
 * 让客户端能收到完整的状态码与 body。
 */
function drainRequestBody(request: FastifyRequest): Promise<void> {
  const raw = request.raw;
  if (raw.readableEnded || raw.destroyed) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let drained = 0;
    // 客户端可能既不发完也不断开（慢速攻击、半开连接）。没有这个期限，
    // 错误响应会一直挂到 socket 超时，比原来的 EPIPE 更糟。
    const timer = setTimeout(() => {
      raw.destroy();
      finish();
    }, DRAIN_TIMEOUT_MS);
    const finish = (): void => {
      clearTimeout(timer);
      raw.off("data", onData);
      raw.off("end", finish);
      raw.off("close", finish);
      raw.off("error", finish);
      resolve();
    };
    const onData = (chunk: Buffer): void => {
      drained += chunk.length;
      if (drained > DRAIN_LIMIT_BYTES) {
        raw.destroy();
        finish();
      }
    };
    raw.on("data", onData);
    raw.once("end", finish);
    raw.once("close", finish);
    raw.once("error", finish);
    raw.resume();
  });
}

function isMetricsAuthorization(authorization: string | undefined, expectedToken: string): boolean {
  const match = /^Bearer\s+(\S+)$/i.exec(authorization ?? "");
  const candidate = match?.[1] ?? "";
  return secureEqual(candidate, expectedToken) && match !== null;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config } = options;
  if (config.vpsEnabled && process.platform !== "linux") {
    throw new Error("WA_VPS_ENABLED requires Linux with Bubblewrap isolation");
  }
  if (config.vpsEnabled && options.vpsSandboxCommand === undefined) {
    const bubblewrapInstalled = (process.env.PATH ?? "").split(delimiter).some((directory) => {
      if (!directory) return false;
      try {
        accessSync(join(directory, "bwrap"), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
    if (!bubblewrapInstalled)
      throw new Error("WA_VPS_ENABLED requires an executable bwrap in PATH");
  }
  // API 挂载根 = 可配置 basePath + "/api"（basePath 不含 /api，默认 /duoflow，旧路径 /remote/assist 已移除）
  const apiMount = `${config.basePath}/api`;
  const consoleMount = `${config.basePath}/console`;
  const isConsoleUiPath = (pathname: string): boolean =>
    pathname === consoleMount ||
    pathname === `${consoleMount}/` ||
    pathname === `${consoleMount}/favicon.ico` ||
    pathname.startsWith(`${consoleMount}/assets/`) ||
    pathname === `${apiMount}/console` ||
    pathname === `${apiMount}/console/` ||
    pathname === `${apiMount}/console/favicon.ico` ||
    pathname.startsWith(`${apiMount}/console/assets/`);
  const isConsoleAuthPath = (pathname: string): boolean =>
    pathname === `${apiMount}/console/auth/me` ||
    pathname === `${apiMount}/console/auth/login` ||
    pathname === `${apiMount}/console/auth/logout`;
  const originalUrls = new WeakMap<object, string>();
  const app = Fastify({
    ...(typeof options.logger === "object"
      ? { loggerInstance: options.logger }
      : { logger: options.logger ?? true }),
    childLoggerFactory(logger, bindings, opts) {
      return logger.child(bindings, {
        ...opts,
        serializers: {
          ...opts.serializers,
          req(request: FastifyRequest) {
            return {
              method: request.method,
              url: request.url?.split("?", 1)[0],
              remoteAddress: request.ip,
            };
          },
        },
      });
    },
    trustProxy: config.trustProxy,
    bodyLimit: DEFAULT_BODY_LIMIT,
    requestIdHeader: "x-request-id",
    rewriteUrl: (request) => {
      const url = request.url ?? "/";
      originalUrls.set(request, url);
      if (
        config.rootApiAlias &&
        (url === "/api" || url.startsWith("/api/") || url.startsWith("/api?"))
      ) {
        return `${config.basePath}${url}`;
      }
      if (config.rootApiAlias && (url === "/" || url.startsWith("/?"))) {
        return `${config.basePath}/console${url.slice(1)}`;
      }
      if (config.rootApiAlias && (url === "/favicon.ico" || url.startsWith("/favicon.ico?"))) {
        return `${config.basePath}/console${url}`;
      }
      if (
        config.rootApiAlias &&
        (url === "/console" || url.startsWith("/console/") || url.startsWith("/console?"))
      ) {
        return `${config.basePath}${url}`;
      }
      return url;
    },
    genReqId: (request) => {
      const supplied = request.headers["x-request-id"];
      return typeof supplied === "string" && /^[a-zA-Z0-9._:-]{1,128}$/.test(supplied)
        ? supplied
        : crypto.randomUUID();
    },
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await registerOpenApiGenerator(app);
  const authConfig = loadAuthConfig(config);
  if (config.a2aOrigin && !authConfig.users.every((user) => user.token)) {
    throw new Error("WA_A2A_ORIGIN requires token authentication");
  }
  const authenticator = createAuthenticator(authConfig);
  const consoleSessionsFile = join(config.root, "duoflow-data", "console-sessions.json");
  const consoleSessions = createConsoleSessionStore(authConfig, {
    storageFile: consoleSessionsFile,
    warn: (message) => app.log.warn(message),
  });
  const fetchGateway = options.fetchGateway ?? new FetchGateway();
  const tts = new EdgeTtsAdapter();
  const vpsJudge =
    options.vpsJudge ??
    createCommandJudge({
      apiBase: config.llmApiBase,
      apiKey: config.llmApiKey,
      model: config.llmJudgeModel,
      log: app.log,
    });
  const vpsApprovals = options.vpsApprovals ?? createVpsApprovalStore();
  const driveAuthBroker = options.driveAuthBroker ?? buildDriveAuthBroker(config);
  if (config.vpsEnabled && !vpsJudge.available) {
    app.log.warn(
      "WA_VPS_ENABLED 已开启但 LLM judge 未配置（LLM_API_BASE/LLM_API_KEY/LLM_JUDGE_MODEL）：所有命令将要求人工确认",
    );
  }
  const tenants = new Map<string, TenantModules>();
  const conversationReadCache = createConversationReadCache();
  const requestUsers = new WeakMap<FastifyRequest, AuthUser>();
  const rateBuckets = new Map<string, { startedAt: number; count: number }>();
  const metricsRateBuckets = new Map<string, { startedAt: number; count: number }>();
  const metrics = new MetricsRegistry();
  const metricStarts = new WeakMap<FastifyRequest, number>();
  let lastRatePruneAt = Date.now();
  let lastMetricsRatePruneAt = Date.now();

  const tenantFor = (user: AuthUser): TenantModules => {
    let tenant = tenants.get(user.username);
    if (!tenant) {
      const paths = storagePaths(config.root, user, authConfig.multiUser);
      const storagePolicyOptions: StoragePolicyOptions = {
        root: authConfig.multiUser ? paths.base : config.root,
        quotaBytes: config.storageQuotaBytes,
        minFreeBytes: config.diskMinFreeBytes,
      };
      const storagePolicy =
        options.storagePolicyFactory?.(storagePolicyOptions) ??
        new StoragePolicy(storagePolicyOptions);
      const remote = createRemoteTaskStore({
        root: paths.remoteControl,
        storagePolicy,
        warn: (message) => app.log.warn({ user: user.username }, message),
      });
      const evalJobs = createEvalJobStore({
        root: paths.base,
      });
      const consoleEvents = createConsoleEventBus({
        remote,
        evalJobs,
      });
      consoleEvents.subscribe((event) => {
        if (event.type === "task.event" && event.kind !== "delta") {
          const cid =
            event.task.resolvedClientId ||
            event.task.execution?.clientId ||
            event.task.claim?.clientId ||
            event.task.target?.clientId ||
            "";
          const convId = event.task.resolvedConvId || "";
          if (cid && convId) {
            conversationReadCache.invalidateConversation(user.username, cid, convId);
          } else if (cid) {
            conversationReadCache.invalidateClient(user.username, cid);
          }
          return;
        }
        if (event.type === "live_run.updated" && event.run.status !== "running") {
          if (event.run.clientId && event.run.conversationId) {
            conversationReadCache.invalidateConversation(
              user.username,
              event.run.clientId,
              event.run.conversationId,
            );
          }
          return;
        }
        if (event.type === "clients.changed" && event.clientId) {
          conversationReadCache.invalidateClient(user.username, event.clientId);
        }
      });
      tenant = {
        user,
        paths,
        storagePolicy,
        files: new FileWorkspace(
          paths.files,
          [config.authFile, config.envFile, consoleSessionsFile],
          authConfig.multiUser ? [] : [paths.base],
          storagePolicy,
        ),
        remote,
        evalJobs,
        consoleEvents,
      };
      tenants.set(user.username, tenant);
    }
    return tenant;
  };
  // VPS gateway 只接收租户解析器，workspace 与 StoragePolicy 始终来自同一个 tenant。
  const vpsGateway = createVpsExecGateway({
    tenantFor: (user) => {
      const tenant = tenantFor(user);
      return { workspace: tenant.paths.serverWorkspace, storagePolicy: tenant.storagePolicy };
    },
    log: app.log,
    ...(options.vpsSandboxCommand === undefined
      ? {}
      : { sandboxCommand: options.vpsSandboxCommand }),
  });

  app.addHook("onRequest", async (request, reply) => {
    const requestPath = new URL(request.url, "http://127.0.0.1").pathname;
    if (
      ![`${apiMount}/health/live`, `${apiMount}/health/ready`, `${apiMount}/metrics`].includes(
        requestPath,
      )
    ) {
      metricStarts.set(request, performance.now());
    }
    reply.header("cache-control", "no-store");
    reply.header("x-request-id", request.id);
    const origin = request.headers.origin;
    if (origin && config.corsOrigins.includes(origin)) {
      reply.header("access-control-allow-origin", origin);
      reply.header("vary", "Origin");
      reply.header(
        "access-control-allow-headers",
        config.a2aOrigin && requestPath.startsWith(`${apiMount}/a2a/`)
          ? "content-type, content-encoding, authorization, x-request-id, a2a-version"
          : "content-type, content-encoding, authorization, x-request-id",
      );
      reply.header("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    }
    if (request.method === "OPTIONS") {
      await reply.code(204).send();
      return;
    }
    if (
      config.a2aOrigin &&
      request.method === "GET" &&
      requestPath === "/.well-known/agent-card.json"
    )
      return;
    if (
      requestPath !== apiMount &&
      !requestPath.startsWith(`${apiMount}/`) &&
      !isConsoleUiPath(requestPath)
    ) {
      throw new AppError(404, "NOT_FOUND", "请求路径不存在");
    }
    const consumeIpBucket = (
      buckets: Map<string, { startedAt: number; count: number }>,
      key: string,
      windowMs: number,
      max: number,
    ) => {
      const now = Date.now();
      const bucket = buckets.get(key);
      if (!bucket || now - bucket.startedAt >= windowMs) {
        if (buckets.size > 10_000) {
          for (const [k, b] of buckets) {
            if (now - b.startedAt >= windowMs) buckets.delete(k);
          }
        }
        buckets.set(key, { startedAt: now, count: 1 });
        return;
      }
      bucket.count += 1;
      if (bucket.count > max) {
        throw new AppError(429, "RATE_LIMITED", "请求过于频繁，请稍后重试");
      }
    };
    if (requestPath === `${apiMount}/metrics`) {
      if (!config.metricsToken) throw new AppError(404, "NOT_FOUND", "请求路径不存在");
      if (!isMetricsAuthorization(request.headers.authorization, config.metricsToken)) {
        consumeIpBucket(
          metricsRateBuckets,
          `metrics-fail:${request.ip}`,
          METRICS_RATE_LIMIT_WINDOW_MS,
          METRICS_RATE_LIMIT_MAX,
        );
        reply.header("www-authenticate", 'Bearer realm="duoflow-metrics"');
        throw new AppError(401, "AUTH_FAILED", "Metrics 鉴权失败");
      }
      const now = Date.now();
      if (now - lastMetricsRatePruneAt >= METRICS_RATE_LIMIT_WINDOW_MS) {
        for (const [ip, bucket] of metricsRateBuckets) {
          if (now - bucket.startedAt >= METRICS_RATE_LIMIT_WINDOW_MS) metricsRateBuckets.delete(ip);
        }
        lastMetricsRatePruneAt = now;
      }
      consumeIpBucket(
        metricsRateBuckets,
        request.ip,
        METRICS_RATE_LIMIT_WINDOW_MS,
        METRICS_RATE_LIMIT_MAX,
      );
      return;
    }
    if (requestPath === `${apiMount}/health/live`) return;
    if (
      requestPath === `${apiMount}/health/ready` ||
      requestPath === `${apiMount}/drive/oauth/callback` ||
      ((request.method === "GET" || request.method === "HEAD") && isConsoleUiPath(requestPath)) ||
      isConsoleAuthPath(requestPath)
    ) {
      consumeIpBucket(
        rateBuckets,
        `public:${requestPath}:${request.ip}`,
        config.rateLimitWindowMs,
        config.rateLimitMax,
      );
      return;
    }
    let user: AuthUser | null = null;
    if (request.headers.authorization) {
      user = authenticator.authenticate(request.headers.authorization);
    } else {
      const cookieAuth = consoleSessions.resolveUser(request);
      if (cookieAuth) {
        if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
          if (!consoleSessions.verifyCsrf(request, cookieAuth.session)) {
            throw new AppError(403, "CSRF_FAILED", "Console 会话校验失败，请刷新页面重试");
          }
        }
        user = cookieAuth.user;
      } else {
        // Still allow unauthenticated loopback dev mode when authenticator requires no auth.
        user = authenticator.authenticate(undefined);
      }
    }
    if (!user) {
      consumeIpBucket(
        rateBuckets,
        `auth-fail:${request.ip}`,
        config.rateLimitWindowMs,
        config.rateLimitMax,
      );
      reply.header(
        "www-authenticate",
        'Bearer realm="duoflow", Basic realm="duoflow", charset="UTF-8"',
      );
      throw new AppError(401, "AUTH_FAILED", "Server 鉴权失败");
    }
    requestUsers.set(request, user);
    const now = Date.now();
    if (now - lastRatePruneAt >= config.rateLimitWindowMs) {
      for (const [key, bucket] of rateBuckets) {
        if (now - bucket.startedAt >= config.rateLimitWindowMs) rateBuckets.delete(key);
      }
      lastRatePruneAt = now;
    }
    for (const key of [`user:${user.username}`, `ip:${request.ip}`]) {
      const bucket = rateBuckets.get(key);
      if (!bucket || now - bucket.startedAt >= config.rateLimitWindowMs)
        rateBuckets.set(key, { startedAt: now, count: 1 });
      else {
        bucket.count += 1;
        if (bucket.count > config.rateLimitMax)
          throw new AppError(429, "RATE_LIMITED", "请求过于频繁，请稍后重试");
      }
    }
  });

  app.addHook("onResponse", async (request, reply) => {
    const startedAt = metricStarts.get(request);
    if (startedAt === undefined) return;
    const route = request.routeOptions.url || "unknown";
    metrics.observeHttp(request.method, route, reply.statusCode, performance.now() - startedAt);
  });

  app.setErrorHandler(async (error, request, reply) => {
    const appError = error instanceof AppError ? error : undefined;
    const errorRecord = object(error);
    const statusCode =
      appError?.statusCode ??
      (typeof errorRecord.statusCode === "number" ? errorRecord.statusCode : 500);
    const code = appError?.code ?? (statusCode === 400 ? "INVALID_REQUEST" : "INTERNAL_ERROR");
    const message = appError?.expose || statusCode < 500 ? errorMessage(error) : "Server 内部错误";
    if (statusCode >= 500)
      request.log.error({ err: error, requestId: request.id }, "request failed");
    // 超限（413）等错误会在客户端仍在上传时结束响应；不排空请求体就写响应会让
    // socket 被 RST，客户端只能拿到 fetch failed / EPIPE 而看不到状态码。
    await drainRequestBody(request);
    await reply.code(statusCode).send({ ok: false, code, error: message, requestId: request.id });
  });
  app.setNotFoundHandler(async (request, reply) => {
    await drainRequestBody(request);
    await reply.code(404).send({ ok: false, code: "NOT_FOUND", error: "请求路径不存在" });
  });

  const getUser = (request: FastifyRequest): AuthUser => {
    const user = requestUsers.get(request);
    if (!user) throw new AppError(401, "AUTH_FAILED", "Server 鉴权失败");
    return user;
  };
  const getTenant = (request: FastifyRequest): TenantModules => tenantFor(getUser(request));
  let consoleWsGateway: ConsoleWsGateway | undefined;
  const wsGateway = createRemoteWsGateway({
    apiMount,
    authenticator,
    tenantFor,
    log: app.log,
    corsOrigins: config.corsOrigins,
    isTelemetryWatched: (username) => consoleWsGateway?.isLiveWatched(username) ?? false,
  });
  consoleWsGateway = createConsoleWsGateway({
    apiMount,
    authenticator,
    consoleSessions,
    tenantFor,
    log: app.log,
    corsOrigins: config.a2aOrigin ? [...config.corsOrigins, config.a2aOrigin] : config.corsOrigins,
    trustProxy: config.trustProxy,
    onLiveWatchChange: (username, watched) => {
      if (!watched) {
        tenants.get(username)?.consoleEvents.clearUnwatchedRuns();
      }
      wsGateway.setTelemetryWatch(username, watched);
    },
  });
  const issueRemoteWsTicket = (request: FastifyRequest) => wsGateway.issueTicket(getUser(request));
  const callRemoteClientRpc = async (
    request: FastifyRequest,
    clientId: string,
    method: Parameters<typeof wsGateway.callClientRpc>[2],
    params: Record<string, unknown>,
    timeoutMs?: number,
  ) => {
    await getTenant(request).remote.checkRpc(clientId);
    return wsGateway.callClientRpc(getUser(request).username, clientId, method, params, timeoutMs);
  };

  const metricsUsers = authConfig.users.slice(0, METRICS_MAX_TENANTS);
  let metricsSnapshotCache:
    | { readonly snapshot: MetricsSnapshot; readonly expiresAt: number }
    | undefined;
  let metricsSnapshotInFlight: Promise<MetricsSnapshot> | undefined;

  const collectMetricsSnapshot = async (): Promise<MetricsSnapshot> => {
    const metricsTenants = metricsUsers.map((user) => tenantFor(user));
    const snapshot: MetricsSnapshot = {
      remoteTaskCounts: {},
      onlineClients: 0,
      activePulls: 0,
      storageUsageBytes: 0,
      diskAvailableBytes: 0,
    };
    const remoteTaskCounts: Partial<
      Record<import("./remote-control/model.js").RemoteTaskStatus, number>
    > = {};
    let onlineClients = 0;
    let activePulls = 0;
    let storageUsageBytes = 0;
    let diskAvailableBytes = Number.POSITIVE_INFINITY;
    for (const tenant of metricsTenants) {
      const [remote, usage, available] = await Promise.all([
        tenant.remote.stats(),
        tenant.storagePolicy.usageBytes(),
        tenant.storagePolicy.availableBytes(),
      ]);
      for (const [status, count] of Object.entries(remote.statusCounts)) {
        const typedStatus = status as import("./remote-control/model.js").RemoteTaskStatus;
        remoteTaskCounts[typedStatus] = (remoteTaskCounts[typedStatus] ?? 0) + (count ?? 0);
      }
      onlineClients += remote.onlineClients;
      activePulls += remote.activePulls;
      storageUsageBytes += usage;
      diskAvailableBytes = Math.min(diskAvailableBytes, available);
    }
    return {
      ...snapshot,
      remoteTaskCounts,
      onlineClients,
      activePulls,
      storageUsageBytes,
      diskAvailableBytes: Number.isFinite(diskAvailableBytes) ? diskAvailableBytes : 0,
    };
  };

  const metricsSnapshot = async (): Promise<MetricsSnapshot> => {
    const now = Date.now();
    if (metricsSnapshotCache && metricsSnapshotCache.expiresAt > now)
      return metricsSnapshotCache.snapshot;
    if (metricsSnapshotInFlight) return metricsSnapshotInFlight;

    const pending = collectMetricsSnapshot();
    metricsSnapshotInFlight = pending;
    try {
      const snapshot = await pending;
      metricsSnapshotCache = { snapshot, expiresAt: Date.now() + METRICS_SNAPSHOT_TTL_MS };
      return snapshot;
    } finally {
      if (metricsSnapshotInFlight === pending) metricsSnapshotInFlight = undefined;
    }
  };

  const recordAuthFailure = (request: FastifyRequest): void => {
    const now = Date.now();
    const key = `auth-fail:${request.ip}`;
    const bucket = rateBuckets.get(key);
    if (!bucket || now - bucket.startedAt >= config.rateLimitWindowMs) {
      rateBuckets.set(key, { startedAt: now, count: 1 });
      return;
    }
    bucket.count += 1;
    if (bucket.count > config.rateLimitMax) {
      throw new AppError(429, "RATE_LIMITED", "请求过于频繁，请稍后重试");
    }
  };

  const routeContext: RouteContext = {
    apiMount,
    consoleMount,
    config,
    authConfig,
    authenticator,
    consoleSessions,
    getOriginalUrl: (request) => originalUrls.get(request.raw) ?? request.raw.url ?? request.url,
    recordAuthFailure,
    fetchGateway,
    tts,
    vpsGateway,
    vpsJudge,
    vpsApprovals,
    ...(driveAuthBroker ? { driveAuthBroker } : {}),
    getTenant,
    issueRemoteWsTicket,
    callRemoteClientRpc,
    conversationReadCache,
    tenantFor,
    metrics,
    metricsSnapshot,
  };
  await registerHealthRoutes(app, routeContext);
  await registerRemoteControlRoutes(app, routeContext);
  const a2aOrigin = config.a2aOrigin;
  if (a2aOrigin)
    await app.register(async (scope) => registerA2ARoutes(scope, routeContext, a2aOrigin));
  await registerFetchFileRoutes(app, routeContext);
  await registerArchiveRoutes(app, routeContext);
  await registerConfigSyncRoutes(app, routeContext);
  await registerTrajectoryRoutes(app, routeContext);
  await registerEvalRoutes(app, routeContext);
  if (driveAuthBroker) await registerDriveAuthRoutes(app, routeContext);
  await registerTtsRoutes(app, routeContext);
  await registerVpsRoutes(app, routeContext);
  await registerConsoleRoutes(app, routeContext);

  await registerOpenApiRoutes(app, apiMount);

  app.server.on("upgrade", (request, socket, head) => {
    if (
      config.rootApiAlias &&
      request.url &&
      (request.url === "/api" || request.url.startsWith("/api/") || request.url.startsWith("/api?"))
    ) {
      request.url = `${config.basePath}${request.url}`;
    }
    const parsedUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    if (parsedUrl.pathname === consoleWsGateway.wsPath) {
      consoleWsGateway.handleUpgrade(request, socket, head);
      return;
    }
    if (parsedUrl.pathname === wsGateway.wsPath) {
      wsGateway.handleUpgrade(request, socket, head);
      return;
    }
    socket.destroy();
  });

  let wsShutDown = false;
  const shutdownWsGateways = (): void => {
    if (wsShutDown) return;
    wsShutDown = true;
    consoleWsGateway.shutdown();
    wsGateway.shutdown();
  };

  app.addHook("preClose", async () => {
    shutdownWsGateways();
  });

  app.addHook("onClose", async () => {
    shutdownWsGateways();
    conversationReadCache.clear();
    await drainApp(app);
  });
  let drainPromise: Promise<void> | undefined;
  appDrainers.set(app, () => {
    drainPromise ??= Promise.all([
      consoleSessions.flush(),
      ...[...tenants.values()].map((tenant) => tenant.consoleEvents.shutdown()),
      ...[...tenants.values()].map((tenant) => tenant.remote.shutdown()),
      ...[...tenants.values()].map((tenant) => tenant.evalJobs.shutdown()),
    ]).then(() => undefined);
    return drainPromise;
  });
  return app;
}

export async function drainApp(app: FastifyInstance): Promise<void> {
  await appDrainers.get(app)?.();
}
