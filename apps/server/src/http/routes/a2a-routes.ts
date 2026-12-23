import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  asTask,
  awaitInterruption,
  listSchema,
  listTasks,
  sendSchema,
} from "../../remote-control/a2a.js";
import { AppError } from "../../shared/errors.js";
import { SERVER_VERSION } from "../../version.js";
import type { RouteContext } from "../route-context.js";

const media = "application/a2a+json";
function problem(reply: FastifyReply, reason: string, message: string, code = 400) {
  return reply
    .code(code)
    .type(media)
    .send({
      error: {
        code,
        message,
        status:
          code === 404
            ? "NOT_FOUND"
            : code === 409
              ? "ALREADY_EXISTS"
              : code === 504
                ? "DEADLINE_EXCEEDED"
                : "INVALID_ARGUMENT",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason,
            domain: "a2a-protocol.org",
          },
        ],
      },
    });
}

export function registerA2ARoutes(app: FastifyInstance, context: RouteContext, origin: string) {
  app.addContentTypeParser(media, { parseAs: "string" }, (request, body, done) => {
    if (!body && request.url.split("?")[0]?.endsWith(":cancel")) {
      done(null, {});
      return;
    }
    app.getDefaultJsonParser("error", "error")(request, String(body), done);
  });
  const base = `${context.apiMount}/a2a`;
  app.get("/.well-known/agent-card.json", async () => ({
    name: "DuoFlow",
    description: "Run a browser task in a new background tab on a named DuoFlow client.",
    version: SERVER_VERSION,
    supportedInterfaces: [
      { url: origin + base, protocolBinding: "HTTP+JSON", protocolVersion: "1.0" },
    ],
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: "Bearer" } } },
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: [
      {
        id: "background-tab",
        name: "Background browser task",
        tags: ["browser", "background"],
        description:
          "Send a text instruction with metadata.duoflow.clientId and metadata.duoflow.url. Use configuration.returnImmediately for polling. Review interruptions in the assigned browser.",
      },
    ],
  }));
  const options = {
    bodyLimit: 128 * 1024,
    preHandler: async (request: FastifyRequest, reply: FastifyReply) => {
      if (!/^Bearer\s+/i.test(request.headers.authorization ?? ""))
        return problem(reply, "UNAUTHENTICATED", "Bearer authentication required", 401);
      const query = request.query as Record<string, unknown>;
      if ((request.headers["a2a-version"] ?? query["A2A-Version"]) !== "1.0")
        return problem(reply, "VERSION_NOT_SUPPORTED", "Use A2A-Version 1.0");
      reply.type(media);
    },
  };
  app.get(`${base}/duoflow/nodes`, options, async (request) => {
    const store = context.getTenant(request).remote;
    const controller = request.headers["duoflow-controller"];
    const hosted =
      typeof controller === "string" && controller.length <= 200
        ? await store.listHosted(controller)
        : [];
    const tasks = hosted.map(({ task, notBefore }) => ({
      id: task.taskId,
      clientId: task.target.clientId,
      createdAt: task.createdAt,
      host: new URL(task.input.url).host,
      state: asTask(task, false).status.state.slice("TASK_STATE_".length),
      ...(notBefore ? { notBefore } : {}),
    }));
    return {
      tasks,
      nodes: (await store.clients())
        .filter((node) => node.a2aVersion === "1.0")
        .map(({ clientId, clientName }) => ({ clientId, clientName })),
    };
  });
  app.post(`${base}/message::send`, options, async (request, reply) => {
    const parsed = sendSchema.safeParse(request.body);
    if (!parsed.success)
      return problem(
        reply,
        "INVALID_ARGUMENT",
        "Expected ROLE_USER text parts, messageId and metadata.duoflow with clientId and HTTP(S) url",
      );
    const {
      message,
      configuration,
      metadata: { duoflow },
    } = parsed.data;
    if (message.taskId !== undefined || message.contextId !== undefined)
      return problem(
        reply,
        "UNSUPPORTED_OPERATION",
        "Only new tasks are supported. Resolve interruptions in DuoFlow.",
      );
    if (configuration?.taskPushNotificationConfig !== undefined)
      return problem(reply, "PUSH_NOTIFICATION_NOT_SUPPORTED", "Use GetTask");
    if (
      configuration?.acceptedOutputModes?.length &&
      !configuration.acceptedOutputModes.includes("text/plain")
    )
      return problem(reply, "CONTENT_TYPE_NOT_SUPPORTED", "Only text/plain is available");
    const text = message.parts
      .map((part) => part.text)
      .join("\n")
      .trim();
    if (!text || text.length > 32000)
      return problem(reply, "INVALID_ARGUMENT", "Expected 1 to 32000 characters");
    const store = context.getTenant(request).remote;
    try {
      const { task } = await store.create(
        {
          idempotencyKey: message.messageId,
          action: "tab.open_run",
          target: { clientId: duoflow.clientId, conversation: { mode: "new" } },
          input: { url: duoflow.url, text },
        },
        "a2a",
        duoflow.notBefore,
        duoflow.controllerId,
        duoflow.parentTaskId,
      );
      if (configuration?.returnImmediately) return { task: asTask(task) };
      const controller = new AbortController();
      const close = () => controller.abort();
      reply.raw.once("close", close);
      const timeout = setTimeout(close, 120_000);
      try {
        if (reply.raw.destroyed) close();
        return { task: asTask(await awaitInterruption(store, task, controller.signal)) };
      } catch (error) {
        if (!controller.signal.aborted) throw error;
        return problem(
          reply,
          "DEADLINE_EXCEEDED",
          "Task retained. Retry with the same messageId and returnImmediately.",
          504,
        );
      } finally {
        clearTimeout(timeout);
        reply.raw.off("close", close);
      }
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 403)
        return problem(reply, "PERMISSION_DENIED", "Dispatch disabled by tenant policy", 403);
      if (error instanceof AppError && error.statusCode === 409)
        return problem(reply, "ALREADY_EXISTS", "messageId reused with different input", 409);
      throw error;
    }
  });
  app.get(`${base}/tasks`, options, async (request, reply) => {
    const parsed = listSchema.safeParse(request.query);
    if (!parsed.success)
      return problem(reply, "INVALID_ARGUMENT", "Invalid task filters or cursor");
    return listTasks(await context.getTenant(request).remote.listA2A(), parsed.data);
  });
  const taskOperation = async (request: FastifyRequest, reply: FastifyReply) => {
    const { id } = request.params as { id: string };
    const cancel = request.method === "POST";
    const taskId = cancel && id.endsWith(":cancel") ? id.slice(0, -7) : cancel ? "" : id;
    const store = context.getTenant(request).remote;
    const task = taskId.startsWith("a2a_") ? await store.get(taskId) : null;
    if (!task) return problem(reply, "TASK_NOT_FOUND", "Task unavailable", 404);
    if (!cancel) return asTask(task);
    if (task.finishedAt !== null)
      return problem(reply, "TASK_NOT_CANCELABLE", "Task already finished");
    const next = await store.cancel(taskId);
    if (next.finishedAt !== null && next.status !== "cancelled")
      return problem(reply, "TASK_NOT_CANCELABLE", "Task already finished");
    return asTask(next);
  };
  app.get(`${base}/tasks/:id`, options, taskOperation);
  app.post(`${base}/tasks/:id`, options, taskOperation);
}
