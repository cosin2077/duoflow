import { z } from "zod";

export const endpointSchema = z
  .string()
  .max(2048)
  .refine((raw) => {
    if (!URL.canParse(raw)) return false;
    const url = new URL(raw);
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    );
  });
const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value !== "." && value !== "..");
const parts = z.array(z.object({ text: z.string().optional() })).max(256);
const message = z.object({ parts, contextId: id.optional() });
const task = z.object({
  id,
  contextId: id.optional(),
  status: z.object({
    state: z.enum([
      "TASK_STATE_SUBMITTED",
      "TASK_STATE_WORKING",
      "TASK_STATE_COMPLETED",
      "TASK_STATE_FAILED",
      "TASK_STATE_CANCELED",
      "TASK_STATE_REJECTED",
      "TASK_STATE_INPUT_REQUIRED",
      "TASK_STATE_AUTH_REQUIRED",
    ]),
    message: message.optional(),
  }),
  artifacts: z.array(z.object({ parts })).max(128).optional(),
});
export const commandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("discover"), origin: endpointSchema }).strict(),
  z
    .object({
      action: z.literal("send"),
      endpoint: endpointSchema,
      messageId: id,
      text: z.string().trim().min(1).max(32000),
      taskId: id.optional(),
      contextId: id.optional(),
    })
    .strict(),
  z.object({ action: z.literal("get"), endpoint: endpointSchema, taskId: id }).strict(),
  z.object({ action: z.literal("cancel"), endpoint: endpointSchema, taskId: id }).strict(),
]);
export type Command = z.infer<typeof commandSchema>;
export type Peer = { streaming?: boolean; name: string; endpoint: string; skills: string[] };
export type Receipt = {
  id?: string | undefined;
  contextId?: string | undefined;
  state: string;
  text: string;
};
export const ended = (state: string) =>
  ["COMPLETED", "FAILED", "CANCELED", "REJECTED"].includes(state);
export const polling = (state: string) => state === "SUBMITTED" || state === "WORKING";

export async function readJson(response: Response) {
  if (!response.ok) throw new Error(`A2A HTTP ${response.status}`);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing response");
  const decoder = new TextDecoder();
  let text = "",
    bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 1024 * 1024) throw new Error("A2A response too large");
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function client(fetcher: typeof fetch = fetch) {
  async function request(
    url: string,
    body?: unknown,
    signal?: AbortSignal,
    authorization?: string,
  ) {
    const timeout = AbortSignal.timeout(20000);
    return readJson(
      await fetcher(url, {
        method: body === undefined ? "GET" : "POST",
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        headers: {
          "A2A-Version": "1.0",
          accept: "application/a2a+json, application/json",
          ...(authorization ? { authorization } : {}),
          ...(body === undefined ? {} : { "content-type": "application/a2a+json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  }
  async function discover(origin: string, signal?: AbortSignal): Promise<Peer> {
    const base = new URL(endpointSchema.parse(origin)).origin;
    const data = z
      .object({
        capabilities: z.object({ streaming: z.boolean().optional() }).optional(),
        name: z.string().trim().min(1).max(160),
        skills: z.array(z.object({ name: z.string().max(160) })).max(128),
        supportedInterfaces: z.array(
          z.object({
            url: z.string(),
            protocolBinding: z.string(),
            protocolVersion: z.string(),
            tenant: z.string().optional(),
          }),
        ),
      })
      .parse(await request(base + "/.well-known/agent-card.json", undefined, signal));
    const binding = data.supportedInterfaces.find(
      (item) =>
        item.protocolBinding === "HTTP+JSON" &&
        item.protocolVersion === "1.0" &&
        !item.tenant &&
        endpointSchema.safeParse(item.url).success &&
        new URL(item.url).origin === base,
    );
    if (!binding) throw new Error("No same-origin A2A HTTP+JSON 1.0 interface");
    return {
      endpoint: new URL(binding.url).href.replace(/\/+$/, ""),
      name: data.name,
      streaming: data.capabilities?.streaming === true,
      skills: data.skills.map((item) => item.name),
    };
  }
  async function execute(
    input: Exclude<Command, { action: "discover" }>,
    signal?: AbortSignal,
    hosted?: { authorization: string; metadata?: Record<string, unknown> },
  ): Promise<Receipt> {
    const command = commandSchema.parse(input);
    if (command.action === "discover") throw new Error("Invalid task operation");
    const base = command.endpoint.replace(/\/+$/, "");
    const send = command.action === "send";
    const path = send
      ? "/message:send"
      : `/tasks/${encodeURIComponent(command.taskId)}${command.action === "cancel" ? ":cancel" : ""}`;
    const body = send
      ? {
          message: {
            messageId: command.messageId,
            role: "ROLE_USER",
            parts: [{ text: command.text }],
            ...(command.taskId ? { taskId: command.taskId } : {}),
            ...(command.contextId ? { contextId: command.contextId } : {}),
          },
          configuration: { returnImmediately: true, acceptedOutputModes: ["text/plain"] },
          ...(hosted?.metadata ? { metadata: hosted.metadata } : {}),
        }
      : command.action === "cancel"
        ? {}
        : undefined;
    const response = await request(base + path, body, signal, hosted?.authorization);
    const result = send
      ? z.union([z.object({ task }), z.object({ message })]).parse(response)
      : { task: task.parse(response) };
    const text = (values: z.infer<typeof parts>) =>
      values
        .flatMap((part) => (part.text ? [part.text] : []))
        .join("\n")
        .slice(0, 65536);
    if ("message" in result)
      return {
        state: "COMPLETED",
        contextId: result.message.contextId,
        text: text(result.message.parts),
      };
    const value = result.task;
    if (send && command.contextId && value.contextId && command.contextId !== value.contextId)
      throw new Error("Context mismatch");
    if (command.taskId && command.taskId !== value.id) throw new Error("Task mismatch");
    return {
      id: value.id,
      contextId: value.contextId,
      state: value.status.state.slice("TASK_STATE_".length),
      text:
        text(value.artifacts?.flatMap((artifact) => artifact.parts) ?? []) ||
        text(value.status.message?.parts ?? []),
    };
  }
  // A subscription is a wakeup, never the source of a partial result. Re-read
  // the exact task after a change, timeout or transport failure.
  async function watch(endpoint: string, taskId: string, state: string) {
    const base = endpointSchema.parse(endpoint).replace(/\/+$/, "");
    const path = encodeURIComponent(id.parse(taskId));
    const response = await fetcher(`${base}/tasks/${path}:subscribe`, {
      method: "POST",
      body: "{}",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: {
        "A2A-Version": "1.0",
        accept: "text/event-stream",
        "content-type": "application/a2a+json",
      },
      signal: AbortSignal.timeout(10000),
    });
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get("content-type")?.startsWith("text/event-stream")
    ) {
      await response.body?.cancel();
      return false;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "",
      bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return false;
        bytes += value.byteLength;
        if (bytes > 1024 * 1024) return false;
        pending += decoder.decode(value, { stream: true });
        const events = pending.split(/\r?\n\r?\n/);
        pending = events.pop() ?? "";
        for (const event of events) {
          const data = event
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (!data) continue;
          const frame = JSON.parse(data);
          const update = frame.task ?? frame.statusUpdate ?? frame.artifactUpdate;
          if (!update || (frame.task ? update.id : update.taskId) !== taskId) return false;
          if (frame.artifactUpdate || update.status?.state !== `TASK_STATE_${state}`) return true;
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
  return { discover, execute, watch };
}
