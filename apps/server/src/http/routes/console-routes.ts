import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { DUOFLOW_ADMIN_LOGO_DATA_URL } from "../../branding/logo.js";
import { AppError, isNodeError } from "../../shared/errors.js";
import { ArchiveRepository } from "../../storage/archive-repository.js";
import { SERVER_VERSION } from "../../version.js";
import type { RouteContext, TenantModules } from "../route-context.js";
import { summarizeEvalsForOverview } from "./eval-routes.js";
import {
  computeTrajectoryAnalytics,
  loadHydratedTrajectoryItems,
  type TrajectoryIndexItem,
} from "./trajectory-routes.js";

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
  "ws-client.js": "application/javascript; charset=utf-8",
  "i18n.js": "application/javascript; charset=utf-8",
  "utils.js": "application/javascript; charset=utf-8",
  "markdown.js": "application/javascript; charset=utf-8",
  "view-overview.js": "application/javascript; charset=utf-8",
  "view-collaboration.js": "application/javascript; charset=utf-8",
  "view-remote.js": "application/javascript; charset=utf-8",
  "view-trajectories.js": "application/javascript; charset=utf-8",
  "traj-diagnostics.js": "application/javascript; charset=utf-8",
  "traj-analytics.js": "application/javascript; charset=utf-8",
  "view-evals.js": "application/javascript; charset=utf-8",
  "view-sync.js": "application/javascript; charset=utf-8",
  "admin-logo.svg": "image/svg+xml; charset=utf-8",
  "admin-favicon.svg": "image/svg+xml; charset=utf-8",
  "admin-icon.png": "image/png",
  "admin-apple-touch-icon.png": "image/png",
  "admin-favicon.ico": "image/x-icon",
};

const TrajectoryAnalyticsQuerySchema = z.object({
  days: z.coerce.number().int().min(0).max(365).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  origin: z.string().trim().min(1).max(300).optional(),
  extensionVersion: z.string().trim().min(1).max(40).optional(),
  client: z.string().trim().min(1).max(200).optional(),
  outcome: z.string().trim().min(1).max(120).optional(),
  hasIssues: z.enum(["true", "false"]).optional(),
});

const ArchiveClientBodySchema = z
  .object({
    archived: z.boolean(),
    clientName: z.string().trim().max(200).optional(),
  })
  .strict();

const STALE_EMPTY_CLIENT_MS = 14 * 24 * 60 * 60 * 1000;

interface MergedConsoleClient {
  clientId: string;
  clientName: string;
  online: boolean;
  synthetic: boolean;
  archived: boolean;
  staleEmpty: boolean;
  tabs: Array<{
    tabId: string;
    host: string;
    url: string;
    title: string;
    state: string;
    activeConvId: string;
    recentConversations: Array<{ id: string; title: string; updatedAt: number }>;
  }>;
  a2aVersion?: "1.0";
  capabilities: string[];
  extensionVersion: string | null;
  platform: string | null;
  firstSeenAt: number;
  lastSeenAt: number;
  updatedAt: number;
  lastDisconnectedAt: number | null;
  access: {
    remote: boolean;
    a2a: boolean;
    rpc: boolean;
    restricted: boolean;
  };
  trajectoryCount: number;
  trajectoryIssueCount: number;
  latestTrajectoryAt: number | null;
  avgCacheHitRatio: number | null;
  warmCacheHitRatio: number | null;
  taskCount: number;
  activeTaskCount: number;
  lastTaskAt: number | null;
}

async function buildMergedConsoleClients(
  tenant: TenantModules,
  preloaded?: {
    onlineClients?: Awaited<ReturnType<TenantModules["remote"]["clients"]>>;
    trajItems?: TrajectoryIndexItem[];
  },
) {
  const [onlineClients, knownClients, access, traceNodes, trajItems] = await Promise.all([
    preloaded?.onlineClients ?? tenant.remote.clients(),
    tenant.remote.knownClients(),
    tenant.remote.access(),
    tenant.remote.collaboration(),
    preloaded?.trajItems ?? loadHydratedTrajectoryItems(tenant.paths.base).catch(() => []),
  ]);

  const nowTs = Date.now();
  const map = new Map<
    string,
    MergedConsoleClient & {
      _cacheSum: number;
      _cacheCount: number;
      _warmSum: number;
      _warmCount: number;
    }
  >();

  const ensureEntry = (clientId: string, init: { clientName?: string; synthetic?: boolean }) => {
    let entry = map.get(clientId);
    if (!entry) {
      entry = {
        clientId,
        clientName: init.clientName?.trim() || "",
        online: false,
        synthetic: Boolean(init.synthetic),
        archived: false,
        staleEmpty: false,
        tabs: [],
        capabilities: [],
        extensionVersion: null,
        platform: null,
        firstSeenAt: 0,
        lastSeenAt: 0,
        updatedAt: 0,
        lastDisconnectedAt: null,
        access: {
          remote: access.remote,
          a2a: access.a2a,
          rpc: access.rpc,
          restricted: !(access.remote && access.a2a && access.rpc),
        },
        trajectoryCount: 0,
        trajectoryIssueCount: 0,
        latestTrajectoryAt: null,
        avgCacheHitRatio: null,
        warmCacheHitRatio: null,
        taskCount: 0,
        activeTaskCount: 0,
        lastTaskAt: null,
        _cacheSum: 0,
        _cacheCount: 0,
        _warmSum: 0,
        _warmCount: 0,
      };
      map.set(clientId, entry);
    }
    if (init.clientName?.trim() && !entry.clientName) {
      entry.clientName = init.clientName.trim();
    }
    return entry;
  };

  const bumpSeen = (entry: MergedConsoleClient, ts: number) => {
    if (!Number.isFinite(ts) || ts <= 0) return;
    if (entry.firstSeenAt === 0 || ts < entry.firstSeenAt) entry.firstSeenAt = ts;
    if (ts > entry.lastSeenAt) entry.lastSeenAt = ts;
    if (ts > entry.updatedAt) entry.updatedAt = ts;
  };

  // 1. Known persistent client directory (including archived tombstones for real or synthetic IDs)
  for (const known of knownClients) {
    const isSynthetic = known.clientId.startsWith("name:");
    const entry = ensureEntry(known.clientId, {
      clientName: known.clientName || (isSynthetic ? known.clientId.slice(5) : ""),
      synthetic: isSynthetic,
    });
    if (known.clientName) entry.clientName = known.clientName;
    if (known.extensionVersion) entry.extensionVersion = known.extensionVersion;
    if (known.platform) entry.platform = known.platform;
    if (known.a2aVersion) entry.a2aVersion = known.a2aVersion;
    if (known.archived) entry.archived = true;
    if (known.lastDisconnectedAt) entry.lastDisconnectedAt = known.lastDisconnectedAt;
    bumpSeen(entry, known.firstSeenAt);
    bumpSeen(entry, known.lastSeenAt);
  }

  // 2. Live online clients (authoritative for online state, tabs, updatedAt)
  for (const live of onlineClients) {
    const entry = ensureEntry(live.clientId, { clientName: live.clientName, synthetic: false });
    entry.online = true;
    entry.synthetic = false;
    entry.archived = false;
    if (live.clientName) entry.clientName = live.clientName;
    if (live.a2aVersion) entry.a2aVersion = live.a2aVersion;
    if (live.capabilities?.length) entry.capabilities = [...live.capabilities];
    entry.tabs = live.tabs;
    entry.updatedAt = live.updatedAt;
    bumpSeen(entry, live.updatedAt);
  }

  // 3. Access device rules
  for (const rule of access.devices) {
    const entry = ensureEntry(rule.clientId, { synthetic: false });
    const effRemote = access.remote && rule.remote;
    const effA2a = access.a2a && rule.a2a;
    const effRpc = access.rpc && rule.rpc;
    entry.access = {
      remote: effRemote,
      a2a: effA2a,
      rpc: effRpc,
      restricted: !(effRemote && effA2a && effRpc),
    };
  }

  // 4. Retained remote tasks
  for (const node of traceNodes) {
    if (!node.clientId) continue;
    const entry = ensureEntry(node.clientId, { synthetic: false });
    entry.taskCount += 1;
    if (node.finishedAt === null) entry.activeTaskCount += 1;
    const taskTs = node.finishedAt ?? node.createdAt;
    if (entry.lastTaskAt === null || taskTs > entry.lastTaskAt) entry.lastTaskAt = taskTs;
    bumpSeen(entry, node.createdAt);
    if (node.finishedAt) bumpSeen(entry, node.finishedAt);
  }

  // 5. Hydrated trajectories (pre-register real clientIds from trajectories first so legacy name-only traces can merge unambiguously)
  for (const item of trajItems) {
    const realId = item.clientId?.trim();
    if (realId) {
      ensureEntry(realId, {
        ...(item.clientName ? { clientName: item.clientName } : {}),
        synthetic: false,
      });
    }
  }

  const realClientsByName = new Map<string, string[]>();
  for (const entry of map.values()) {
    if (!entry.synthetic && entry.clientName) {
      const list = realClientsByName.get(entry.clientName) ?? [];
      list.push(entry.clientId);
      realClientsByName.set(entry.clientName, list);
    }
  }

  for (const item of trajItems) {
    let targetId = item.clientId?.trim() || "";
    let synthetic = false;
    if (!targetId && item.clientName?.trim()) {
      const matchedReal = realClientsByName.get(item.clientName.trim());
      if (matchedReal && matchedReal.length === 1 && matchedReal[0]) {
        targetId = matchedReal[0];
      } else {
        targetId = `name:${item.clientName.trim()}`;
        synthetic = true;
      }
    }
    if (!targetId) continue;

    const entry = ensureEntry(targetId, {
      ...(item.clientName ? { clientName: item.clientName } : {}),
      synthetic,
    });
    entry.trajectoryCount += 1;
    const isIssue =
      item.hasIssues === true || item.outcome === "failed" || item.outcome === "aborted";
    if (isIssue) entry.trajectoryIssueCount += 1;
    if (entry.latestTrajectoryAt === null || item.receivedAt > entry.latestTrajectoryAt) {
      entry.latestTrajectoryAt = item.receivedAt;
      if (item.extensionVersion) entry.extensionVersion = item.extensionVersion;
      if (item.clientName && !entry.clientName) entry.clientName = item.clientName;
    }
    if (typeof item.avgCacheHitRatio === "number" && Number.isFinite(item.avgCacheHitRatio)) {
      entry._cacheSum += item.avgCacheHitRatio;
      entry._cacheCount += 1;
    }
    if (typeof item.warmCacheHitRatio === "number" && Number.isFinite(item.warmCacheHitRatio)) {
      entry._warmSum += item.warmCacheHitRatio;
      entry._warmCount += 1;
    }
    bumpSeen(entry, item.receivedAt);
  }

  const clients: MergedConsoleClient[] = [];
  for (const entry of map.values()) {
    // Drop orphaned synthetic tombstones that have no trajectories anymore and aren't archived
    if (entry.synthetic && entry.trajectoryCount === 0 && !entry.archived) continue;
    const { _cacheSum, _cacheCount, _warmSum, _warmCount, ...clean } = entry;
    clean.avgCacheHitRatio = _cacheCount > 0 ? _cacheSum / _cacheCount : null;
    clean.warmCacheHitRatio = _warmCount > 0 ? _warmSum / _warmCount : null;
    clean.staleEmpty =
      !clean.online &&
      !clean.archived &&
      clean.trajectoryCount === 0 &&
      clean.taskCount === 0 &&
      clean.lastSeenAt > 0 &&
      nowTs - clean.lastSeenAt > STALE_EMPTY_CLIENT_MS;
    clients.push(clean);
  }

  clients.sort(
    (a, b) =>
      Number(a.archived) - Number(b.archived) ||
      Number(b.online) - Number(a.online) ||
      (a.online && b.online ? 0 : b.lastSeenAt - a.lastSeenAt) ||
      (a.clientName || a.clientId).localeCompare(b.clientName || b.clientId) ||
      a.clientId.localeCompare(b.clientId),
  );

  const activeClients = clients.filter((c) => !c.archived);
  const onlineCount = activeClients.filter((c) => c.online).length;
  const offlineCount = activeClients.length - onlineCount;
  const archivedCount = clients.length - activeClients.length;

  return {
    clients,
    onlineCount,
    offlineCount,
    totalCount: activeClients.length,
    archivedCount,
  };
}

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

function readAsset(filename: string): Buffer {
  return fs.readFileSync(new URL(filename, CONSOLE_ASSETS_DIR));
}

function buildConsoleHtml(assetBase: string): string {
  const escapedBase = assetBase.replace(/"/g, "&quot;");
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark light">
  <meta name="theme-color" content="#101116" media="(prefers-color-scheme: dark)">
  <meta name="theme-color" content="#fbfbfd" media="(prefers-color-scheme: light)">
  <meta name="duoflow-console-base" content="${escapedBase}">
  <meta name="duoflow-console-app" content="server-console">
  <meta name="duoflow-server-version" content="${SERVER_VERSION}">
  <meta name="duoflow-admin-logo" content="${escapedBase}/assets/admin-logo.svg?v=${SERVER_VERSION}">
  <title>DuoFlow Console</title>
  <link rel="icon" type="image/svg+xml" href="${escapedBase}/assets/admin-favicon.svg?v=${SERVER_VERSION}">
  <link rel="alternate icon" type="image/png" sizes="64x64" href="${escapedBase}/assets/admin-icon.png?v=${SERVER_VERSION}">
  <link rel="apple-touch-icon" sizes="180x180" href="${escapedBase}/assets/admin-apple-touch-icon.png?v=${SERVER_VERSION}">
  <link rel="stylesheet" href="${escapedBase}/assets/console.css?v=${SERVER_VERSION}">
</head>
<body>
  <div id="app">
    <div class="df-boot" role="status" aria-live="polite" aria-label="Loading DuoFlow Console">
      <div class="df-boot-card">
        <div class="df-boot-orb" aria-hidden="true">
          <span class="df-boot-ring df-boot-ring-outer"></span>
          <span class="df-boot-ring df-boot-ring-inner"></span>
          <img class="df-boot-logo" src="${DUOFLOW_ADMIN_LOGO_DATA_URL}" alt="" width="30" height="30">
        </div>
        <div class="df-boot-brand">
          <span class="df-boot-name">DuoFlow Console</span>
          <span class="df-boot-ver">v${SERVER_VERSION}</span>
        </div>
        <div class="df-boot-bar" aria-hidden="true"><span></span></div>
        <div class="df-boot-label">
          <span>正在连接控制台</span>
          <span class="df-loading-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        </div>
      </div>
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
    app.get(`${mountPrefix}/favicon.ico`, { schema: { hide: true } }, async (_request, reply) => {
      applyConsoleSecurityHeaders(reply);
      reply.header("cache-control", "public, max-age=86400");
      return reply.type("image/x-icon").send(readAsset("admin-favicon.ico"));
    });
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
  app.get(`${apiMount}/console/clients`, { schema: { hide: true } }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const tenant = context.getTenant(request);
    const merged = await buildMergedConsoleClients(tenant);
    return {
      ok: true,
      ...merged,
    };
  });

  api.post(
    `${apiMount}/console/clients/:clientId/archive`,
    {
      schema: {
        hide: true,
        params: z.object({ clientId: z.string().trim().min(1).max(200) }),
        body: ArchiveClientBodySchema,
      },
      bodyLimit: 16 * 1024,
    },
    async (request) => {
      const session = context.consoleSessions.resolveUser(request);
      if (
        request.headers.authorization ||
        !session ||
        !context.consoleSessions.verifyCsrf(request, session.session)
      ) {
        throw new AppError(403, "CONSOLE_REQUIRED", "请在控制台登录后管理设备记录");
      }
      const tenant = context.getTenant(request);
      const clientId = request.params.clientId;
      if (request.body.archived) {
        const online = await tenant.remote.clients();
        if (online.some((c) => c.clientId === clientId)) {
          throw new AppError(409, "CLIENT_ONLINE", "无法归档当前在线的设备");
        }
      }
      const fallbackName =
        request.body.clientName || (clientId.startsWith("name:") ? clientId.slice(5) : undefined);
      const updated = await tenant.remote.setClientArchived(
        clientId,
        request.body.archived,
        fallbackName,
      );
      return { ok: true, client: updated };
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
    const mergedFleet = await buildMergedConsoleClients(tenant, {
      onlineClients: clients,
      trajItems,
    });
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

    const evalsSummary = await summarizeEvalsForOverview(tenant.paths.base).catch(() => ({
      totalRuns: 0,
      suiteCount: 0,
      latestUploadedAt: null,
      latestBySuite: [],
    }));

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
      "evals",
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
        offlineClients: mergedFleet.offlineCount,
        totalClients: mergedFleet.totalCount,
        archivedClients: mergedFleet.archivedCount,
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
      evals: evalsSummary,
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
        ...(request.query.client ? { client: request.query.client } : {}),
        ...(request.query.outcome ? { outcome: request.query.outcome } : {}),
        ...(request.query.hasIssues !== undefined
          ? { hasIssues: request.query.hasIssues === "true" }
          : {}),
      });
    },
  );

  // Live running trajectories snapshot & detail (Phase 2).
  api.get(
    `${apiMount}/console/live-runs`,
    {
      schema: {
        hide: true,
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      return {
        ok: true,
        items: tenant.consoleEvents.listLiveRuns(),
      };
    },
  );

  api.get(
    `${apiMount}/console/live-runs/:runId`,
    {
      schema: {
        hide: true,
        params: z.object({
          runId: z.string().trim().min(1).max(200),
        }),
      },
    },
    async (request) => {
      const tenant = context.getTenant(request);
      const run = tenant.consoleEvents.getLiveRun(request.params.runId);
      if (!run) {
        throw new AppError(404, "LIVE_RUN_NOT_FOUND", "指定的运行中轨迹不存在或已结束");
      }
      return {
        ok: true,
        run,
      };
    },
  );
}
