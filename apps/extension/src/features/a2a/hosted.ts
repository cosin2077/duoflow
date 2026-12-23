import { domainError, type SettingsSnapshot } from "@duoflow/contracts";
import { z } from "zod";
import { remoteControlConnectionFingerprint } from "../../platform/storage/settings";
import { getOrCreateRemoteClientId } from "../remote-control/client";
import { serverApiUrl } from "../server/types";
import { client, endpointSchema, readJson } from "./client";

const node = z.object({ clientId: z.string().min(1).max(200), clientName: z.string().max(200) });
const summary = z.object({
  id: z.string(),
  state: z.string(),
  clientId: z.string(),
  host: z.string(),
  createdAt: z.number(),
  notBefore: z.number().optional(),
});
const index = z.object({ nodes: z.array(node), tasks: z.array(summary) });
export type Directory = z.infer<typeof index> & { connection: string };
const taskId = z.string().regex(/^a2a_[a-zA-Z0-9_-]+$/);
const binding = { connection: z.string().min(1) };
export const hostingSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z
    .object({
      ...binding,
      action: z.literal("send"),
      messageId: z.string().uuid(),
      text: z.string().trim().min(1).max(32000),
      clientId: node.shape.clientId,
      url: z
        .string()
        .max(4096)
        .refine((raw) => {
          if (!URL.canParse(raw)) return false;
          const url = new URL(raw);
          return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password;
        }),
      notBefore: z.number().int().positive().optional(),
    })
    .strict(),
  z.object({ ...binding, action: z.literal("get"), taskId }).strict(),
  z.object({ ...binding, action: z.literal("cancel"), taskId }).strict(),
]);
export function hostedTasks(
  load: () => Promise<SettingsSnapshot>,
  storage: chrome.storage.StorageArea,
  extensionId: string,
  fetcher: typeof fetch = fetch,
) {
  const api = client(fetcher);
  const identity = getOrCreateRemoteClientId.bind(null, storage, extensionId);
  return async (input: z.infer<typeof hostingSchema>) => {
    const snapshot = await load();
    const server = snapshot.services.server;
    const grant = snapshot.permissions.remoteControl;
    const fingerprint = await remoteControlConnectionFingerprint(server);
    if (
      !snapshot.agent.extensionEnabled ||
      !grant.enabled ||
      grant.connectionFingerprint !== fingerprint ||
      server.authMode !== "token" ||
      !server.token ||
      (input.action !== "list" && input.connection !== fingerprint)
    )
      throw domainError(
        "PERMISSION_DENIED",
        "Hosting requires a matching remote control connection",
      );
    const endpoint = endpointSchema.parse(serverApiUrl(server.url, "/a2a"));
    const authorization = `Bearer ${server.token}`;
    if (input.action === "get" || input.action === "cancel")
      return api.execute({ action: input.action, endpoint, taskId: input.taskId }, undefined, {
        authorization,
      });
    const localId = await identity();
    const directory = index.parse(
      await readJson(
        await fetcher(endpoint + "/duoflow/nodes", {
          headers: { authorization, "A2A-Version": "1.0", "DuoFlow-Controller": localId },
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(10000),
        }),
      ),
    );
    const nodes = directory.nodes.filter((item) => item.clientId !== localId);
    if (input.action === "list") return { ...directory, nodes, connection: fingerprint };
    if (!nodes.some((item) => item.clientId === input.clientId))
      throw domainError("NOT_FOUND", "Choose another online browser");
    const fresh = await load();
    if (
      !fresh.agent.extensionEnabled ||
      !fresh.permissions.remoteControl.enabled ||
      fresh.permissions.remoteControl.connectionFingerprint !== fingerprint ||
      (await remoteControlConnectionFingerprint(fresh.services.server)) !== fingerprint
    )
      throw domainError("PERMISSION_DENIED", "Connection changed");
    return api.execute(
      { action: "send", messageId: input.messageId, text: input.text, endpoint },
      undefined,
      {
        authorization,
        metadata: {
          duoflow: {
            url: input.url,
            clientId: input.clientId,
            controllerId: localId,
            ...(input.notBefore ? { notBefore: input.notBefore } : {}),
          },
        },
      },
    );
  };
}
