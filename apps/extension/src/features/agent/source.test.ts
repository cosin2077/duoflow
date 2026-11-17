import { createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { createChromeAgentSource } from "./source";

function stubRpc() {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const sendMessage = vi.fn(
    async (input: { id: string; method: string; params: Record<string, unknown> }) => {
      calls.push({ method: input.method, params: input.params });
      return {
        version: 1,
        id: input.id,
        ok: true,
        value:
          input.method === "agent.queue.add"
            ? {
                id: createId("queue"),
                conversationId: createId("conversation"),
                content: String(input.params.content),
                ...(input.params.artifactIds === undefined
                  ? {}
                  : { artifactIds: input.params.artifactIds }),
                position: 0,
                createdAt: 1,
                updatedAt: 1,
              }
            : { accepted: true },
      };
    },
  );
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  return { calls, sendMessage };
}

describe("agent source attachment forwarding", () => {
  it("sends queued attachments to the background queue", async () => {
    const { calls } = stubRpc();
    try {
      const artifactId = createId("artifact");
      await createChromeAgentSource(7).enqueue(createId("run"), "结合截图检查", undefined, [
        artifactId,
      ]);

      expect(calls.at(-1)).toMatchObject({
        method: "agent.queue.add",
        params: { content: "结合截图检查", artifactIds: [artifactId] },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends steering attachments with the steering message", async () => {
    const { calls } = stubRpc();
    try {
      const artifactId = createId("artifact");
      await createChromeAgentSource(7).steer(createId("run"), "结合日志检查", [artifactId]);

      expect(calls.at(-1)).toMatchObject({
        method: "agent.steer",
        params: { message: "结合日志检查", artifactIds: [artifactId] },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("omits the attachment field for text-only instructions", async () => {
    const { calls } = stubRpc();
    try {
      await createChromeAgentSource(7).enqueue(createId("run"), "只看文字");

      expect(calls.at(-1)?.params).not.toHaveProperty("artifactIds");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
