import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { DUOFLOW_LOGO_DATA_URL } from "../../branding/logo.js";
import { AppError, isNodeError } from "../../shared/errors.js";
import { ArchiveRepository } from "../../storage/archive-repository.js";
import { SERVER_VERSION } from "../../version.js";
import type { RouteContext } from "../route-context.js";
import { computeTrajectoryAnalytics, loadHydratedTrajectoryItems } from "./trajectory-routes.js";

const CONSOLE_ASSETS_DIR = new URL("../../../assets/console/", import.meta.url);
const CONSOLE_CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self' data:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
].join("; ");

const STATIC_ASSET_TYPES: Readonly<Record<string, string>> = {
  "console.css": "text/css; charset=utf-8",
  "app.js": "application/javascript; charset=utf-8",
  "api.js": "application/javascript; charset=utf-8",
  "i18n.js": "application/javascript; charset=utf-8",
  "utils.js": "application/javascript; charset=utf-8",
  "view-overview.js": "application/javascript; charset=utf-8",
  "view-collaboration.js": "application/javascript; charset=utf-8",
  "view-remote.js": "application/javascript; charset=utf-8",
  "view-trajectories.js": "application/javascript; charset=utf-8",
  "traj-diagnostics.js": "application/javascript; charset=utf-8",
  "traj-analytics.js": "application/javascript; charset=utf-8",
  "view-sync.js": "application/javascript; charset=utf-8",
};

const TrajectoryAnalyticsQuerySchema = z.object({
  days: z.coerce.number().int().min(0).max(365).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  origin: z.string().trim().min(1).max(300).optional(),
  extensionVersion: z.string().trim().min(1).max(40).optional(),
  outcome: z.string().trim().min(1).max(120).optional(),
  hasIssues: z.enum(["true", "false"]).optional(),
});

const ConsoleLoginBodySchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("password"),
      username: z.string().trim().min(1).max(200),
      password: z.string().min(1).max(2000),
    })
    .strict(),
  z
    .object({
      mode: z.literal("token"),
      token: z.string().trim().min(1).max(4000),
    })
    .strict(),
]);

function applyConsoleSecurityHeaders(reply: FastifyReply): void {
  reply.header("content-security-policy", CONSOLE_CSP);
  reply.header("x-content-type-options", "nosniff");
  reply.header("x-frame-options", "DENY");
  reply.header("referrer-policy", "no-referrer");
}

function readAsset(filename: string): string {
  return fs.readFileSync(new URL(filename, CONSOLE_ASSETS_DIR), "utf8");
}

function buildConsoleHtml(assetBase: string): string {
  const escapedBase = assetBase.replace(/"/g, "&quot;");
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark light">
  <meta name="duoflow-console-base" content="${escapedBase}">
  <meta name="duoflow-server-version" content="${SERVER_VERSION}">
  <title>DuoFlow Console</title>
  <link rel="icon" type="image/png" href="${DUOFLOW_LOGO_DATA_URL}">
  <link rel="stylesheet" href="${escapedBase}/assets/console.css?v=${SERVER_VERSION}">
</head>
<body>
  <div id="app">
    <div class="df-boot">
      <div class="df-boot-spinner"></div>
    </div>
  </div>
  <div class="df-toast-stack" id="df-toast-stack" role="status" aria-live="polite" aria-atomic="false"></div>
  <div class="df-sr-only" id="df-toast-alert" role="alert" aria-live="assertive" aria-atomic="true"></div>
  <script type="module" src="${escapedBase}/assets/app.js?v=${SERVER_VERSION}"></script>
</body>
</html>`;
}

function isAuthRequired(context: RouteContext): boolean {
  const { authConfig } = context;
  return authConfig.multiUser || authConfig.users.some((user) => user.password || user.token);
}

async function readJsonSafe(filePath: string): Promise<unknown | null> {
  try {
    return JSON.parse(await fs.promises.readFile(filePath, "utf8")) as unknown;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return null;
    return null;
  }
}

export async function registerConsoleRoutes(
  app: FastifyInstance,
  context: RouteContext,
): Promise<void> {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { apiMount, consoleMount } = context;

  // Serve Web Console HTML shell & static assets on both `${basePath}/console` and `${apiMount}/console`
  // so it works seamlessly behind proxies forwarding either root paths or only `/api/*`.
  const mountConsoleUiAt = (mountPrefix: string) => {
    const serveIndex = async (request: FastifyRequest, reply: FastifyReply) => {
      // Determine the browser-visible prefix for asset links (honoring reverse proxies & rootApiAlias).
      const rawPath = new URL(context.getOriginalUrl(request) || mountPrefix, "http://127.0.0.1")
        .pathname;
      const trimmed =
        rawPath === "/"
          ? "/console"
          : rawPath.endsWith("/") && rawPath.length > 1
            ? rawPath.slice(0, -1)
            : rawPath;
      applyConsoleSecurityHeaders(reply);
      reply.header("cache-control", "no-store");
      return reply.type("text/html; charset=utf-8").send(buildConsoleHtml(trimmed));
    };

    app.get(mountPrefix, { schema: { hide: true } }, serveIndex);
    app.get(`${mountPrefix}/`, { schema: { hide: true } }, serveIndex);
    app.get(`${mountPrefix}/assets/:file`, { schema: { hide: true } }, async (request, reply) => {
      const { file } = request.params as { file: string };
      const contentType = STATIC_ASSET_TYPES[file];
      if (!contentType) {
        throw new AppError(404, "NOT_FOUND", "静态资源不存在");
      }
      applyConsoleSecurityHeaders(reply);
      reply.header("cache-control", "no-cache");
      return reply.type(contentType).send(readAsset(file));
    });
  };

  mountConsoleUiAt(consoleMount);
  mountConsoleUiAt(`${apiMount}/console`);

  // Console Authentication endpoints (reuse existing server auth config — zero duplicate credential stores).
  app.get(`${apiMount}/console/auth/me`, { schema: { hide: true } }, async (request, reply) => {
    const authRequired = isAuthRequired(context);
    const multiUser = context.authConfig.multiUser;
    const supportsPassword = context.authConfig.users.some((u) => Boolean(u.password));
    const supportsToken = context.authConfig.users.some((u) => Boolean(u.token));

    const resolved = context.consoleSessions.resolveUser(request);
    if (resolved) {
      context.consoleSessions.setCookie(request, reply, resolved.session);
      return {
        ok: true,
        authenticated: true,
        authRequired,
        multiUser,
        supportsPassword,
        supportsToken,
        serverVersion: SERVER_VERSION,
        user: { username: resolved.user.username },
        csrfToken: resolved.session.csrfToken,
      };
    }

    const headerUser = request.headers.authorization
      ? context.authenticator.authenticate(request.headers.authorization)
      : null;
    if (headerUser) {
      const session = context.consoleSessions.create(headerUser);
      await context.consoleSessions.flush();
      context.consoleSessions.setCookie(request, reply, session);
      return {
        ok: true,
        authenticated: true,
        authRequired,
        multiUser,
        supportsPassword,
        supportsToken,
        serverVersion: SERVER_VERSION,
        user: { username: headerUser.username },
        csrfToken: session.csrfToken,
      };
    }

    if (!authRequired) {
      const defaultUser = context.authConfig.users[0] ?? { username: "default" };
      const session = context.consoleSessions.create(defaultUser);
      await context.consoleSessions.flush();
      context.consoleSessions.setCookie(request, reply, session);
      return {
        ok: true,
        authenticated: true,
        authRequired: false,
        multiUser: false,
        supportsPassword,
        supportsToken,
        serverVersion: SERVER_VERSION,
        user: { username: defaultUser.username },
        csrfToken: session.csrfToken,
      };
    }

    return {
      ok: true,
      authenticated: false,
      authRequired: true,
      multiUser,
      supportsPassword,
      supportsToken,
      serverVersion: SERVER_VERSION,
    };
  });

  api.post(
    `${apiMount}/console/auth/login`,
    {
      bodyLimit: 16 * 1024,
      schema: { hide: true, body: ConsoleLoginBodySchema },
    },
    async (request, reply) => {
      const body = request.body;
      const authHeader =
        body.mode === "token"
          ? `Bearer ${body.token}`
          : `Basic ${Buffer.from(`${body.username}:${body.password}`, "utf8").toString("base64")}`;
      const user = context.authenticator.authenticate(authHeader);
      if (!user) {
        context.recordAuthFailure(request);
        throw new AppError(401, "AUTH_FAILED", "用户名、密码或访问 Token 不正确");
      }
      context.consoleSessions.destroy(request);
      const session = context.consoleSessions.create(user);
      await context.consoleSessions.flush();
      context.consoleSessions.setCookie(request, reply, session);
      return {
        ok: true,
        authenticated: true,
        authRequired: isAuthRequired(context),
        multiUser: context.authConfig.multiUser,
        supportsPassword: context.authConfig.users.some((u) => Boolean(u.password)),
        supportsToken: context.authConfig.users.some((u) => Boolean(u.token)),
        serverVersion: SERVER_VERSION,
        user: { username: user.username },
        csrfToken: session.csrfToken,
      };
    },
  );

  app.post(
    `${apiMount}/console/auth/logout`,
    { schema: { hide: true } },
    async (request, reply) => {
      const resolved = context.consoleSessions.resolveUser(request);
      if (resolved && !context.consoleSessions.verifyCsrf(request, resolved.session)) {
        throw new AppError(403, "CSRF_FAILED", "Console 会话校验失败，请刷新页面重试");
      }
      context.consoleSessions.destroy(request);
      await context.consoleSessions.flush();
      context.consoleSessions.clearCookie(request, reply);
      return { ok: true, authenticated: false };
    },
  );

  app.get(
    `${apiMount}/console/collaboration`,
    { schema: { hide: true } },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const remote = context.getTenant(request).remote;
      return { nodes: await remote.collaboration(), access: await remote.access() };
    },
  );
  app.put(
    `${apiMount}/console/access`,
    { schema: { hide: true }, bodyLimit: 256 * 1024 },
    async (request) => {
      const session = context.consoleSessions.resolveUser(request);
      if (
        request.headers.authorization ||
        !session ||
        !context.consoleSessions.verifyCsrf(request, session.session)
      )
        throw new AppError(403, "CONSOLE_REQUIRED", "请在控制台登录后管理权限");
      return { access: await context.getTenant(request).remote.saveAccess(request.body) };
    },
  );
  // Authenticated Overview aggregation endpoint for fast Console rendering.
  app.get(`${apiMount}/console/overview`, { schema: { hide: true } }, async (request) => {
    const tenant = context.getTenant(request);
    const [clients, remoteStats, taskPage, usageBytes, availableBytes] = await Promise.all([
      tenant.remote.clients(),
      tenant.remote.stats(),
      tenant.remote.page({ limit: 1 }),
      tenant.storagePolicy.usageBytes(),
      tenant.storagePolicy.availableBytes(),
    ]);

    // Trajectories summary from hydrated tenant index
    const trajItems = await loadHydratedTrajectoryItems(tenant.paths.base).catch(() => []);
    const trajIssues = trajItems.filter(
      (item) => item.hasIssues === true || item.outcome === "failed" || item.outcome === "aborted",
    ).length;
    const trajUntriagedIssues = trajItems.filter(
      (item) =>
        (item.hasIssues === true || item.outcome === "failed" || item.outcome === "aborted") &&
        (item.triageStatus ?? "untriaged") === "untriaged",
    ).length;

    // Config Sync summary
    const configSyncMeta = (await readJsonSafe(
      path.join(tenant.paths.base, "config-sync", "config-sync.v1.json"),
    )) as { updatedAt?: number; summary?: Record<string, unknown> } | null;
    let configHistoryCount = 0;
    try {
      const histFiles = await fs.promises.readdir(
        path.join(tenant.paths.base, "config-sync", "history"),
      );
      configHistoryCount = histFiles.filter((f) => f.endsWith(".json")).length;
    } catch {
      configHistoryCount = 0;
    }

    // Archive v5 summary
    const archiveRepo = new ArchiveRepository(tenant.paths, tenant.storagePolicy, {
      maxTenantBytes: context.config.archiveMaxTenantBytes,
      retentionCount: context.config.archiveRetentionSnapshots,
      retentionBytes: context.config.archiveRetentionBytes,
    });
    const archiveResult = await archiveRepo
      .listSnapshots({ limit: 20 })
      .catch(() => ({ snapshots: [] as Array<{ createdAt?: number }> }));
    const archiveSnapshots = archiveResult.snapshots;

    const vpsReady = context.config.vpsEnabled && context.vpsJudge.available;
    const a2aOrigin = context.config.a2aOrigin || null;
    const a2aEnabled = Boolean(a2aOrigin);
    const a2aNodeCount = clients.filter((c) => c.a2aVersion === "1.0").length;
    const { a2aTaskCount, a2aActiveCount, scheduledCount, attentionCount } = taskPage.summary;
    const capabilities = [
      "fetch",
      "fetch_batch",
      "fs",
      "tts",
      "remote_control",
      ...(a2aEnabled ? ["a2a_1_0"] : []),
      "archive_v5",
      "config_sync",
      "trajectories",
      ...(context.driveAuthBroker ? ["drive_auth_managed"] : []),
      ...(vpsReady ? ["vps"] : []),
    ];

    return {
      ok: true,
      server: {
        version: SERVER_VERSION,
        uptime: Math.round(process.uptime()),
        basePath: context.apiMount,
        multiUser: context.authConfig.multiUser,
        username: tenant.user.username,
        capabilities,
      },
      a2a: {
        enabled: a2aEnabled,
        origin: a2aOrigin,
        cardUrl: a2aOrigin ? `${a2aOrigin}/.well-known/agent-card.json` : null,
        endpointUrl: a2aOrigin ? `${a2aOrigin}${context.apiMount}/a2a` : null,
        nodeCount: a2aNodeCount,
        taskCount: a2aTaskCount,
        activeCount: a2aActiveCount,
        scheduledCount,
        attentionCount,
      },
      storage: {
        usageBytes,
        availableBytes,
        quotaBytes: context.config.storageQuotaBytes,
      },
      remote: {
        onlineClients: clients.length,
        a2aNodeCount,
        totalTabs: clients.reduce((sum, c) => sum + c.tabs.length, 0),
        activePulls: remoteStats.activePulls,
        activeCount: taskPage.summary.activeCount,
        statusCounts: remoteStats.statusCounts,
        scheduledCount,
        attentionCount,
      },
      trajectories: {
        total: trajItems.length,
        issueCount: trajIssues,
        untriagedIssues: trajUntriagedIssues,
        latestReceivedAt: trajItems[0]?.receivedAt ?? null,
      },
      configSync: {
        found: Boolean(configSyncMeta),
        updatedAt: configSyncMeta?.updatedAt ?? null,
        historyCount: configHistoryCount,
        summary: configSyncMeta?.summary ?? null,
      },
      archives: {
        count: archiveSnapshots.length,
        latestCreatedAt: archiveSnapshots[0]?.createdAt ?? null,
      },
    };
  });

  // Aggregated trajectory analytics for Console Trends, Tool Failures & Version/Model benchmarks.
  api.get(
    `${apiMount}/console/trajectories/analytics`,
    {
      schema: {
        hide: true,
        querystring: TrajectoryAnalyticsQuerySchema,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const items = await loadHydratedTrajectoryItems(tenant.paths.base);
      return computeTrajectoryAnalytics(items, {
        ...(request.query.days !== undefined ? { days: request.query.days } : {}),
        ...(request.query.model ? { model: request.query.model } : {}),
        ...(request.query.origin ? { origin: request.query.origin } : {}),
        ...(request.query.extensionVersion
          ? { extensionVersion: request.query.extensionVersion }
          : {}),
        ...(request.query.outcome ? { outcome: request.query.outcome } : {}),
        ...(request.query.hasIssues !== undefined
          ? { hasIssues: request.query.hasIssues === "true" }
          : {}),
      });
    },
  );
}
