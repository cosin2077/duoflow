import type { IncomingMessage } from "node:http";

import {
  RemoteAcceptRequestSchema,
  RemoteDisconnectRequestSchema,
  RemoteEventRequestSchema,
  RemotePullRequestSchema,
  RemoteTaskCreateSchema,
} from "@web-assist/contracts";

import { ServerError } from "../errors";
import type { UserStoragePaths } from "../storage";
import { RemoteControlRepository } from "./repository";

export interface RemoteControlRouteRequest {
  method: string | undefined;
  route: string;
  request: IncomingMessage;
  body: unknown;
  paths: UserStoragePaths;
  signal?: AbortSignal;
}

export interface RemoteControlRouteResult {
  status: number;
  body: unknown;
  notify?: { taskId: string };
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ServerError(400, "请求对象格式无效");
  }
  return value as Record<string, unknown>;
}

export async function handleRemoteControlRoute(
  input: RemoteControlRouteRequest,
): Promise<RemoteControlRouteResult | undefined> {
  const repository = new RemoteControlRepository(`${input.paths.base}/remote-control`);
  const { method, route } = input;

  if (method === "POST" && route === "/remote-control/tasks") {
    const created = await repository.create(RemoteTaskCreateSchema.parse(object(input.body)));
    return {
      status: created.created ? 201 : 200,
      body: { ok: true, task: created.task },
      ...(created.created ? { notify: { taskId: created.task.taskId } } : {}),
    };
  }
  if (method === "GET" && route === "/remote-control/clients") {
    return { status: 200, body: { ok: true, clients: await repository.clients() } };
  }
  if (method === "POST" && route === "/remote-control/pull") {
    const body = RemotePullRequestSchema.parse(object(input.body));
    return {
      status: 200,
      body: { ok: true, ...(await repository.claim(body.client, body.waitMs, input.signal)) },
    };
  }
  if (method === "POST" && route === "/remote-control/clients/disconnect") {
    const body = RemoteDisconnectRequestSchema.parse(object(input.body));
    return { status: 200, body: { ok: true, ...(await repository.disconnect(body.clientId)) } };
  }

  const match = /^\/remote-control\/tasks\/([^/]+)(?:\/(accept|event|cancel))?$/u.exec(route);
  if (!match) return undefined;
  const taskId = decodeURIComponent(match[1] ?? "");
  const operation = match[2];

  if (method === "GET" && operation === undefined) {
    const task = await repository.get(taskId);
    return task
      ? { status: 200, body: { ok: true, task } }
      : { status: 404, body: { ok: false, error: "Remote Control 任务不存在" } };
  }
  if (method === "POST" && operation === "cancel") {
    return {
      status: 200,
      body: { ok: true, task: await repository.cancel(taskId) },
      notify: { taskId },
    };
  }
  if (method === "POST" && operation === "accept") {
    const body = RemoteAcceptRequestSchema.parse(object(input.body));
    return {
      status: 200,
      body: {
        ok: true,
        ...(await repository.accept(taskId, body.claimToken, {
          clientId: body.clientId,
          tabId: body.tabId,
          convId: body.convId,
        })),
      },
    };
  }
  if (method === "POST" && operation === "event") {
    const body = RemoteEventRequestSchema.parse(object(input.body));
    const { executionToken, ...event } = body;
    return {
      status: 200,
      body: { ok: true, ...(await repository.transition(taskId, executionToken, event)) },
    };
  }
  return undefined;
}
