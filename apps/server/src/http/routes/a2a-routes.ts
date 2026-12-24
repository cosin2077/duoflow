import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  asTask,
  awaitInterruption,
  listSchema,
  listTasks,
  sendSchema,
} from "../../remote-control/a2a.js";
import { REMOTE_AGENT_TAB_ID } from "../../remote-control/model.js";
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
    description:
      "Chat directly with a named DuoFlow browser agent (with multi-turn contextId) or run a browser task in a new background tab.",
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
        id: "direct-chat",
        name: "Direct agent chat",
        tags: ["agent", "chat", "multi-turn"],
        description:
          "Send a text message with metadata.duoflow.clientId (omit url) to chat directly with the DuoFlow agent. Reuse the returned task.contextId in message.contextId for multi-turn continuation.",
      },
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
    const tasks = hosted.map(({ task, notBefore }) => {
      let host = "";
      if (task.input.url) {
        try {
          host = new URL(task.input.url).host;
        } catch {
          host = "";
        }
      }
      const projected = asTask(task, false);
      return {
        id: task.taskId,
        contextId: projected.contextId,
        clientId: task.target.clientId,
        createdAt: task.createdAt,
        host,
        state: projected.status.state.slice("TASK_STATE_".length),
        ...(notBefore ? { notBefore } : {}),
      };
    });
    return {
      tasks,
      nodes: (await store.clients())
        .filter((node) => node.a2aVersion === "1.0")
        .map(({ clientId, clientName, capabilities }) => ({
          clientId,
          clientName,
          ...(capabilities?.length ? { capabilities } : {}),
        })),
    };
  });
  app.post(`${base}/message::send`, options, async (request, reply) => {
    const parsed = sendSchema.safeParse(request.body);
    if (!parsed.success)
      return problem(
        reply,
        "INVALID_ARGUMENT",
        "Expected ROLE_USER text parts, messageId and metadata.duoflow with clientId and optional HTTP(S) url",
      );
    const {
      message,
      configuration,
      metadata: { duoflow },
    } = parsed.data;
    if (message.taskId !== undefined)
      return problem(
        reply,
        "UNSUPPORTED_OPERATION",
        "Task-level replies are not supported. Use contextId for multi-turn chat or resolve interruptions in DuoFlow.",
      );
    const targetUrl = duoflow.url?.trim() ?? "";
    const contextId = message.contextId?.trim() ?? "";
    if (targetUrl && contextId)
      return problem(
        reply,
        "INVALID_ARGUMENT",
        "Cannot combine message.contextId continuation with metadata.duoflow.url.",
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
      const taskInput = targetUrl
        ? {
            idempotencyKey: message.messageId,
            action: "tab.open_run" as const,
            target: { clientId: duoflow.clientId, conversation: { mode: "new" as const } },
            input: { url: targetUrl, text },
          }
        : {
            idempotencyKey: message.messageId,
            action: "agent.run" as const,
            target: {
              clientId: duoflow.clientId,
              tabId: REMOTE_AGENT_TAB_ID,
              conversation: contextId
                ? { mode: "id" as const, id: contextId }
                : { mode: "new" as const },
            },
            input: { url: "", text },
          };
      const { task } = await store.create(
        taskInput,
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
