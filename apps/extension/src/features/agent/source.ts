import {
  type AgentRun,
  type AgentSessionSnapshot,
  AgentSessionSnapshotSchema,
  type CanonicalMessage,
  type ToolCall,
  ToolCallSchema,
} from "@web-assist/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";
import { subscribeChromeRunSnapshots } from "../../platform/messaging/streams";

export interface AgentSource {
  current(): Promise<AgentSessionSnapshot | undefined>;
  list(): Promise<AgentSessionSnapshot[]>;
  create(): Promise<AgentSessionSnapshot>;
  start(
    prompt: string,
    draftRunId?: AgentRun["id"],
    artifactIds?: CanonicalMessage["artifactIds"],
  ): Promise<AgentSessionSnapshot>;
  rename(runId: AgentRun["id"], title: string): Promise<AgentSessionSnapshot>;
  delete(runId: AgentRun["id"]): Promise<void>;
  fork(runId: AgentRun["id"], messageId: CanonicalMessage["id"]): Promise<AgentSessionSnapshot>;
  restart(
    runId: AgentRun["id"],
    messageId: CanonicalMessage["id"],
    input: { action: "edit"; prompt: string } | { action: "regenerate" },
  ): Promise<AgentSessionSnapshot>;
  get(runId: AgentRun["id"]): Promise<AgentSessionSnapshot | undefined>;
  steer(runId: AgentRun["id"], message: string): Promise<void>;
  stop(runId: AgentRun["id"]): Promise<void>;
  getPendingApproval?(runId: AgentRun["id"]): Promise<ToolCall | undefined>;
  resolveApproval?(runId: AgentRun["id"], decision: "approve" | "reject"): Promise<void>;
  subscribe(listener: (run: AgentRun) => void): () => void;
}

function parseOptionalSnapshot(value: unknown): AgentSessionSnapshot | undefined {
  return value === undefined ? undefined : AgentSessionSnapshotSchema.parse(value);
}

export const chromeAgentSource: AgentSource = {
  async current() {
    return parseOptionalSnapshot(await createChromeRpcClient().call("agent.current", {}));
  },
  async list() {
    return AgentSessionSnapshotSchema.array().parse(
      await createChromeRpcClient().call("agent.list", {}),
    );
  },
  async create() {
    return AgentSessionSnapshotSchema.parse(await createChromeRpcClient().call("agent.new", {}));
  },
  async start(prompt, draftRunId, artifactIds = []) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.start", {
        prompt,
        ...(draftRunId === undefined ? {} : { runId: draftRunId }),
        artifactIds,
      }),
    );
  },
  async rename(runId, title) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.rename", { runId, title }),
    );
  },
  async delete(runId) {
    await createChromeRpcClient().call("agent.delete", { runId });
  },
  async fork(runId, messageId) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.fork", { runId, messageId }),
    );
  },
  async restart(runId, messageId, input) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.restart", { runId, messageId, ...input }),
    );
  },
  async get(runId) {
    return parseOptionalSnapshot(await createChromeRpcClient().call("agent.get", { runId }));
  },
  async steer(runId, message) {
    await createChromeRpcClient().call("agent.steer", { runId, message });
  },
  async stop(runId) {
    await createChromeRpcClient().call("agent.stop", { runId });
  },
  async getPendingApproval(runId) {
    const value = await createChromeRpcClient().call("agent.approval.get", { runId });
    return value === undefined ? undefined : ToolCallSchema.parse(value);
  },
  async resolveApproval(runId, decision) {
    await createChromeRpcClient().call("agent.approval.resolve", { runId, decision });
  },
  subscribe: subscribeChromeRunSnapshots,
};
