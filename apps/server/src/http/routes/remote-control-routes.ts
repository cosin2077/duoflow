import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import {
  ErrorResponseSchema,
  RemoteAcceptBodySchema,
  RemoteAcceptResponseSchema,
  RemoteClientsResponseSchema,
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
  RemoteTaskResponseSchema,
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
    `${apiMount}/remote-control/tasks`,
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        body: RemoteTaskCreateBodySchema,
        response: { 200: RemoteTaskResponseSchema, 201: RemoteTaskResponseSchema },
      },
    },
    async (request, reply) => {
      const created = await context.getTenant(request).remote.create(request.body);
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
          ...(await context
            .getTenant(request)
            .remote.claim(
              request.body.endpoint,
              request.body.waitMs ?? 0,
              controller.signal,
              request.body.registerOnly,
            )),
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
