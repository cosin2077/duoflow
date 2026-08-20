import {
  type AgentRun,
  type AgentSessionSnapshot,
  AgentSessionSnapshotSchema,
  type ToolCall,
  ToolCallSchema,
} from "@web-assist/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";
import { subscribeChromeRunSnapshots } from "../../platform/messaging/streams";

export interface AgentSource {
  current(): Promise<AgentSessionSnapshot | undefined>;
  start(prompt: string): Promise<AgentSessionSnapshot>;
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
  async start(prompt) {
    return AgentSessionSnapshotSchema.parse(
      await createChromeRpcClient().call("agent.start", { prompt }),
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
