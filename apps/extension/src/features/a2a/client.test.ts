import { createId, type ToolCall } from "@duoflow/contracts";
import { expect, it, vi } from "vitest";
import { ToolRegistry } from "../tools/registry";
import { client, readJson } from "./client";
import { peerAccess } from "./peer";

const endpoint = "https://peer.example/api";
it("does not follow redirects, forward credentials, or send to an off-origin card endpoint", async () => {
  const fetcher = vi.fn(async () =>
    Response.json({
      name: "peer",
      skills: [],
      supportedInterfaces: [
        {
          protocolBinding: "HTTP+JSON",
          protocolVersion: "1.0",
          url: "https://other.example/agent",
        },
      ],
    }),
  );
  const api = client(fetcher);
  await expect(api.discover(endpoint)).rejects.toThrow("same-origin");
  expect(fetcher).toHaveBeenCalledWith(
    "https://peer.example/.well-known/agent-card.json",
    expect.objectContaining({ credentials: "omit", redirect: "error" }),
  );
  await expect(api.discover("http://non-local.test")).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(1);
  await expect(readJson(new Response("x".repeat(1024 * 1024 + 1)))).rejects.toThrow("too large");
});
it("validates the task on cancel and rejects untrusted or unapproved model calls", async () => {
  const fetcher = vi.fn(async () =>
    Response.json({ id: "unrelated", status: { state: "TASK_STATE_CANCELED" } }),
  );
  const api = client(fetcher);
  await expect(api.execute({ action: "cancel", taskId: "a", endpoint })).rejects.toThrow(
    "mismatch",
  );
  const registry = new ToolRegistry();
  const access = peerAccess(
    {
      get: async () => ({ "a2a:approved-peer": { endpoint } }),
    } as unknown as chrome.storage.StorageArea,
    api,
  );
  access.tool(registry);
  const tool = registry.get("delegate_a2a");
  if (!tool) throw new Error("Missing delegate tool");
  const call = {
    id: createId("tool"),
    arguments: { action: "send", text: "hello", endpoint },
  } as unknown as ToolCall;
  expect(tool.requiresApproval?.(call, { mode: "autonomous", site: "" })).toBe(true);
  for (const source of ["server-remote", "subagent", "runtime", "user"] as const) {
    await expect(
      tool.execute(call, { source, site: "", approvalGranted: source !== "user" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  }
  expect(fetcher).toHaveBeenCalledTimes(1);
  fetcher.mockImplementationOnce(async () =>
    Response.json({ task: { id: "t", status: { state: "TASK_STATE_SUBMITTED" } } }),
  );
  const receipt = await tool.execute(call, { source: "user", site: "", approvalGranted: true });
  expect(JSON.parse(receipt.observation)).toMatchObject({ id: "t", state: "SUBMITTED" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("wakes on a split SSE update for this task only and falls back on a disconnected stream", async () => {
  const response = (id: string) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const block of [
            'data: {"task":{"id":"a","status":{"state":"TASK_STATE_WORKING"}}}\r\n\r',
            '\ndata: {"statusUpdate":{"taskId":"',
            id,
            '","status":{"state":"TASK_STATE_COMPLETED"}}}\n\n',
          ]) {
            controller.enqueue(new TextEncoder().encode(block));
          }
          controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  const api = client(
    vi
      .fn()
      .mockResolvedValueOnce(response("a"))
      .mockResolvedValueOnce(response("b"))
      .mockResolvedValueOnce(new Response(null, { status: 404 })),
  );
  expect(await api.watch(endpoint, "a", "WORKING")).toBe(true);
  expect(await api.watch(endpoint, "a", "WORKING")).toBe(false);
  expect(await api.watch(endpoint, "a", "WORKING")).toBe(false);
});
