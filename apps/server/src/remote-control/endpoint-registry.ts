import { AppError } from "../shared/errors.js";
import { isRemoteAgentTabId, type RemoteClient, type RemoteEndpoint } from "./model.js";

const ENDPOINT_TTL = 90_000;
const ENDPOINT_MAX = 100;

// HTTP request lifecycle and endpoint ownership stay here; pulls return immediately.
export interface EndpointRegistry {
  begin(endpoint: RemoteEndpoint, signal?: AbortSignal): { signal: AbortSignal; finish(): void };
  upsert(endpoint: RemoteEndpoint): void;
  replaceClient(clientId: string, nextEndpoints: RemoteEndpoint[]): void;
  touchClient(clientId: string): void;
  sweep(): number;
  closed(): boolean;
  all(): RemoteEndpoint[];
  disconnect(clientId: string, tabId?: string, documentId?: string): void;
  clients(): RemoteClient[];
  activePulls(): number;
  shutdown(): void;
}
export function createEndpointRegistry(now: () => number): EndpointRegistry {
  const endpoints = new Map<string, RemoteEndpoint>();
  const polls = new Map<string, AbortController>();
  const documents = new Map<string, { sequence: number; documentId: string; seenAt: number }>();
  let closed = false;
  const key = (endpoint: RemoteEndpoint) => JSON.stringify([endpoint.clientId, endpoint.tab.tabId]);
  const sweep = (): number => {
    let removed = 0;
    for (const [id, document] of documents) {
      if (!endpoints.has(id) && now() - document.seenAt > ENDPOINT_TTL) documents.delete(id);
    }
    for (const [id, endpoint] of endpoints) {
      if (now() - endpoint.updatedAt > ENDPOINT_TTL) {
        endpoints.delete(id);
        polls.get(id)?.abort();
        removed += 1;
      }
    }
    return removed;
  };
  const begin = (endpoint: RemoteEndpoint, signal?: AbortSignal) => {
    sweep();
    const id = key(endpoint);
    const previous = endpoints.get(id);
    const document = documents.get(id);
    if (closed) throw new AppError(503, "SERVER_DRAINING", "Server 正在停止");
    if (
      document &&
      (endpoint.documentSequence < document.sequence ||
        (endpoint.documentSequence === document.sequence &&
          endpoint.documentId !== document.documentId))
    ) {
      throw new AppError(409, "REMOTE_ENDPOINT_BUSY", "Tab 文档已失效，旧文档不能重新登记");
    }
    if (previous && previous.documentId !== endpoint.documentId) {
      polls.get(id)?.abort();
      polls.delete(id);
    }
    if (polls.has(id))
      throw new AppError(409, "REMOTE_POLL_ACTIVE", "同一 Tab 已有正在处理的 pull");
    if (!previous && endpoints.size >= 1000)
      throw new AppError(429, "REMOTE_ENDPOINT_LIMIT", "在线端点已达租户上限");
    if (
      !previous &&
      [...endpoints.values()].filter((entry) => entry.clientId === endpoint.clientId).length >=
        ENDPOINT_MAX
    ) {
      throw new AppError(429, "REMOTE_ENDPOINT_LIMIT", "浏览器在线 Tab 已达上限");
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    if (!controller.signal.aborted) {
      endpoints.set(id, endpoint);
      documents.set(id, {
        sequence: endpoint.documentSequence,
        documentId: endpoint.documentId,
        seenAt: now(),
      });
    }
    polls.set(id, controller);
    return {
      signal: controller.signal,
      finish() {
        signal?.removeEventListener("abort", abort);
        if (polls.get(id) === controller) polls.delete(id);
        // Aborted requests release document ownership, including navigation/BFCache.
        if (controller.signal.aborted && endpoints.get(id)?.documentId === endpoint.documentId)
          endpoints.delete(id);
      },
    };
  };
  const upsert = (endpoint: RemoteEndpoint): void => {
    sweep();
    const id = key(endpoint);
    const previous = endpoints.get(id);
    const document = documents.get(id);
    if (closed) throw new AppError(503, "SERVER_DRAINING", "Server 正在停止");
    if (
      document &&
      (endpoint.documentSequence < document.sequence ||
        (endpoint.documentSequence === document.sequence &&
          endpoint.documentId !== document.documentId))
    ) {
      throw new AppError(409, "REMOTE_ENDPOINT_BUSY", "Tab 文档已失效，旧文档不能重新登记");
    }
    if (previous && previous.documentId !== endpoint.documentId) {
      polls.get(id)?.abort();
      polls.delete(id);
    }
    if (!previous && endpoints.size >= 1000)
      throw new AppError(429, "REMOTE_ENDPOINT_LIMIT", "在线端点已达租户上限");
    if (
      !previous &&
      [...endpoints.values()].filter((entry) => entry.clientId === endpoint.clientId).length >=
        ENDPOINT_MAX
    ) {
      throw new AppError(429, "REMOTE_ENDPOINT_LIMIT", "浏览器在线 Tab 已达上限");
    }
    endpoints.set(id, endpoint);
    documents.set(id, {
      sequence: endpoint.documentSequence,
      documentId: endpoint.documentId,
      seenAt: now(),
    });
  };
  const replaceClient = (clientId: string, nextEndpoints: RemoteEndpoint[]): void => {
    sweep();
    if (closed) throw new AppError(503, "SERVER_DRAINING", "Server 正在停止");
    const keepTabIds = new Set(nextEndpoints.map((ep) => ep.tab.tabId));
    for (const [id, existing] of endpoints) {
      if (existing.clientId === clientId && !keepTabIds.has(existing.tab.tabId)) {
        polls.get(id)?.abort();
        endpoints.delete(id);
      }
    }
    for (const endpoint of nextEndpoints) {
      if (endpoint.clientId !== clientId) continue;
      try {
        upsert(endpoint);
      } catch (error) {
        if (error instanceof AppError && error.code === "REMOTE_ENDPOINT_BUSY") {
          // Skip stale tab snapshots rather than aborting the whole client reconnect hello.
          continue;
        }
        throw error;
      }
    }
  };
  const touchClient = (clientId: string): void => {
    const timestamp = now();
    for (const [id, endpoint] of endpoints) {
      if (endpoint.clientId !== clientId) continue;
      endpoint.updatedAt = timestamp;
      const doc = documents.get(id);
      if (doc) doc.seenAt = timestamp;
    }
  };
  return {
    begin,
    upsert,
    replaceClient,
    touchClient,
    sweep,
    closed: () => closed,
    all: () => {
      sweep();
      return [...endpoints.values()];
    },
    disconnect(clientId: string, tabId = "", documentId = "") {
      for (const [id, endpoint] of endpoints) {
        if (
          endpoint.clientId !== clientId ||
          (tabId && endpoint.tab.tabId !== tabId) ||
          (documentId && endpoint.documentId !== documentId)
        )
          continue;
        polls.get(id)?.abort();
        endpoints.delete(id);
      }
    },
    clients(): RemoteClient[] {
      sweep();
      const clients = new Map<string, RemoteClient>();
      const capSets = new Map<string, Set<string>>();
      for (const endpoint of endpoints.values()) {
        const client = clients.get(endpoint.clientId) ?? {
          clientId: endpoint.clientId,
          clientName: endpoint.clientName,
          tabs: [],
          updatedAt: 0,
        };
        if (endpoint.a2aVersion) client.a2aVersion = endpoint.a2aVersion;
        let caps = capSets.get(endpoint.clientId);
        if (!caps) {
          caps = new Set<string>();
          capSets.set(endpoint.clientId, caps);
        }
        if (endpoint.capabilities) {
          for (const cap of endpoint.capabilities) caps.add(cap);
        }
        if (isRemoteAgentTabId(endpoint.tab.tabId)) {
          caps.add("direct-chat");
        } else {
          client.tabs.push(structuredClone(endpoint.tab));
        }
        client.updatedAt = Math.max(client.updatedAt, endpoint.updatedAt);
        clients.set(client.clientId, client);
      }
      for (const [clientId, client] of clients) {
        const caps = capSets.get(clientId);
        if (caps && caps.size > 0) client.capabilities = [...caps].sort();
      }
      return [...clients.values()].sort((a, b) => a.clientId.localeCompare(b.clientId));
    },
    activePulls: () => polls.size,
    shutdown() {
      closed = true;
      for (const controller of polls.values()) controller.abort();
      endpoints.clear();
    },
  };
}
