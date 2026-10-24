import type { AgentRun, ConversationId } from "@web-assist/contracts";

export type EditorSurface = "page" | "sidepanel";

export interface EditorLocation {
  surface: EditorSurface;
  windowId: number;
  tabId: number;
}

export interface HandoffConversation {
  runId: AgentRun["id"];
  conversationId: ConversationId;
  tabId: number;
  windowId: number;
}

export interface EditorOwner extends EditorLocation {
  conversationId: ConversationId;
  transferId: string;
}

export interface EditorOwnerStore {
  get(conversationId: ConversationId): Promise<EditorOwner | undefined>;
  set(owner: EditorOwner): Promise<void>;
  delete(conversationId: ConversationId): Promise<void>;
}

export interface EditorPeer {
  id: string;
  surface: EditorSurface;
  windowId: number;
  tabId?: number;
  prepare(
    transferId: string,
    phase: "outgoing" | "incoming",
    conversation: HandoffConversation,
    expectedRevision?: number,
  ): Promise<number>;
  ownerChanged(owner: EditorOwner): void;
  cancel(transferId: string): void;
}

function matches(peer: EditorPeer, location: EditorLocation): boolean {
  return (
    peer.surface === location.surface &&
    peer.windowId === location.windowId &&
    (peer.surface === "sidepanel" || peer.tabId === location.tabId)
  );
}

/** Coordinates UI readiness; execution and persisted drafts stay in their existing services. */
export class EditorHandoffService {
  private readonly peers = new Map<string, EditorPeer>();
  private readonly selections = new Map<string, ConversationId>();
  private readonly selectionVersions = new Map<string, object>();
  private readonly queues = new Map<ConversationId, Promise<void>>();
  private readonly arrivals = new Set<() => void>();
  private readonly reservations = new Map<string, string>();
  private readonly recoveries = new Map<ConversationId, EditorOwner | undefined>();

  constructor(
    private readonly dependencies: {
      owners: EditorOwnerStore;
      conversation(runId: AgentRun["id"], fallbackWindowId?: number): Promise<HandoffConversation>;
      draftRevision(conversationId: ConversationId): Promise<number>;
      timeoutMs?: number;
    },
  ) {}

  connect(peer: EditorPeer): () => void {
    this.peers.set(peer.id, peer);
    for (const notify of this.arrivals) notify();
    return () => {
      if (this.peers.get(peer.id) === peer) {
        this.peers.delete(peer.id);
        this.selections.delete(peer.id);
        this.selectionVersions.delete(peer.id);
      }
    };
  }

  deselect(peerId: string): void {
    this.selections.delete(peerId);
    this.selectionVersions.delete(peerId);
  }

  async select(
    peerId: string,
    runId: AgentRun["id"],
    editing: boolean,
  ): Promise<EditorOwner | undefined> {
    const peer = this.requirePeer(peerId);
    const version = {};
    this.selectionVersions.set(peerId, version);
    const checkSelection = () => {
      this.checkConnected(peer);
      if (this.selectionVersions.get(peerId) !== version) throw new Error("界面选择已变更");
    };
    const conversation = await this.dependencies.conversation(runId, peer.windowId);
    checkSelection();
    this.checkPageTarget(peer, conversation);
    this.selections.set(peerId, conversation.conversationId);
    return this.serialize(conversation.conversationId, async () => {
      await this.recoverOwnership(conversation.conversationId);
      checkSelection();
      let owner = await this.dependencies.owners.get(conversation.conversationId);
      checkSelection();
      if (!owner && editing) {
        owner = this.makeOwner(peer, conversation);
        await this.dependencies.owners.set(owner);
        try {
          checkSelection();
        } catch (error) {
          this.recoveries.set(conversation.conversationId, undefined);
          await this.recoverOwnership(conversation.conversationId);
          throw error;
        }
        this.publish(owner);
      }
      return owner;
    });
  }

  async transfer(
    peerId: string,
    runId: AgentRun["id"],
    target: EditorSurface,
  ): Promise<EditorOwner> {
    const requester = this.requirePeer(peerId);
    const conversation = await this.dependencies.conversation(runId);
    this.checkConnected(requester);
    this.checkPageTarget(requester, conversation);
    this.selections.set(peerId, conversation.conversationId);
    return this.serialize(conversation.conversationId, async () => {
      await this.recoverOwnership(conversation.conversationId);
      this.checkConnected(requester);
      const transferId = crypto.randomUUID();
      const prepared = new Set<EditorPeer>();
      const reserved = new Set<string>();
      const reserve = (peer: EditorPeer) => {
        if (this.reservations.has(peer.id) && this.reservations.get(peer.id) !== transferId)
          throw new Error("这个界面正在交接另一会话，请稍后重试");
        this.reservations.set(peer.id, transferId);
        reserved.add(peer.id);
      };
      try {
        const destination = await this.waitForPeer({
          surface: target,
          windowId: target === "page" ? conversation.windowId : requester.windowId,
          tabId: conversation.tabId,
        });
        reserve(destination);
        const previous = await this.dependencies.owners.get(conversation.conversationId);
        const source = previous
          ? [...this.peers.values()].find((peer) => matches(peer, previous))
          : requester;
        let revision = await this.dependencies.draftRevision(conversation.conversationId);
        if (source) {
          reserve(source);
          prepared.add(source);
          revision = await this.withTimeout(source.prepare(transferId, "outgoing", conversation));
        }
        prepared.add(destination);
        const received = await this.withTimeout(
          destination.prepare(transferId, "incoming", conversation, revision),
        );
        this.selections.set(destination.id, conversation.conversationId);
        if (
          received < revision ||
          received !== (await this.dependencies.draftRevision(conversation.conversationId))
        )
          throw new Error("草稿在交接时发生变化，请重试");
        this.checkConnected(requester);
        this.checkConnected(destination);
        const owner = { ...this.makeOwner(destination, conversation), transferId };
        // Commit ownership before publishing or replying. A lost reply is
        // reconciled from this session record after a worker/port reconnect.
        await this.dependencies.owners.set(owner);
        try {
          this.checkConnected(requester);
          this.checkConnected(destination);
        } catch (error) {
          // A UI that disappeared while storage was pending never accepted
          // the commit. Restore durable ownership before cancelling the views.
          this.recoveries.set(conversation.conversationId, previous);
          await this.recoverOwnership(conversation.conversationId);
          throw error;
        }
        this.selections.set(destination.id, conversation.conversationId);
        this.publish(owner, prepared);
        return owner;
      } catch (error) {
        for (const peer of prepared) {
          try {
            peer.cancel(transferId);
          } catch {
            /* A closed UI has no editor to restore. */
          }
        }
        throw error;
      } finally {
        for (const id of reserved)
          if (this.reservations.get(id) === transferId) this.reservations.delete(id);
      }
    });
  }

  private makeOwner(peer: EditorPeer, conversation: HandoffConversation): EditorOwner {
    return {
      surface: peer.surface,
      windowId: peer.windowId,
      tabId: conversation.tabId,
      conversationId: conversation.conversationId,
      transferId: crypto.randomUUID(),
    };
  }

  private checkPageTarget(peer: EditorPeer, conversation: HandoffConversation): void {
    if (
      peer.surface === "page" &&
      (peer.tabId !== conversation.tabId || peer.windowId !== conversation.windowId)
    )
      throw new Error("只能交接当前网页的会话");
  }

  private requirePeer(id: string): EditorPeer {
    const peer = this.peers.get(id);
    if (!peer) throw new Error("界面连接已断开，请重试");
    return peer;
  }

  private checkConnected(peer: EditorPeer): void {
    if (this.peers.get(peer.id) !== peer) throw new Error("界面连接已断开，请重试");
  }

  /** Runs inside the conversation queue; a failed rollback is never a committed owner. */
  private async recoverOwnership(conversationId: ConversationId): Promise<void> {
    if (!this.recoveries.has(conversationId)) return;
    const previous = this.recoveries.get(conversationId);
    if (previous) await this.dependencies.owners.set(previous);
    else await this.dependencies.owners.delete(conversationId);
    this.recoveries.delete(conversationId);
  }

  private publish(owner: EditorOwner, participants: Iterable<EditorPeer> = []): void {
    const involved = new Set([...participants].map((peer) => peer.id));
    for (const peer of this.peers.values()) {
      if (this.selections.get(peer.id) !== owner.conversationId && !involved.has(peer.id)) continue;
      try {
        peer.ownerChanged(owner);
      } catch {
        /* Reconnect reads the committed owner. */
      }
    }
  }

  private waitForPeer(location: EditorLocation): Promise<EditorPeer> {
    const find = () => [...this.peers.values()].find((peer) => matches(peer, location));
    const current = find();
    if (current) return Promise.resolve(current);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.arrivals.delete(check);
        reject(new Error("目标界面尚未准备好，请重试"));
      }, this.dependencies.timeoutMs ?? 10_000);
      const check = () => {
        const peer = find();
        if (!peer) return;
        clearTimeout(timeout);
        this.arrivals.delete(check);
        resolve(peer);
      };
      this.arrivals.add(check);
    });
  }

  private withTimeout<T>(operation: Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("交接超时，原草稿仍然保留")),
        this.dependencies.timeoutMs ?? 10_000,
      );
      operation.then(
        (value) => {
          clearTimeout(timeout);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timeout);
          reject(error);
        },
      );
    });
  }

  private serialize<T>(id: ConversationId, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(id, settled);
    void settled.then(() => {
      if (this.queues.get(id) === settled) this.queues.delete(id);
    });
    return result;
  }
}
