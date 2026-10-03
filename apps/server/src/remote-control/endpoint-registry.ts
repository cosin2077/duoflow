import { AppError } from "../shared/errors.js";
import type { RemoteClient, RemoteEndpoint } from "./model.js";

const ENDPOINT_TTL = 90_000;
const ENDPOINT_MAX = 100;

// HTTP lifecycle stays here; the coordinator only sees endpoint facts and change notifications.
export interface EndpointRegistry {
  begin(endpoint: RemoteEndpoint, signal?: AbortSignal): { signal: AbortSignal; finish(): void };
  wait(waitMs: number, observed: number, signal: AbortSignal): Promise<void>;
  notify(): void;
  sweep(): void;
  revision(): number;
  closed(): boolean;
  all(): RemoteEndpoint[];
  disconnect(clientId: string, tabId?: string, documentId?: string): void;
  clients(): RemoteClient[];
  activeLongPolls(): number;
  shutdown(): void;
}
export function createEndpointRegistry(now: () => number): EndpointRegistry {
  const endpoints = new Map<string, RemoteEndpoint>();
  const polls = new Map<string, AbortController>();
  const documents = new Map<string, { sequence: number; documentId: string; seenAt: number }>();
  const waiters = new Set<() => void>();
  let revision = 0;
  let closed = false;
  const key = (endpoint: RemoteEndpoint) => JSON.stringify([endpoint.clientId, endpoint.tab.tabId]);
  const notify = () => {
    revision += 1;
    for (const resolve of waiters) resolve();
    waiters.clear();
  };
  const sweep = () => {
    for (const [id, document] of documents) {
      if (!endpoints.has(id) && now() - document.seenAt > ENDPOINT_TTL) documents.delete(id);
    }
    for (const [id, endpoint] of endpoints) {
      if (now() - endpoint.updatedAt > ENDPOINT_TTL) {
        endpoints.delete(id);
        polls.get(id)?.abort();
      }
    }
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
    if (polls.has(id)) throw new AppError(409, "REMOTE_POLL_ACTIVE", "同一 Tab 已有长轮询");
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
  const wait = (waitMs: number, observed: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        waiters.delete(finish);
        resolve();
      };
      waiters.add(finish);
      signal.addEventListener("abort", finish, { once: true });
      if (revision !== observed || closed || signal.aborted) finish();
      else timer = setTimeout(finish, waitMs);
    });
  return {
    begin,
    wait,
    notify,
    sweep,
    revision: () => revision,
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
      notify();
    },
    clients(): RemoteClient[] {
      sweep();
      const clients = new Map<string, RemoteClient>();
      for (const endpoint of endpoints.values()) {
        const client = clients.get(endpoint.clientId) ?? {
          clientId: endpoint.clientId,
          clientName: endpoint.clientName,
          tabs: [],
          updatedAt: 0,
        };
        client.tabs.push(structuredClone(endpoint.tab));
        client.updatedAt = Math.max(client.updatedAt, endpoint.updatedAt);
        clients.set(client.clientId, client);
      }
      return [...clients.values()].sort((a, b) => a.clientId.localeCompare(b.clientId));
    },
    activeLongPolls: () => waiters.size,
    shutdown() {
      closed = true;
      for (const controller of polls.values()) controller.abort();
      endpoints.clear();
      notify();
    },
  };
}
