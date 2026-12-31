export type RemoteAction = "agent.run" | "agent.steer" | "tab.open_run";
export type ConversationMode = "last" | "new" | "id" | "session";

/** Reserved virtual tabId for client-level direct agent chat without a bound webpage tab. */
export const REMOTE_AGENT_TAB_ID = "__agent__";

export function isRemoteAgentTabId(tabId: string | undefined): boolean {
  return tabId === REMOTE_AGENT_TAB_ID;
}
export type RemoteTaskStatus =
  | "queued"
  | "claimed"
  | "opening"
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
  sessionKey?: string;
  ephemeral?: boolean;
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
  tabId: string;
  documentId: string;
  claimedAt: number;
  expiresAt: number;
}

export interface RemoteExecution {
  id: string;
  phase: "accepted" | "queued" | "running";
  origin: string;
  navigation: { url: string; expiresAt: number } | null;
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
  opening: { clientId: string; tabId: string; url: string; expiresAt: number } | null;
  result: string;
  error: string;
  requestHash: string;
  notBefore?: number;
  controllerId?: string;
  parentTaskId?: string;
  /** Only accepted from the execution owner. Kept off the strict v1 wire format. */
  runProgress?: { revision: number; state: "working" | "approval" | "paused" | "uncertain" };
  /** Monotonic enqueue sequence for deterministic FIFO ordering within the same millisecond. */
  queueSeq?: number;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  stateDeadlineAt: number | null;
  finishedAt: number | null;
}

export type PublicRemoteTask = Omit<
  RemoteTask,
  | "requestHash"
  | "notBefore"
  | "controllerId"
  | "parentTaskId"
  | "runProgress"
  | "queueSeq"
  | "claim"
  | "execution"
> & {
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
  a2aVersion?: "1.0";
  capabilities?: string[];
  clientId: string;
  clientName: string;
  tabs: RemoteTab[];
  updatedAt: number;
}

export interface RemoteEndpoint {
  a2aVersion?: "1.0";
  capabilities?: string[];
  clientId: string;
  clientName: string;
  documentId: string;
  documentSequence: number;
  tab: RemoteTab;
  updatedAt: number;
}
