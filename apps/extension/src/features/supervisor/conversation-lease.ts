import type { ConversationId } from "@web-assist/contracts";
import type {
  ConversationLeaseAuthority,
  ConversationLeaseRecord,
} from "../../platform/storage/database";
import type {
  ConversationLeaseAcquireResult,
  ConversationLeaseRepository,
} from "../../platform/storage/repositories";

export type ConversationLeaseFailure =
  | { reason: "local-acquiring" | "local-lease" }
  | { reason: "remote-lease"; lease: ConversationLeaseRecord }
  | { reason: "storage-error"; error: unknown };

export function classifyConversationLeaseFailure(
  failure: ConversationLeaseFailure | undefined,
): ConversationLeaseFailure["reason"] {
  return failure?.reason ?? "storage-error";
}

interface ConversationLeaseStore {
  acquire(
    conversationId: ConversationId,
    owner: string,
    kind: ConversationLeaseRecord["kind"],
    ttlMs: number,
  ): Promise<ConversationLeaseAcquireResult>;
  renew(
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority,
    ttlMs: number,
  ): Promise<boolean>;
  verify(
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority | undefined,
  ): Promise<boolean>;
  release(
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority | undefined,
  ): Promise<boolean>;
}

interface LocalLease {
  authority: ConversationLeaseAuthority;
  timer: ReturnType<typeof setInterval>;
}

export class ConversationLeaseCoordinator {
  private readonly local = new Map<ConversationId, LocalLease>();
  private readonly acquiring = new Set<ConversationId>();
  private failure: ConversationLeaseFailure | undefined;

  constructor(
    private readonly repository: ConversationLeaseStore | ConversationLeaseRepository,
    private readonly options: { owner: string; ttlMs: number },
  ) {}

  async acquire(
    conversationId: ConversationId,
    kind: ConversationLeaseRecord["kind"],
  ): Promise<boolean> {
    if (this.local.has(conversationId)) {
      this.failure = { reason: "local-lease" };
      return false;
    }
    if (this.acquiring.has(conversationId)) {
      this.failure = { reason: "local-acquiring" };
      return false;
    }
    this.acquiring.add(conversationId);
    try {
      let acquired: ConversationLeaseAcquireResult;
      try {
        acquired = await this.repository.acquire(
          conversationId,
          this.options.owner,
          kind,
          this.options.ttlMs,
        );
      } catch (error) {
        this.failure = { reason: "storage-error", error };
        return false;
      }
      if (!acquired.acquired) {
        this.failure = { reason: "remote-lease", lease: acquired.conflict };
        return false;
      }
      const authority = { owner: acquired.lease.owner, token: acquired.lease.token };
      const timer = setInterval(
        () => {
          void this.repository
            .renew(conversationId, authority, this.options.ttlMs)
            .then((renewed) => {
              if (!renewed) this.abandon(conversationId);
            })
            .catch((error) => {
              this.failure = { reason: "storage-error", error };
              this.abandon(conversationId);
            });
        },
        Math.max(500, Math.floor(this.options.ttlMs / 3)),
      );
      this.local.set(conversationId, { authority, timer });
      this.failure = undefined;
      return true;
    } finally {
      this.acquiring.delete(conversationId);
    }
  }

  authority(conversationId: ConversationId): ConversationLeaseAuthority | undefined {
    return this.local.get(conversationId)?.authority;
  }

  verify(conversationId: ConversationId): Promise<boolean> {
    return this.repository.verify(conversationId, this.authority(conversationId));
  }

  abandon(conversationId: ConversationId): boolean {
    const local = this.local.get(conversationId);
    if (local === undefined) return false;
    clearInterval(local.timer);
    this.local.delete(conversationId);
    return true;
  }

  async release(conversationId: ConversationId): Promise<boolean> {
    const authority = this.authority(conversationId);
    this.abandon(conversationId);
    return this.repository.release(conversationId, authority);
  }

  leaseFailure(): ConversationLeaseFailure | undefined {
    return this.failure;
  }
}
