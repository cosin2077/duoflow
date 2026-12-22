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
      const tasks = await context.getTenant(request).remote.list({
        limit: request.query.limit,
        status: request.query.status,
        clientId: request.query.clientId,
      });
      return RemoteTaskListResponseSchema.parse({
        ok: true,
        total: tasks.length,
        tasks,
      });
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
      const created = await context
        .getTenant(request)
        .remote.create(request.body, "remote", request.body.notBefore);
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
    const { limit, beforeIndex, includeToolCalls } = request.query as {
      limit?: string;
      beforeIndex?: string;
      includeToolCalls?: string;
    };
    const parsedLimit = limit ? Math.min(500, Math.max(1, Number(limit) || 100)) : undefined;
    const parsedBeforeIndex =
      beforeIndex !== undefined && beforeIndex !== "" && Number.isFinite(Number(beforeIndex))
        ? Math.max(0, Math.floor(Number(beforeIndex)))
        : undefined;
    const parsedIncludeToolCalls =
      includeToolCalls === undefined
        ? undefined
        : !["false", "0", "no"].includes(includeToolCalls.toLowerCase());
    const data = await context.callRemoteClientRpc(request, clientId, "conversations.get", {
      convId,
      ...(parsedLimit === undefined ? {} : { limit: parsedLimit }),
      ...(parsedBeforeIndex === undefined ? {} : { beforeIndex: parsedBeforeIndex }),
      ...(parsedIncludeToolCalls === undefined ? {} : { includeToolCalls: parsedIncludeToolCalls }),
    });
    return { ...data, ok: true };
  });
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
  const FastPathNavigateBodySchema = z.object({ url: z.string().max(8192).optional() }).strict();
  const FastPathScreenshotBodySchema = z
    .object({
      format: z.enum(["jpeg", "png"]).optional(),
      quality: z.number().min(1).max(100).optional(),
    })
    .strict()
    .optional();
  const FastPathContentBodySchema = z
    .object({
      selector: z.string().max(1000).optional(),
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

  // Fast Path atomic tab RPCs (bypass extension LLM for sub-second read/screenshot/lifecycle ops)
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
      const data = await context.callRemoteClientRpc(request, clientId, "tabs.navigate", {
        tabId,
        url: body.url ?? "",
      });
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
        ...(body.selector ? { selector: body.selector } : {}),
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
