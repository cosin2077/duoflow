import type { ConversationId } from "@web-assist/contracts";
import type {
  ConversationLeaseAuthority,
  ConversationLeaseRecord,
} from "../../platform/storage/database";
import type {
  ConversationLeaseAcquireResult,
  ConversationLeaseRecoverResult,
  ConversationLeaseRepository,
} from "../../platform/storage/repositories";

export type ConversationLeaseFailure =
  | { reason: "local-acquiring" | "local-lease" | "missing-local-lease" }
  | { reason: "missing-lease" }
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
  recover(
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority,
    kind: ConversationLeaseRecord["kind"],
    ttlMs: number,
  ): Promise<ConversationLeaseRecoverResult>;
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
  kind: ConversationLeaseRecord["kind"];
  timer: ReturnType<typeof setInterval>;
}

export class ConversationLeaseCoordinator {
  private readonly local = new Map<ConversationId, LocalLease>();
  private readonly acquiring = new Set<ConversationId>();
  // 失败原因按会话分键：多会话并发时 A 的 storage-error 不能被当成 B 的原因返回。
  private readonly failures = new Map<ConversationId, ConversationLeaseFailure>();
  /** 未显式指定会话时回退到最近一次失败的会话，供单会话调用方继续使用无参形式。 */
  private lastFailedConversationId: ConversationId | undefined;

  constructor(
    private readonly repository: ConversationLeaseStore | ConversationLeaseRepository,
    private readonly options: { owner: string; ttlMs: number },
  ) {}

  private isCurrent(
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority,
  ): boolean {
    const current = this.local.get(conversationId)?.authority;
    return current?.owner === authority.owner && current.token === authority.token;
  }

  private install(
    conversationId: ConversationId,
    kind: ConversationLeaseRecord["kind"],
    authority: ConversationLeaseAuthority,
  ): void {
    const timer = setInterval(
      () => {
        void this.repository
          .renew(conversationId, authority, this.options.ttlMs)
          .then((renewed) => {
            if (!renewed && this.isCurrent(conversationId, authority)) {
              this.abandon(conversationId);
            }
          })
          .catch((error) => {
            if (!this.isCurrent(conversationId, authority)) return;
            this.fail(conversationId, { reason: "storage-error", error });
            this.abandon(conversationId);
          });
      },
      Math.max(500, Math.floor(this.options.ttlMs / 3)),
    );
    this.local.set(conversationId, { authority, kind, timer });
  }

  async acquire(
    conversationId: ConversationId,
    kind: ConversationLeaseRecord["kind"],
  ): Promise<boolean> {
    if (this.local.has(conversationId)) {
      this.fail(conversationId, { reason: "local-lease" });
      return false;
    }
    if (this.acquiring.has(conversationId)) {
      this.fail(conversationId, { reason: "local-acquiring" });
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
        this.fail(conversationId, { reason: "storage-error", error });
        return false;
      }
      if (!acquired.acquired) {
        this.fail(conversationId, { reason: "remote-lease", lease: acquired.conflict });
        return false;
      }
      const authority = { owner: acquired.lease.owner, token: acquired.lease.token };
      this.install(conversationId, acquired.lease.kind, authority);
      this.failures.delete(conversationId);
      return true;
    } finally {
      this.acquiring.delete(conversationId);
    }
  }

  async recover(
    conversationId: ConversationId,
    kind?: ConversationLeaseRecord["kind"],
  ): Promise<boolean> {
    const local = this.local.get(conversationId);
    if (local === undefined) {
      this.fail(conversationId, { reason: "missing-local-lease" });
      return false;
    }
    if (this.acquiring.has(conversationId)) {
      this.fail(conversationId, { reason: "local-acquiring" });
      return false;
    }
    this.acquiring.add(conversationId);
    try {
      let recovered: ConversationLeaseRecoverResult;
      try {
        recovered = await this.repository.recover(
          conversationId,
          local.authority,
          kind ?? local.kind,
          this.options.ttlMs,
        );
      } catch (error) {
        this.fail(conversationId, { reason: "storage-error", error });
        return false;
      }
      if (!recovered.acquired) {
        if (recovered.reason === "missing-lease") {
          this.fail(conversationId, { reason: "missing-lease" });
          return false;
        }
        this.fail(conversationId, { reason: "remote-lease", lease: recovered.conflict });
        return false;
      }
      if (recovered.lease.token !== local.authority.token) {
        clearInterval(local.timer);
        this.install(conversationId, recovered.lease.kind, {
          owner: recovered.lease.owner,
          token: recovered.lease.token,
        });
      } else {
        local.kind = recovered.lease.kind;
      }
      this.failures.delete(conversationId);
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

  leaseFailure(conversationId?: ConversationId): ConversationLeaseFailure | undefined {
    const key = conversationId ?? this.lastFailedConversationId;
    return key === undefined ? undefined : this.failures.get(key);
  }

  private fail(conversationId: ConversationId, failure: ConversationLeaseFailure): void {
    this.failures.set(conversationId, failure);
    this.lastFailedConversationId = conversationId;
  }
}
