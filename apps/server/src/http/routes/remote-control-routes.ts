import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  ErrorResponseSchema,
  RemoteAcceptBodySchema,
  RemoteAcceptResponseSchema,
  RemoteClientsResponseSchema,
  RemoteConversationCreateBodySchema,
  RemoteConversationRenameBodySchema,
  RemoteConversationSelectBodySchema,
  RemoteDisconnectBodySchema,
  RemoteDisconnectResponseSchema,
  RemoteEndpointSchema,
  RemoteEventBodySchema,
  RemoteEventResponseSchema,
  RemoteHandoffResponseSchema,
  RemoteNavigateBodySchema,
  RemoteOpenBodySchema,
  RemotePullBodySchema,
  RemotePullResponseSchema,
  RemoteResumeBodySchema,
  RemoteTaskCreateBodySchema,
  RemoteTaskListQuerySchema,
  RemoteTaskListResponseSchema,
  RemoteTaskResponseSchema,
  RemoteWsTicketResponseSchema,
  TaskParamsSchema,
} from "../contracts.js";
import type { RouteContext } from "../route-context.js";

const BODY_LIMIT = 128 * 1024;

export async function registerRemoteControlRoutes(
  app: FastifyInstance,
  context: RouteContext,
): Promise<void> {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { apiMount } = context;
  api.post(
    `${apiMount}/remote-control/ws-ticket`,
    {
      schema: {
        response: { 200: RemoteWsTicketResponseSchema },
      },
    },
    async (request) =>
      RemoteWsTicketResponseSchema.parse({
        ok: true,
        ...context.issueRemoteWsTicket(request),
      }),
  );
  api.get(
    `${apiMount}/remote-control/tasks/:taskId/stream`,
    {
      schema: {
        params: TaskParamsSchema,
      },
    },
    async (request, reply) => {
      const store = context.getTenant(request).remote;
      const initial = await store.get(request.params.taskId);
      if (!initial) {
        return reply.code(404).send(
          ErrorResponseSchema.parse({
            ok: false,
            code: "REMOTE_TASK_NOT_FOUND",
            error: "Remote Control 任务不存在",
          }),
        );
      }
      reply.hijack();
      const baseHeaders: Record<string, string | number | readonly string[]> = {};
      for (const [key, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) baseHeaders[key] = value;
      }
      reply.raw.writeHead(200, {
        ...baseHeaders,
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      const writeEvent = (eventName: string, data: unknown) => {
        if (reply.raw.destroyed || reply.raw.writableEnded) return;
        reply.raw.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      const isTerminal = (task: { status: string; finishedAt?: number | null }) =>
        task.finishedAt !== null ||
        task.status === "completed" ||
        task.status === "failed" ||
        task.status === "cancelled";

      writeEvent("task", initial);
      if (isTerminal(initial) || reply.raw.destroyed || reply.raw.writableEnded) {
        if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end();
        return;
      }

      await new Promise<void>((resolve) => {
        let closed = false;
        const finish = () => {
          if (closed) return;
          closed = true;
          clearInterval(keepAlive);
          unsubscribe();
          reply.raw.removeListener("close", finish);
          if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end();
          resolve();
        };
        const unsubscribe = store.subscribe((event) => {
          if (event.type === "clients.changed") return;
          if (event.task.taskId !== request.params.taskId) return;
          if (event.type === "task.delta") {
            writeEvent("delta", { taskId: event.task.taskId, ...event.delta });
            return;
          }
          writeEvent("task", event.task);
          if (isTerminal(event.task)) finish();
        });
        const keepAlive = setInterval(() => {
          if (reply.raw.destroyed || reply.raw.writableEnded) {
            finish();
            return;
          }
          reply.raw.write(": keepalive\n\n");
        }, 20_000);
        keepAlive.unref();
        reply.raw.once("close", finish);
        if (reply.raw.destroyed || reply.raw.writableEnded) finish();
      });
      return;
    },
  );
  api.get(
    `${apiMount}/remote-control/tasks`,
    {
      schema: {
        querystring: RemoteTaskListQuerySchema,
        response: { 200: RemoteTaskListResponseSchema },
      },
    },
    async (request) => {
      const page = await context.getTenant(request).remote.page(request.query);
      return RemoteTaskListResponseSchema.parse({ ok: true, ...page });
    },
  );
  api.post(
    `${apiMount}/remote-control/tasks`,
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        body: RemoteTaskCreateBodySchema,
        response: { 200: RemoteTaskResponseSchema, 201: RemoteTaskResponseSchema },
      },
    },
    async (request, reply) => {
      const headerSession = request.headers["x-duoflow-session"];
      const sessionKeyFromHeader =
        typeof headerSession === "string"
          ? headerSession.trim()
          : Array.isArray(headerSession) && typeof headerSession[0] === "string"
            ? headerSession[0].trim()
            : "";
      const hasBodySession = Boolean(
        request.body.sessionKey?.trim() || request.body.target?.conversation?.sessionKey?.trim(),
      );
      const taskInput =
        sessionKeyFromHeader && !hasBodySession
          ? { ...request.body, sessionKey: sessionKeyFromHeader }
          : request.body;
      const created = await context
        .getTenant(request)
        .remote.create(
          taskInput,
          "remote",
          request.body.notBefore,
          undefined,
          request.body.parentTaskId,
        );
      return reply
        .code(created.created ? 201 : 200)
        .send(RemoteTaskResponseSchema.parse({ ok: true, task: created.task }));
    },
  );
  api.get(
    `${apiMount}/remote-control/clients`,
    { schema: { response: { 200: RemoteClientsResponseSchema } } },
    async (request) =>
      RemoteClientsResponseSchema.parse({
        ok: true,
        clients: await context.getTenant(request).remote.clients(),
      }),
  );
  api.get(`${apiMount}/remote-control/clients/:clientId/conversations`, async (request) => {
    const { clientId } = request.params as { clientId: string };
    const { limit } = request.query as { limit?: string };
    const parsedLimit = limit ? Math.min(200, Math.max(1, Number(limit) || 50)) : 50;
    const data = await context.callRemoteClientRpc(request, clientId, "conversations.list", {
      limit: parsedLimit,
    });
    return { ...data, ok: true };
  });
  api.get(`${apiMount}/remote-control/clients/:clientId/conversations/:convId`, async (request) => {
    const { clientId, convId } = request.params as { clientId: string; convId: string };
    const { limit, beforeIndex, afterIndex, aroundIndex, includeToolCalls, mode, filter, fresh } =
      request.query as {
        limit?: string;
        beforeIndex?: string;
        afterIndex?: string;
        aroundIndex?: string;
        includeToolCalls?: string;
        mode?: string;
        filter?: string;
        fresh?: string;
      };
    const parsedLimit = limit ? Math.min(500, Math.max(1, Number(limit) || 100)) : undefined;
    const parseNonNegInt = (val: string | undefined): number | undefined =>
      val !== undefined && val !== "" && Number.isFinite(Number(val))
        ? Math.max(0, Math.floor(Number(val)))
        : undefined;
    const parsedBeforeIndex = parseNonNegInt(beforeIndex);
    const parsedAfterIndex = parseNonNegInt(afterIndex);
    const parsedAroundIndex = parseNonNegInt(aroundIndex);
    const parsedIncludeToolCalls =
      includeToolCalls === undefined
        ? undefined
        : !["false", "0", "no"].includes(includeToolCalls.toLowerCase());
    const parsedMode = mode === "summary" ? "summary" : mode === "full" ? "full" : undefined;
    const parsedFilter =
      filter === "errors" || filter === "compactions" || filter === "all" ? filter : undefined;
    const bypassCache = fresh === "1" || fresh === "true";

    const username = context.getTenant(request).user.username;
    const queryKey = JSON.stringify([
      parsedLimit ?? null,
      parsedBeforeIndex ?? null,
      parsedAfterIndex ?? null,
      parsedAroundIndex ?? null,
      parsedIncludeToolCalls ?? null,
      parsedMode ?? null,
      parsedFilter ?? null,
    ]);
    const immutable =
      (parsedBeforeIndex !== undefined || parsedAroundIndex !== undefined) &&
      parsedAfterIndex === undefined;

    const data = await context.conversationReadCache.getOrLoad(
      {
        username,
        clientId,
        convId,
        queryKey,
        immutable,
        bypassCache,
      },
      () =>
        context.callRemoteClientRpc(request, clientId, "conversations.get", {
          convId,
          ...(parsedLimit === undefined ? {} : { limit: parsedLimit }),
          ...(parsedBeforeIndex === undefined ? {} : { beforeIndex: parsedBeforeIndex }),
          ...(parsedAfterIndex === undefined ? {} : { afterIndex: parsedAfterIndex }),
          ...(parsedAroundIndex === undefined ? {} : { aroundIndex: parsedAroundIndex }),
          ...(parsedIncludeToolCalls === undefined
            ? {}
            : { includeToolCalls: parsedIncludeToolCalls }),
          ...(parsedMode === undefined ? {} : { mode: parsedMode }),
          ...(parsedFilter === undefined ? {} : { filter: parsedFilter }),
        }),
    );
    return { ...data, ok: true };
  });
  api.get(
    `${apiMount}/remote-control/clients/:clientId/conversations/:convId/messages/:messageId`,
    async (request) => {
      const { clientId, convId, messageId } = request.params as {
        clientId: string;
        convId: string;
        messageId: string;
      };
      const { fresh } = request.query as { fresh?: string };
      const bypassCache = fresh === "1" || fresh === "true";
      const username = context.getTenant(request).user.username;
      const data = await context.conversationReadCache.getOrLoad(
        {
          username,
          clientId,
          convId,
          queryKey: `msg:${messageId}`,
          immutable: true,
          bypassCache,
        },
        () =>
          context.callRemoteClientRpc(request, clientId, "conversations.message.get", {
            convId,
            messageId,
          }),
      );
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/conversations`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { body: RemoteConversationCreateBodySchema },
    },
    async (request, reply) => {
      const { clientId } = request.params as { clientId: string };
      const body = request.body ?? {};
      const data = await context.callRemoteClientRpc(request, clientId, "conversations.create", {
        ...(body.tabId === undefined ? {} : { tabId: body.tabId }),
        ...(body.title === undefined ? {} : { title: body.title }),
      });
      context.conversationReadCache.invalidateClient(
        context.getTenant(request).user.username,
        clientId,
      );
      return reply.code(201).send({ ...data, ok: true });
    },
  );
  api.patch(
    `${apiMount}/remote-control/clients/:clientId/conversations/:convId`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { body: RemoteConversationRenameBodySchema },
    },
    async (request) => {
      const { clientId, convId } = request.params as { clientId: string; convId: string };
      const data = await context.callRemoteClientRpc(request, clientId, "conversations.rename", {
        convId,
        title: request.body.title,
      });
      context.conversationReadCache.invalidateConversation(
        context.getTenant(request).user.username,
        clientId,
        convId,
      );
      return { ...data, ok: true };
    },
  );
  api.delete(
    `${apiMount}/remote-control/clients/:clientId/conversations/:convId`,
    async (request) => {
      const { clientId, convId } = request.params as { clientId: string; convId: string };
      const data = await context.callRemoteClientRpc(request, clientId, "conversations.delete", {
        convId,
      });
      context.conversationReadCache.invalidateConversation(
        context.getTenant(request).user.username,
        clientId,
        convId,
      );
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/conversations/:convId/select`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { body: RemoteConversationSelectBodySchema },
    },
    async (request) => {
      const { clientId, convId } = request.params as { clientId: string; convId: string };
      const body = request.body ?? {};
      const data = await context.callRemoteClientRpc(request, clientId, "conversations.select", {
        convId,
        ...(body.tabId === undefined ? {} : { tabId: body.tabId }),
      });
      return { ...data, ok: true };
    },
  );
  const FastPathClientParamsSchema = z.object({ clientId: z.string().min(1).max(200) }).strict();
  const FastPathTabParamsSchema = z
    .object({ clientId: z.string().min(1).max(200), tabId: z.string().min(1).max(64) })
    .strict();
  const FastPathOpenTabBodySchema = z
    .object({ url: z.string().max(8192).optional(), active: z.boolean().optional() })
    .strict()
    .optional();
  const FastPathNavigateBodySchema = z
    .object({
      url: z.string().max(8192).optional(),
      waitUntil: z.enum(["none", "domcontentloaded", "load"]).optional(),
      timeoutMs: z.number().int().min(500).max(30_000).optional(),
    })
    .strict();
  const FastPathScreenshotBodySchema = z
    .object({
      format: z.enum(["jpeg", "png"]).optional(),
      quality: z.number().min(1).max(100).optional(),
    })
    .strict()
    .optional();
  const FastPathContentBodySchema = z
    .object({
      mode: z.enum(["text", "readable"]).optional(),
      scope: z.enum(["article", "page", "selection", "selector", "element"]).optional(),
      selector: z.string().max(1000).optional(),
      index: z.number().int().positive().optional(),
      revision: z.number().int().positive().optional(),
      maxItems: z.number().int().min(1).max(2000).optional(),
      maxChars: z.number().int().min(100).max(500_000).optional(),
      includeLinks: z.boolean().optional(),
      includeAria: z.boolean().optional(),
      scrollBy: z.number().min(-100_000).max(100_000).optional(),
    })
    .strict()
    .optional();
  const FastPathEvalBodySchema = z
    .object({ expression: z.string().max(64_000).optional() })
    .strict();
  const FastPathModifierSchema = z.enum(["shift", "ctrl", "alt", "meta"]);
  const FastPathSnapshotBodySchema = z
    .object({
      viewportOnly: z.boolean().optional(),
      selector: z.string().trim().min(1).max(4_000).optional(),
      maxNodes: z.number().int().min(1).max(250).optional(),
      includeOutline: z.boolean().optional(),
    })
    .strict()
    .optional();
  const FastPathActBodySchema = z.discriminatedUnion("action", [
    z
      .object({
        action: z.literal("click"),
        index: z.number().int().positive(),
        revision: z.number().int().positive().optional(),
        button: z.enum(["left", "right", "middle"]).optional(),
        clickCount: z.number().int().min(1).max(3).optional(),
        modifiers: z.array(FastPathModifierSchema).max(4).optional(),
        allowCommit: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("clickAt"),
        x: z.number().finite(),
        y: z.number().finite(),
        space: z.enum(["viewport", "document", "element", "normalized"]).optional(),
        originX: z.number().finite().optional(),
        originY: z.number().finite().optional(),
        button: z.enum(["left", "right", "middle"]).optional(),
        clickCount: z.number().int().min(1).max(3).optional(),
        modifiers: z.array(FastPathModifierSchema).max(4).optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("input"),
        index: z.number().int().positive().optional(),
        revision: z.number().int().positive().optional(),
        value: z.string().max(200_000),
        mode: z.enum(["replace", "append"]).optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("pressKey"),
        index: z.number().int().positive().optional(),
        revision: z.number().int().positive().optional(),
        key: z.string().min(1).max(64),
        modifiers: z.array(FastPathModifierSchema).max(4).optional(),
        allowCommit: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("selectOption"),
        index: z.number().int().positive(),
        revision: z.number().int().positive().optional(),
        values: z.array(z.string()).min(1).max(100),
      })
      .strict(),
    z
      .object({
        action: z.literal("check"),
        index: z.number().int().positive(),
        revision: z.number().int().positive().optional(),
        checked: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("hover"),
        index: z.number().int().positive(),
        revision: z.number().int().positive().optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("hoverAt"),
        x: z.number().finite(),
        y: z.number().finite(),
        space: z.enum(["viewport", "document", "element", "normalized"]).optional(),
        originX: z.number().finite().optional(),
        originY: z.number().finite().optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("scroll"),
        index: z.number().int().positive().optional(),
        revision: z.number().int().positive().optional(),
        direction: z.enum(["up", "down", "left", "right", "top", "bottom"]).optional(),
        x: z.number().finite().optional(),
        y: z.number().finite().optional(),
      })
      .strict(),
  ]);
  const FastPathWaitBodySchema = z
    .object({
      selector: z.string().trim().min(1).max(4_000).optional(),
      state: z.enum(["present", "visible", "hidden", "gone", "clickable"]).optional(),
      text: z.string().trim().min(1).max(1_000).optional(),
      textGone: z.string().trim().min(1).max(1_000).optional(),
      urlIncludes: z.string().trim().min(1).max(1_000).optional(),
      load: z.enum(["domcontentloaded", "load"]).optional(),
      ms: z.number().int().min(0).max(30_000).optional(),
      timeoutMs: z.number().int().min(0).max(30_000).optional(),
      pollMs: z.number().int().min(50).max(2_000).optional(),
    })
    .strict()
    .refine(
      (body) =>
        body.selector !== undefined ||
        body.text !== undefined ||
        body.textGone !== undefined ||
        body.urlIncludes !== undefined ||
        body.load !== undefined ||
        body.ms !== undefined,
      "At least one wait condition (selector, text, textGone, urlIncludes, load, or ms) is required",
    );
  const FastPathBatchStepSchema = z.discriminatedUnion("action", [
    z
      .object({
        action: z.literal("input"),
        idx: z.number().int().positive().optional(),
        revision: z.number().int().positive().optional(),
        text: z.string().max(200_000),
        mode: z.enum(["replace", "append"]).optional(),
        expectValue: z.string().max(500).optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("select"),
        idx: z.number().int().positive(),
        revision: z.number().int().positive().optional(),
        values: z.array(z.string()).min(1).max(100),
      })
      .strict(),
    z
      .object({
        action: z.literal("check"),
        idx: z.number().int().positive(),
        revision: z.number().int().positive().optional(),
        checked: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("click"),
        idx: z.number().int().positive(),
        revision: z.number().int().positive().optional(),
        button: z.enum(["left", "right", "middle"]).optional(),
        clickCount: z.number().int().min(1).max(3).optional(),
        modifiers: z.array(FastPathModifierSchema).max(4).optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("pressKey"),
        idx: z.number().int().positive().optional(),
        revision: z.number().int().positive().optional(),
        key: z.string().min(1).max(64),
        modifiers: z.array(FastPathModifierSchema).max(4).optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("hover"),
        idx: z.number().int().positive(),
        revision: z.number().int().positive().optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("scroll"),
        idx: z.number().int().positive().optional(),
        revision: z.number().int().positive().optional(),
        direction: z.enum(["up", "down", "top", "bottom"]).optional(),
        x: z.number().finite().optional(),
        y: z.number().finite().optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("wait"),
        ms: z.number().int().min(0).max(5_000).optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("waitFor"),
        selector: z.string().min(1).max(4_000),
        state: z.enum(["present", "visible", "hidden", "gone", "clickable"]).optional(),
        timeoutMs: z.number().int().min(0).max(15_000).optional(),
      })
      .strict(),
    z
      .object({
        action: z.literal("waitNetwork"),
        urlIncludes: z.string().min(1).max(500).optional(),
        method: z.string().min(1).max(20).optional(),
        statusMin: z.number().int().min(100).max(599).optional(),
        statusMax: z.number().int().min(100).max(599).optional(),
        timeoutMs: z.number().int().min(0).max(15_000).optional(),
      })
      .strict(),
  ]);
  const FastPathBatchBodySchema = z
    .object({
      revision: z.number().int().positive().optional(),
      steps: z.array(FastPathBatchStepSchema).min(1).max(16),
      onError: z.enum(["abort", "skip"]).optional(),
      stopOnUrlChange: z.boolean().optional(),
      settleMs: z.number().int().min(0).max(2_000).optional(),
      allowCommit: z.boolean().optional(),
    })
    .strict();
  const FastPathHistoryBodySchema = z
    .object({
      action: z.enum(["back", "forward", "reload", "activate"]),
      bypassCache: z.boolean().optional(),
      waitUntil: z.enum(["none", "domcontentloaded", "load"]).optional(),
      timeoutMs: z.number().int().min(500).max(30_000).optional(),
    })
    .strict();
  const FastPathNetworkBodySchema = z
    .object({
      action: z.enum(["snapshot", "inspect", "clear"]).optional(),
      entryType: z.enum(["resource", "fetch", "xhr", "ws", "sse", "click", "dom"]).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      urlIncludes: z.string().min(1).max(500).optional(),
      method: z.string().min(1).max(20).optional(),
      statusRange: z.enum(["2xx", "3xx", "4xx", "5xx", "4xx-5xx"]).optional(),
      sinceMs: z.number().int().min(1).max(86_400_000).optional(),
      hasJsonBody: z.boolean().optional(),
      networkId: z.string().min(1).max(160).optional(),
      jsonPath: z.string().min(1).max(200).optional(),
      fields: z.array(z.string().min(1).max(100)).max(24).optional(),
      sampleLimit: z.number().int().min(1).max(20).optional(),
      includeFullProjected: z.boolean().optional(),
    })
    .strict()
    .optional();
  const FastPathConsoleBodySchema = z
    .object({
      level: z.enum(["all", "error", "warn", "info", "log"]).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      clear: z.boolean().optional(),
    })
    .strict()
    .optional();

  // Fast Path atomic tab RPCs (bypass extension LLM for sub-second read/interact/inspect/lifecycle ops)
  api.post(
    `${apiMount}/remote-control/clients/:clientId/tabs`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: FastPathClientParamsSchema, body: FastPathOpenTabBodySchema },
    },
    async (request, reply) => {
      const { clientId } = request.params;
      const body = request.body ?? {};
      const data = await context.callRemoteClientRpc(request, clientId, "tabs.open", {
        url: body.url ?? "",
        ...(body.active === undefined ? {} : { active: body.active }),
      });
      return reply.code(201).send({ ...data, ok: true });
    },
  );
  api.delete(
    `${apiMount}/remote-control/clients/:clientId/tabs/:tabId`,
    {
      schema: {
        params: FastPathTabParamsSchema,
        querystring: z.object({ force: z.enum(["true", "false", "1", "0"]).optional() }).strict(),
      },
    },
    async (request) => {
      const { clientId, tabId } = request.params;
      const query = request.query;
      const data = await context.callRemoteClientRpc(request, clientId, "tabs.close", {
        tabId,
        ...(query.force === "true" || query.force === "1" ? { force: true } : {}),
      });
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/tabs/:tabId/navigate`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: FastPathTabParamsSchema, body: FastPathNavigateBodySchema },
    },
    async (request) => {
      const { clientId, tabId } = request.params;
      const body = request.body;
      const rpcTimeoutMs =
        body.waitUntil && body.waitUntil !== "none"
          ? Math.min(40_000, (body.timeoutMs ?? 15_000) + 5_000)
          : undefined;
      const data = await context.callRemoteClientRpc(
        request,
        clientId,
        "tabs.navigate",
        {
          tabId,
          url: body.url ?? "",
          ...(body.waitUntil ? { waitUntil: body.waitUntil } : {}),
          ...(typeof body.timeoutMs === "number" ? { timeoutMs: body.timeoutMs } : {}),
        },
        rpcTimeoutMs,
      );
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/tabs/:tabId/screenshot`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: FastPathTabParamsSchema, body: FastPathScreenshotBodySchema },
    },
    async (request) => {
      const { clientId, tabId } = request.params;
      const body = request.body ?? {};
      const data = await context.callRemoteClientRpc(request, clientId, "tabs.screenshot", {
        tabId,
        ...(body.format ? { format: body.format } : {}),
        ...(typeof body.quality === "number" ? { quality: body.quality } : {}),
      });
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/tabs/:tabId/content`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: FastPathTabParamsSchema, body: FastPathContentBodySchema },
    },
    async (request) => {
      const { clientId, tabId } = request.params;
      const body = request.body ?? {};
      const data = await context.callRemoteClientRpc(request, clientId, "tabs.content", {
        tabId,
        ...(body.mode ? { mode: body.mode } : {}),
        ...(body.scope ? { scope: body.scope } : {}),
        ...(body.selector ? { selector: body.selector } : {}),
        ...(typeof body.index === "number" ? { index: body.index } : {}),
        ...(typeof body.revision === "number" ? { revision: body.revision } : {}),
        ...(typeof body.maxItems === "number" ? { maxItems: body.maxItems } : {}),
        ...(typeof body.maxChars === "number" ? { maxChars: body.maxChars } : {}),
        ...(typeof body.includeLinks === "boolean" ? { includeLinks: body.includeLinks } : {}),
        ...(typeof body.includeAria === "boolean" ? { includeAria: body.includeAria } : {}),
        ...(typeof body.scrollBy === "number" ? { scrollBy: body.scrollBy } : {}),
      });
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/tabs/:tabId/eval`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: FastPathTabParamsSchema, body: FastPathEvalBodySchema },
    },
    async (request) => {
      const { clientId, tabId } = request.params;
      const body = request.body;
      const data = await context.callRemoteClientRpc(request, clientId, "tabs.eval", {
        tabId,
        expression: body.expression ?? "",
      });
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/tabs/:tabId/snapshot`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: FastPathTabParamsSchema, body: FastPathSnapshotBodySchema },
    },
    async (request) => {
      const { clientId, tabId } = request.params;
      const body = request.body ?? {};
      const data = await context.callRemoteClientRpc(request, clientId, "tabs.snapshot", {
        tabId,
        ...(typeof body.viewportOnly === "boolean" ? { viewportOnly: body.viewportOnly } : {}),
        ...(body.selector ? { selector: body.selector } : {}),
        ...(typeof body.maxNodes === "number" ? { maxNodes: body.maxNodes } : {}),
        ...(typeof body.includeOutline === "boolean"
          ? { includeOutline: body.includeOutline }
          : {}),
      });
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/tabs/:tabId/act`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: FastPathTabParamsSchema, body: FastPathActBodySchema },
    },
    async (request) => {
      const { clientId, tabId } = request.params;
      const data = await context.callRemoteClientRpc(request, clientId, "tabs.act", {
        tabId,
        ...request.body,
      });
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/tabs/:tabId/wait`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: FastPathTabParamsSchema, body: FastPathWaitBodySchema },
    },
    async (request) => {
      const { clientId, tabId } = request.params;
      const body = request.body;
      const budgetMs = body.ms ?? body.timeoutMs ?? 10_000;
      const rpcTimeoutMs = Math.min(40_000, Math.max(10_000, budgetMs + 5_000));
      const data = await context.callRemoteClientRpc(
        request,
        clientId,
        "tabs.wait",
        { tabId, ...body },
        rpcTimeoutMs,
      );
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/tabs/:tabId/batch`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: FastPathTabParamsSchema, body: FastPathBatchBodySchema },
    },
    async (request) => {
      const { clientId, tabId } = request.params;
      const body = request.body;
      const data = await context.callRemoteClientRpc(
        request,
        clientId,
        "tabs.batch",
        { tabId, ...body },
        45_000,
      );
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/tabs/:tabId/history`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: FastPathTabParamsSchema, body: FastPathHistoryBodySchema },
    },
    async (request) => {
      const { clientId, tabId } = request.params;
      const body = request.body;
      const rpcTimeoutMs =
        body.waitUntil && body.waitUntil !== "none"
          ? Math.min(40_000, (body.timeoutMs ?? 15_000) + 5_000)
          : undefined;
      const data = await context.callRemoteClientRpc(
        request,
        clientId,
        "tabs.history",
        { tabId, ...body },
        rpcTimeoutMs,
      );
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/tabs/:tabId/network`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: FastPathTabParamsSchema, body: FastPathNetworkBodySchema },
    },
    async (request) => {
      const { clientId, tabId } = request.params;
      const body = request.body ?? {};
      const data = await context.callRemoteClientRpc(request, clientId, "tabs.network", {
        tabId,
        ...body,
      });
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/:clientId/tabs/:tabId/console`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: FastPathTabParamsSchema, body: FastPathConsoleBodySchema },
    },
    async (request) => {
      const { clientId, tabId } = request.params;
      const body = request.body ?? {};
      const data = await context.callRemoteClientRpc(request, clientId, "tabs.console", {
        tabId,
        ...body,
      });
      return { ...data, ok: true };
    },
  );
  api.post(
    `${apiMount}/remote-control/pull`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { body: RemotePullBodySchema, response: { 200: RemotePullResponseSchema } },
    },
    async (request, reply) => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      reply.raw.once("close", abort);
      if (reply.raw.destroyed) abort();
      try {
        return RemotePullResponseSchema.parse({
          ok: true,
          ...(await context.getTenant(request).remote.claim(request.body.endpoint, {
            signal: controller.signal,
            registerOnly: request.body.registerOnly === true,
          })),
        });
      } finally {
        reply.raw.removeListener("close", abort);
      }
    },
  );
  api.post(
    `${apiMount}/remote-control/clients/disconnect`,
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        body: RemoteDisconnectBodySchema,
        response: { 200: RemoteDisconnectResponseSchema },
      },
    },
    async (request) =>
      RemoteDisconnectResponseSchema.parse({
        ok: true,
        ...(await context
          .getTenant(request)
          .remote.disconnect(request.body.clientId, request.body.tabId, request.body.documentId)),
      }),
  );
  api.get(
    `${apiMount}/remote-control/tasks/:taskId`,
    {
      schema: {
        params: TaskParamsSchema,
        response: { 200: RemoteTaskResponseSchema, 404: ErrorResponseSchema },
      },
    },
    async (request, reply) => {
      const task = await context.getTenant(request).remote.get(request.params.taskId);
      return task
        ? RemoteTaskResponseSchema.parse({ ok: true, task })
        : reply.code(404).send(
            ErrorResponseSchema.parse({
              ok: false,
              code: "REMOTE_TASK_NOT_FOUND",
              error: "Remote Control 任务不存在",
            }),
          );
    },
  );
  api.post(
    `${apiMount}/remote-control/tasks/:taskId/cancel`,
    {
      bodyLimit: BODY_LIMIT,
      schema: { params: TaskParamsSchema, response: { 200: RemoteTaskResponseSchema } },
    },
    async (request) =>
      RemoteTaskResponseSchema.parse({
        ok: true,
        task: await context.getTenant(request).remote.cancel(request.params.taskId),
      }),
  );
  api.post(
    `${apiMount}/remote-control/tasks/:taskId/handoff`,
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: TaskParamsSchema,
        body: RemoteEndpointSchema,
        response: { 200: RemoteHandoffResponseSchema },
      },
    },
    async (request) =>
      RemoteHandoffResponseSchema.parse({
        ok: true,
        ...(await context.getTenant(request).remote.handoff(request.params.taskId, request.body)),
      }),
  );
  api.post(
    `${apiMount}/remote-control/tasks/:taskId/open`,
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: TaskParamsSchema,
        body: RemoteOpenBodySchema,
        response: { 200: RemoteEventResponseSchema },
      },
    },
    async (request) =>
      RemoteEventResponseSchema.parse({
        ok: true,
        ...(await context
          .getTenant(request)
          .remote.open(request.params.taskId, request.body.claimToken, request.body.endpoint)),
      }),
  );
  api.post(
    `${apiMount}/remote-control/tasks/:taskId/accept`,
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: TaskParamsSchema,
        body: RemoteAcceptBodySchema,
        response: { 200: RemoteAcceptResponseSchema },
      },
    },
    async (request) =>
      RemoteAcceptResponseSchema.parse({
        ok: true,
        ...(await context
          .getTenant(request)
          .remote.accept(request.params.taskId, request.body.claimToken, request.body)),
      }),
  );
  api.post(
    `${apiMount}/remote-control/tasks/:taskId/navigate`,
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: TaskParamsSchema,
        body: RemoteNavigateBodySchema,
        response: { 200: RemoteTaskResponseSchema },
      },
    },
    async (request) =>
      RemoteTaskResponseSchema.parse({
        ok: true,
        task: await context
          .getTenant(request)
          .remote.navigate(request.params.taskId, request.body.executionToken, request.body.url),
      }),
  );
  api.post(
    `${apiMount}/remote-control/tasks/:taskId/resume`,
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: TaskParamsSchema,
        body: RemoteResumeBodySchema,
        response: { 200: RemoteTaskResponseSchema },
      },
    },
    async (request) =>
      RemoteTaskResponseSchema.parse({
        ok: true,
        task: await context
          .getTenant(request)
          .remote.resume(
            request.params.taskId,
            request.body.executionToken,
            request.body.endpoint,
            request.body.convId,
          ),
      }),
  );
  api.post(
    `${apiMount}/remote-control/tasks/:taskId/event`,
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: TaskParamsSchema,
        body: RemoteEventBodySchema,
        response: { 200: RemoteEventResponseSchema },
      },
    },
    async (request) =>
      RemoteEventResponseSchema.parse({
        ok: true,
        ...(await context
          .getTenant(request)
          .remote.transition(request.params.taskId, request.body.executionToken, request.body)),
      }),
  );
}
