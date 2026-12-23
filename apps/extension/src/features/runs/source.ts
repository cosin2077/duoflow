import type { AgentRun } from "@duoflow/contracts";

import { createChromeRpcClient } from "../../platform/messaging/client";
import { subscribeChromeRunSnapshots } from "../../platform/messaging/streams";

export interface BrowserRunSource {
  relations?(): Promise<import("./relations").TaskRelations>;
  list(): Promise<AgentRun[]>;
  subscribe(listener: (run: AgentRun) => void): () => void;
}

export function mergeRunSnapshot(runs: readonly AgentRun[], snapshot: AgentRun): AgentRun[] {
  const current = runs.find((run) => run.id === snapshot.id);
  if (current && current.revision >= snapshot.revision) return runs as AgentRun[];
  return [...runs.filter((run) => run.id !== snapshot.id), snapshot].sort(
    (left, right) => right.updatedAt - left.updatedAt,
  );
}

export const chromeBrowserRunSource: BrowserRunSource = {
  relations: () => createChromeRpcClient().call("runtime.task.relations", {}),
  list: () => createChromeRpcClient().call<AgentRun[]>("run.list", {}),
  subscribe: subscribeChromeRunSnapshots,
};
