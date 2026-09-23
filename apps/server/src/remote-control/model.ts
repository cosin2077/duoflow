export type RemoteAction = "agent.run" | "agent.steer" | "tab.open_run";
export type ConversationMode = "last" | "new" | "id";
export type RemoteTaskStatus =
  | "queued"
  | "claimed"
  | "dispatched"
  | "running"
  | "cancel_requested"
  | "uncertain"
  | "completed"
  | "failed"
  | "cancelled";

export interface RemoteConversationTarget {
  mode: ConversationMode;
  id: string;
}

export interface RemoteTarget {
  clientId: string;
  tabId: string;
  host: string;
  conversation: RemoteConversationTarget;
}

export interface RemoteInput {
  text: string;
  url: string;
}

export interface RemoteClaim {
  token: string;
  clientId: string;
  leaderTabId: string;
  claimedAt: number;
  expiresAt: number;
}

export interface RemoteExecution {
  token: string;
  claimToken: string;
  clientId: string;
  tabId: string;
  convId: string;
  acceptedAt: number;
  lastEventAt: number;
  lastSequence: number;
  lastEventHash: string;
}

export interface RemoteTask {
  v: 1;
  taskId: string;
  idempotencyKey: string;
  action: RemoteAction;
  target: RemoteTarget;
  input: RemoteInput;
  resolvedClientId: string;
  resolvedTabId: string;
  resolvedConvId: string;
  status: RemoteTaskStatus;
  blockedReason: string;
  claim: RemoteClaim | null;
  execution: RemoteExecution | null;
  result: string;
  error: string;
  requestHash: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  stateDeadlineAt: number | null;
  finishedAt: number | null;
}

export type PublicRemoteTask = Omit<RemoteTask, "requestHash" | "claim" | "execution"> & {
  claim: Omit<RemoteClaim, "token"> | null;
  execution: Omit<RemoteExecution, "token" | "claimToken"> | null;
};

export interface RecentConversation {
  id: string;
  title: string;
  updatedAt: number;
}

export interface RemoteTab {
  tabId: string;
  host: string;
  url: string;
  title: string;
  state: string;
  activeConvId: string;
  recentConversations: RecentConversation[];
}

export interface RemoteClient {
  clientId: string;
  clientName: string;
  leaderTabId: string;
  tabs: RemoteTab[];
  updatedAt: number;
}
