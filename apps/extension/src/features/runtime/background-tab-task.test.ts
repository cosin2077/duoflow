import { type AgentRun, createId, type PageTarget, type RunId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import type { BackgroundTabTaskEnvelope } from "../../platform/storage/database";
import { BackgroundTabTaskService } from "./background-tab-task";

function firstEnvelope(envelopes: Map<string, BackgroundTabTaskEnvelope>) {
  const envelope = [...envelopes.values()][0];
  if (!envelope) throw new Error("background task envelope missing");
  return envelope;
}

function setup() {
  const childRunId = createId("run");
  let publish: ((run: AgentRun) => void) | undefined;
  const target: PageTarget = {
    tabId: 9,
    frameId: 0,
    documentId: "child-document",
    url: "https://child.example/task",
  };
  const child = {
    id: childRunId,
    status: "created",
    target,
  } as AgentRun;
  const envelopes = new Map<string, BackgroundTabTaskEnvelope>();
  const dependencies = {
    openTab: vi.fn(async () => ({ id: 9 })),
    closeTab: vi.fn(async () => undefined),
    waitForDocument: vi.fn(async () => target),
    createChildDraft: vi.fn(async () => child),
    continueChild: vi.fn(async () => ({ ...child, status: "running" }) as AgentRun),
    getRun: vi.fn(async () => child),
    getResult: vi.fn(async () => "任务结果"),
    appendOutcome: vi.fn(
      async (_sourceRunId: RunId, _message: string, _messageId: string) => undefined,
    ),
    subscribe: vi.fn((listener: (run: AgentRun) => void) => {
      publish = listener;
      return () => undefined;
    }),
    watchTabClosed: vi.fn(() => () => undefined),
    saveEnvelope: vi.fn(async (envelope: BackgroundTabTaskEnvelope) => {
      envelopes.set(envelope.id, envelope);
    }),
    listRecoverableEnvelopes: vi.fn(async () =>
      [...envelopes.values()].filter((envelope) => envelope.delivery !== "finalized"),
    ),
    settleEnvelope: vi.fn(async (id: string, status: "completed" | "failed" | "closed") => {
      const envelope = envelopes.get(id);
      if (envelope?.status !== "active" && envelope?.status !== "preparing") return false;
      envelopes.set(id, { ...envelope, status, delivery: "pending" });
      return true;
    }),
    activateEnvelope: vi.fn(async (id: string) => {
      const envelope = envelopes.get(id);
      if (!envelope) return undefined;
      const active = { ...envelope, status: "active" as const };
      envelopes.set(id, active);
      return active;
    }),
    claimDelivery: vi.fn(async (id: string, owner: string) => {
      const envelope = envelopes.get(id);
      if (!envelope || envelope.status === "active" || envelope.status === "preparing")
        return undefined;
      if (
        envelope.delivery === "finalized" ||
        (envelope.delivery === "claimed" && (envelope.deliveryClaim?.expiresAt ?? 0) > Date.now())
      )
        return undefined;
      const claimed = {
        ...envelope,
        delivery: "claimed" as const,
        deliveryClaim: { owner, claimedAt: Date.now(), expiresAt: Date.now() + 30_000 },
      };
      envelopes.set(id, claimed);
      return claimed;
    }),
    finalizeDelivery: vi.fn(async (id: string, owner: string) => {
      const envelope = envelopes.get(id);
      if (envelope?.deliveryClaim?.owner !== owner) return false;
      envelopes.set(id, { ...envelope, delivery: "finalized", deliveryClaim: undefined });
      return true;
    }),
  };
  return {
    dependencies,
    service: new BackgroundTabTaskService(dependencies),
    complete: () => publish?.({ ...child, status: "completed" }),
    fail: () => publish?.({ ...child, status: "failed" }),
    envelopes,
    child,
  };
}

describe("BackgroundTabTaskService", () => {
  it("dispatches fire-and-forget work to an inactive tab and reports completion", async () => {
    const { service, dependencies, complete } = setup();
    const sourceRunId = createId("run");

    await expect(
      service.dispatch(sourceRunId, {
        url: "https://child.example/task",
        instruction: "完成签到",
        wait: false,
        closeOnDone: true,
      }),
    ).resolves.toMatchObject({ status: "dispatched" });
    complete();
    await vi.waitFor(() => expect(dependencies.appendOutcome).toHaveBeenCalled());

    expect(dependencies.openTab).toHaveBeenCalledWith("https://child.example/task", false);
    expect(dependencies.closeTab).toHaveBeenCalledWith(9);
    expect(dependencies.appendOutcome).toHaveBeenCalledWith(
      sourceRunId,
      expect.stringContaining("后台任务完成 · child.example"),
      expect.stringMatching(/^message_/),
    );
  });

  it("keeps the failed tab open for inspection", async () => {
    const { service, dependencies, fail } = setup();
    await service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
      closeOnDone: true,
    });

    fail();
    await vi.waitFor(() => expect(dependencies.appendOutcome).toHaveBeenCalled());

    expect(dependencies.closeTab).not.toHaveBeenCalled();
    expect(dependencies.appendOutcome).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("后台任务失败 · child.example"),
      expect.stringMatching(/^message_/),
    );
  });

  it("restores an active background task after service-worker restart", async () => {
    const first = setup();
    const sourceRunId = createId("run");
    await first.service.dispatch(sourceRunId, {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
      closeOnDone: true,
    });
    const envelope = firstEnvelope(first.envelopes);
    expect(envelope).toMatchObject({ sourceRunId, childRunId: first.child.id, status: "active" });

    const restored = setup();
    restored.envelopes.set(envelope.id, envelope);
    restored.child.id = envelope.childRunId;
    restored.dependencies.getRun.mockResolvedValue(restored.child);

    await restored.service.restore();
    restored.complete();

    await vi.waitFor(() => expect(restored.dependencies.appendOutcome).toHaveBeenCalledTimes(1));
    expect(restored.dependencies.closeTab).toHaveBeenCalledWith(envelope.tabId);
  });

  it("delivers a persisted terminal outcome after a service-worker restart", async () => {
    const first = setup();
    await first.service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
      closeOnDone: true,
    });
    const envelope = firstEnvelope(first.envelopes);
    first.envelopes.set(envelope.id, { ...envelope, status: "completed", delivery: "pending" });

    const restored = setup();
    restored.envelopes.set(envelope.id, { ...envelope, status: "completed", delivery: "pending" });

    await restored.service.restore();

    await vi.waitFor(() => expect(restored.dependencies.appendOutcome).toHaveBeenCalledTimes(1));
    expect(restored.dependencies.appendOutcome).toHaveBeenCalledWith(
      envelope.sourceRunId,
      expect.stringContaining("后台任务完成 · child.example"),
      envelope.outcomeMessageId,
    );
  });

  it("reclaims an interrupted delivery after a service-worker restart", async () => {
    const first = setup();
    await first.service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
      closeOnDone: true,
    });
    const envelope = firstEnvelope(first.envelopes);
    first.envelopes.set(envelope.id, {
      ...envelope,
      status: "completed",
      delivery: "claimed",
      deliveryClaim: {
        owner: "worker:interrupted",
        claimedAt: Date.now() - 60_000,
        expiresAt: Date.now() - 30_000,
      },
    });

    const restored = setup();
    const interrupted = first.envelopes.get(envelope.id);
    expect(interrupted).toBeDefined();
    if (!interrupted) throw new Error("interrupted envelope missing");
    restored.envelopes.set(envelope.id, interrupted);
    await restored.service.restore();

    await vi.waitFor(() => expect(restored.dependencies.appendOutcome).toHaveBeenCalledTimes(1));
  });

  it("continues a prepared child draft after a service-worker restart", async () => {
    const first = setup();
    await first.service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
      closeOnDone: true,
    });
    const envelope = firstEnvelope(first.envelopes);
    first.envelopes.set(envelope.id, { ...envelope, status: "preparing" });

    const restored = setup();
    restored.child.id = envelope.childRunId;
    restored.envelopes.set(envelope.id, { ...envelope, status: "preparing" });

    await restored.service.restore();

    await vi.waitFor(() => expect(restored.dependencies.continueChild).toHaveBeenCalledTimes(1));
    expect(restored.dependencies.continueChild).toHaveBeenCalledWith({
      runId: envelope.childRunId,
      prompt: envelope.instruction,
      target: restored.child.target,
    });
  });

  it("settles a manually closed task once even when Chrome delivers duplicate removal events", async () => {
    const { service, dependencies } = setup();
    await service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
      closeOnDone: true,
    });

    await Promise.all([service.handleTabClosed(9), service.handleTabClosed(9)]);

    await vi.waitFor(() => expect(dependencies.appendOutcome).toHaveBeenCalledTimes(1));
    expect(dependencies.appendOutcome).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("后台任务中止 · child.example"),
      expect.stringMatching(/^message_/),
    );
  });
});
