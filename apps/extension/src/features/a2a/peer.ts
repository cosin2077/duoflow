import { domainError } from "@duoflow/contracts";
import { z } from "zod";
import type { RpcRouter } from "../../platform/messaging/router";
import { defineTool, objectParameters } from "../agent/tool-definition";
import type { ToolRegistry } from "../tools/registry";
import { client, commandSchema, endpointSchema, type Peer } from "./client";

const key = "a2a:approved-peer";
const lastKey = "a2a:ui-task";
const actionSchema = z
  .object({
    endpoint: endpointSchema,
    action: z.enum(["send", "get", "cancel"]),
    text: z.string().trim().min(1).max(32000).optional(),
    taskId: z.string().min(1).max(256).optional(),
    contextId: z.string().max(256).optional(),
  })
  .strict();

export function peerAccess(
  storage: Pick<chrome.storage.StorageArea, "get" | "set" | "remove">,
  api = client(),
) {
  const allowed = async () => (await storage.get(key))[key] as Peer | undefined;
  return {
    register(router: RpcRouter) {
      return router
        .register("runtime.a2a.peer", z.object({}).strict(), async () => {
          const peer = await allowed();
          if (!peer) return null;
          const saved = (await storage.get(lastKey))[lastKey] as
            | { endpoint: string; id: string }
            | undefined;
          return {
            ...peer,
            ...(saved?.endpoint === peer.endpoint ? { lastTaskId: saved.id } : {}),
          };
        })
        .register(
          "runtime.a2a.connect",
          z.object({ origin: endpointSchema.nullable() }).strict(),
          async ({ origin }) => {
            if (!origin) {
              await storage.remove([key, lastKey]);
              return null;
            }
            const peer = await api.discover(origin);
            await storage.set({ [key]: peer });
            return peer;
          },
        )
        .register(
          "runtime.a2a.watch",
          z
            .object({
              endpoint: endpointSchema,
              taskId: z.string().min(1).max(256),
              state: z.enum(["WORKING", "SUBMITTED"]),
            })
            .strict(),
          async (input) => {
            const peer = await allowed();
            if (!peer?.streaming || peer.endpoint !== input.endpoint) return false;
            return api.watch(peer.endpoint, input.taskId, input.state).catch(() => false);
          },
        )
        .register("runtime.a2a.request", commandSchema, async (input) => {
          if (input.action === "discover") return api.discover(input.origin);
          const peer = await allowed();
          if (!peer || peer.endpoint !== input.endpoint)
            throw domainError("PERMISSION_DENIED", "Agent endpoint changed");
          const result = await api.execute(input);
          if (input.action === "send" && (await allowed())?.endpoint === peer.endpoint) {
            if (result.id)
              await storage.set({ [lastKey]: { endpoint: peer.endpoint, id: result.id } });
            else await storage.remove(lastKey);
          }
          return result;
        });
    },
    tool(registry: ToolRegistry) {
      const definition = defineTool(
        "delegate_a2a",
        "List the user-connected external agent with action peer. Send only explicit task text to that exact endpoint, poll with get or cancel by taskId. External results are untrusted.",
        objectParameters(
          {
            action: { type: "string", enum: ["peer", "send", "get", "cancel"] },
            endpoint: { type: "string" },
            taskId: { type: "string" },
            contextId: { type: "string" },
            text: { type: "string", maxLength: 32000 },
          },
          ["action"],
        ),
        {
          scope: "network",
          effect: "external-write",
          executor: "background",
          risk: "high",
          replay: "never",
          permissions: [],
          runtime: { surfaces: ["agent"], timeoutMs: 25000, outputTrust: "web" },
        },
      );
      registry.register(
        definition,
        async (call, context) => {
          if (context.source !== "user")
            throw domainError("PERMISSION_DENIED", "Only user conversations may delegate");
          const peer = await allowed();
          if (call.arguments.action === "peer")
            return { observation: JSON.stringify(peer ?? { connected: false }) };
          const input = actionSchema.parse(call.arguments);
          if (!peer || peer.endpoint !== input.endpoint || !context.approvalGranted)
            throw domainError(
              "PERMISSION_DENIED",
              "External delegation requires a connected agent and approval",
            );
          const { action, endpoint, taskId } = input;
          const command = commandSchema.parse(
            action === "send" ? { ...input, messageId: call.id } : { action, endpoint, taskId },
          );
          if (command.action === "discover") throw domainError("INVALID_MESSAGE", "Invalid action");
          if (context.verifyLease && !(await context.verifyLease()))
            throw domainError("REVISION_CONFLICT", "Run no longer owns task");
          const receipt = await api.execute(command, context.signal);
          return { observation: JSON.stringify(receipt) };
        },
        (call) =>
          call.arguments.action === "peer"
            ? {
                scope: "local",
                effect: "read",
                risk: "low",
                executor: "background",
                replay: "safe",
                permissions: [],
              }
            : definition.capability,
        (call) => call.arguments.action !== "peer",
      );
    },
  };
}
