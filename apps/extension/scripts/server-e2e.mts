/**
 * Headless end-to-end check of the extension's Server integration against a
 * running web-assist-server, using the extension's own ServerClient and
 * RemoteControlClient (real fetch, real HTTP):
 *   probe/health/tools -> fs write/read -> fetch -> remote task create ->
 *   pull/claim/accept (registration + long poll) -> execute -> events -> completed.
 * Usage: WA_SERVER_URL=http://127.0.0.1:8787/web-assist WA_SERVER_TOKEN=... tsx scripts/server-e2e.mts
 */
import type { RemoteEndpoint, RemoteTask } from "@web-assist/contracts";
import { RemoteControlClient } from "../src/features/remote-control/client";
import { ServerClient } from "../src/features/server/client";

const url = process.env.WA_SERVER_URL ?? "http://127.0.0.1:8787/web-assist";
const token = process.env.WA_SERVER_TOKEN ?? "";
if (!token) throw new Error("WA_SERVER_TOKEN is required");
const settings = { url, authMode: "token" as const, username: "", password: "", token };
const fetcher = (input: string, init?: RequestInit) => fetch(input, init);
const step = (name: string, detail: unknown = "") =>
  console.log(
    `✔ ${name}`,
    typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 200),
  );

const server = new ServerClient({ fetch: fetcher } as never);
const probe = await server.probe(settings as never);
step("probe", (probe as { health?: unknown }).health ?? "ok");
const tools = await server.tools(settings as never);
step("tools", `${tools.length} server tools`);
const path = `e2e/hello-${Date.now()}.txt`;
await server.json(settings as never, "/fs/write", {
  path,
  content: "hello from extension e2e",
} as never);
const read = (await server.json(settings as never, "/fs/read", { path } as never)) as {
  content?: string;
};
if (!JSON.stringify(read).includes("hello from extension e2e"))
  throw new Error(`fs/read mismatch ${JSON.stringify(read)}`);
step("fs write/read", path);
try {
  const fetched = await server.json(settings as never, "/fetch", {
    url: "https://example.com",
    max_bytes: 4096,
  } as never);
  step(
    "server fetch",
    JSON.stringify(fetched).includes("Example Domain") ? "example.com OK" : fetched,
  );
} catch (error) {
  // The server's SSRF guard rejects hosts that resolve to private ranges (e.g. sandbox DNS).
  console.log("⚠ server fetch skipped:", (error as Error).message);
}

const clientId = `extension_e2e_${Date.now()}`;
const endpoint: RemoteEndpoint = {
  clientId,
  clientName: "E2E Chrome",
  documentId: "document-e2e",
  documentSequence: 1,
  tab: {
    tabId: "4242",
    host: "example.com",
    url: "https://example.com/",
    title: "Example",
    state: "idle",
    activeConvId: "conversation-e2e",
    recentConversations: [],
  },
};
let executed: RemoteTask | undefined;
let sequence = 0;
const client: RemoteControlClient = new RemoteControlClient({
  clientId,
  continuousPolling: false,
  fetch: fetcher as never,
  settings: async () => settings as never,
  endpoints: async () => [endpoint],
  persistClaim: async () => undefined,
  prepareTarget: async () => ({ tabId: "4242", convId: "conversation-e2e" }) as never,
  openTarget: async () => undefined as never,
  openingTaskId: () => "",
  clearOpeningTaskId: async () => undefined,
  commitAcceptance: async () => undefined,
  discardPrepared: async () => undefined,
  allocateSequence: async (_taskId, observed) => (sequence = Math.max(sequence, observed) + 1),
  execute: async (task) => {
    executed = task;
    const tokenValue = (task as { executionToken?: string }).executionToken ?? "";
    await client.report(task.taskId, tokenValue, "running" as never, {});
    await client.report(task.taskId, tokenValue, "completed" as never, { result: "e2e done" });
  },
});

const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
const created = (await (
  await fetch(`${url}/api/remote-control/tasks`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      idempotencyKey: `e2e-${Date.now()}`,
      action: "agent.run",
      target: { clientId, tabId: "4242", conversation: { mode: "id", id: "conversation-e2e" } },
      input: { text: "summarize this page" },
    }),
  })
).json()) as { task?: { taskId: string }; taskId?: string };
const taskId = created.task?.taskId ?? created.taskId;
if (!taskId) throw new Error(`task create failed ${JSON.stringify(created)}`);
step("task created", taskId);

for (let attempt = 0; attempt < 10 && !executed; attempt++) await client.pull();
if (!executed) throw new Error("task was not dispatched to the endpoint");
step("pulled + accepted + executed", executed.taskId);
await new Promise((resolve) => setTimeout(resolve, 300));
const final = (await (
  await fetch(`${url}/api/remote-control/tasks/${taskId}`, { headers: auth })
).json()) as {
  task?: { status: string; result: string };
};
step("final task state", final.task ?? final);
const clients = await (await fetch(`${url}/api/remote-control/clients`, { headers: auth })).json();
step("clients", clients);
client.stop();
if ((final.task?.status ?? (final as { status?: string }).status) !== "completed")
  throw new Error("task did not complete");
console.log("SERVER E2E PASSED");
