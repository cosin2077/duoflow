import { AgentRunSchema, ApprovalGrantSchema, createId, type RunId } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { createChildRun, SubRunScheduler } from "./sub-agents";

function parentContext() {
  const run = AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "autonomous",
    status: "running",
    target: {
      tabId: 1,
      frameId: 0,
      documentId: "document-1",
      url: "https://example.test/",
    },
    providerProfileId: "provider-1",
    revision: 1,
    eventSequence: 1,
    createdAt: 10,
    updatedAt: 10,
  });
  const grant = ApprovalGrantSchema.parse({
    id: createId("grant"),
    runId: run.id,
    sitePattern: "https://example.test/*",
    capabilities: ["click_element"],
    definitionDigest: "0".repeat(64),
    expiresAt: 100,
    replayAllowed: false,
    createdAt: 10,
    signature: "signed",
  });
  return { run, grants: [grant] };
}

describe("child run isolation", () => {
  it("creates an observe-only child without inheriting parent write grants", () => {
    const child = createChildRun(parentContext(), {
      task: "Research the linked sources",
      capabilities: ["page.read", "network.search"],
    });

    expect(child.run).toMatchObject({
      mode: "read_only",
      status: "created",
      providerProfileId: "provider-1",
    });
    expect(child.run.id).not.toBe(child.parentRunId);
    expect(child.capabilities).toEqual(["page.read", "network.search"]);
    expect(child.grants).toEqual([]);
  });

  it("rejects write capability requests instead of escalating a child", () => {
    expect(() =>
      createChildRun(parentContext(), {
        task: "Change the page",
        capabilities: ["page.write" as "page.read"],
      }),
    ).toThrow("read-only");
  });
});

describe("SubRunScheduler", () => {
  it("limits child concurrency to three and commits typed findings to the parent", async () => {
    let active = 0;
    let peak = 0;
    const committed: Array<{ parentRunId: RunId; content: string }> = [];
    const scheduler = new SubRunScheduler({
      execute: async (child) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 1));
        active -= 1;
        return [
          {
            kind: "summary",
            title: child.task,
            content: `Finding for ${child.task}`,
            sourceUrls: ["https://example.test/source"],
          },
        ];
      },
      commitFinding: async (finding) => {
        committed.push({ parentRunId: finding.parentRunId, content: finding.content });
      },
    });
    const parent = parentContext();

    const results = await scheduler.run(
      parent,
      ["one", "two", "three", "four", "five"].map((task) => ({ task })),
    );

    expect(peak).toBe(3);
    expect(results).toHaveLength(5);
    expect(committed).toHaveLength(5);
    expect(new Set(committed.map((finding) => finding.parentRunId))).toEqual(
      new Set([parent.run.id]),
    );
  });

  it("aborts siblings on the first failure so no commit lands after the rejection", async () => {
    const committed: string[] = [];
    const seenSignals: AbortSignal[] = [];
    const scheduler = new SubRunScheduler({
      execute: async (child, signal) => {
        seenSignals.push(signal);
        if (child.task === "fail") {
          await new Promise((resolve) => setTimeout(resolve, 1));
          throw new Error("child run failed");
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
        signal.throwIfAborted();
        return [
          {
            kind: "summary",
            title: child.task,
            content: `Finding ${child.task}`,
            sourceUrls: [],
          },
        ];
      },
      commitFinding: async (finding) => {
        committed.push(finding.content);
      },
    });

    await expect(
      scheduler.run(parentContext(), [{ task: "fail" }, { task: "slow" }]),
    ).rejects.toThrow("child run failed");
    const settledAt = committed.length;
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(settledAt).toBe(0);
    expect(committed).toHaveLength(0);
    expect(seenSignals.every((signal) => signal.aborted)).toBe(true);
  });
});
