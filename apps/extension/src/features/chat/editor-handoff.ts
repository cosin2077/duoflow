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
  /** Which surfaces currently keep this conversation open (R7/P3 sync-viewer chip). */
  presence?(conversationId: ConversationId, surfaces: EditorSurface[]): void;
  /** The owner went away, so the remaining surface types again without a manual handoff. */
  released?(conversationId: ConversationId): void;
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
  /** Whether the peer currently shows that conversation (presence means "showing", not "selected"). */
  private readonly showing = new Map<string, boolean>();
  private readonly selectionVersions = new Map<string, object>();
  private readonly queues = new Map<ConversationId, Promise<void>>();
  private readonly arrivals = new Set<() => void>();
  private readonly reservations = new Map<string, string>();
  private readonly recoveries = new Map<ConversationId, EditorOwner | undefined>();
  /** Conversations with an in-flight transfer; a disconnect there is commit reconciliation. */
  private readonly transfers = new Set<ConversationId>();
  /** A transfer already settled this conversation's owner; a disconnect queued during it must
   *  not delete the owner that transfer committed or restored. Only set when such a release is
   *  actually queued — an unrelated failure must leave later releases working. */
  private readonly reconciled = new Set<ConversationId>();
  /** Disconnect releases queued while a transfer held the conversation. */
  private readonly queuedReleases = new Set<ConversationId>();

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
    this.publishPresence();
    return () => {
      if (this.peers.get(peer.id) === peer) {
        const conversationId = this.selections.get(peer.id);
        this.peers.delete(peer.id);
        this.selections.delete(peer.id);
        this.showing.delete(peer.id);
        this.selectionVersions.delete(peer.id);
        // R7/P3: ownership must not outlive the surface that holds it. Closing the page panel,
        // its tab or the side panel releases the conversation so the other surface types again.
        if (conversationId !== undefined) void this.releaseIfOwnerLeft(conversationId);
        this.publishPresence(conversationId);
      }
    };
  }

  deselect(peerId: string): void {
    const conversationId = this.selections.get(peerId);
    this.selections.delete(peerId);
    this.showing.delete(peerId);
    this.selectionVersions.delete(peerId);
    this.publishPresence(conversationId);
  }

  /**
   * R7/P3: the surface stopped showing the conversation (page panel closed, another view
   * opened). If it held the editor, drop it so the other surface types again.
   */
  release(peerId: string, conversationId: ConversationId): Promise<void> {
    const peer = this.peers.get(peerId);
    if (!peer) return Promise.resolve();
    this.showing.set(peerId, false);
    return this.serialize(conversationId, async () => {
      const owner = await this.dependencies.owners.get(conversationId).catch(() => undefined);
      if (owner && matches(peer, owner)) {
        await this.dependencies.owners.delete(conversationId);
        this.publishReleased(conversationId);
      }
      this.publishPresence(conversationId);
    });
  }

  /** A closed tab is a released editor even if its port teardown is delayed. */
  releaseTab(tabId: number): void {
    for (const conversationId of new Set(this.selections.values()))
      void this.releaseIfOwnerLeft(conversationId, tabId).catch(() => undefined);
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
    return this.serialize(conversation.conversationId, async () => {
      await this.recoverOwnership(conversation.conversationId);
      checkSelection();
      let owner = await this.dependencies.owners.get(conversation.conversationId);
      checkSelection();
      const previous = this.selections.get(peerId);
      this.selections.set(peerId, conversation.conversationId);
      // Presence means "this surface is showing the conversation right now", which for both
      // surfaces is exactly the caller's intent-to-edit flag.
      this.showing.set(peerId, editing);
      this.publishPresence(conversation.conversationId);
      if (previous !== undefined && previous !== conversation.conversationId)
        this.publishPresence(previous);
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
    return this.serialize(conversation.conversationId, async () => {
      await this.recoverOwnership(conversation.conversationId);
      this.checkConnected(requester);
      this.transfers.add(conversation.conversationId);
      this.reconciled.delete(conversation.conversationId);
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
        const source =
          (previous
            ? [...this.peers.values()].find((peer) => matches(peer, previous))
            : undefined) ?? requester;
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
        // A disconnect queued during the commit will run after this compensation. The owner it
        // may now see is the one the compensation restored, so it must not delete it. Only arm
        // the skip when such a release is really queued — arming it unconditionally would leave
        // a sticky owner that never releases on a later, unrelated disconnect.
        if (this.queuedReleases.delete(conversation.conversationId))
          this.reconciled.add(conversation.conversationId);
        for (const peer of prepared) {
          try {
            peer.cancel(transferId);
          } catch {
            /* A closed UI has no editor to restore. */
          }
        }
        throw error;
      } finally {
        this.transfers.delete(conversation.conversationId);
        // A committed transfer leaves no compensation to protect: the queued release (if any)
        // runs next and is judged against the owner this transfer actually wrote.
        this.queuedReleases.delete(conversation.conversationId);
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
    this.publishPresence(owner.conversationId);
  }

  /** Surfaces still connected and showing this conversation; feeds the sync-viewer chip. */
  private publishPresence(conversationId?: ConversationId): void {
    const ids =
      conversationId === undefined ? new Set(this.selections.values()) : new Set([conversationId]);
    for (const id of ids) {
      const surfaces = [
        ...new Set(
          [...this.peers.values()]
            .filter((peer) => this.selections.get(peer.id) === id && this.showing.get(peer.id))
            .map((peer) => peer.surface),
        ),
      ];
      for (const peer of this.peers.values()) {
        if (this.selections.get(peer.id) !== id) continue;
        try {
          peer.presence?.(id, surfaces);
        } catch {
          /* A closed UI re-reads presence on reconnect. */
        }
      }
    }
  }

  private publishReleased(conversationId: ConversationId): void {
    for (const peer of this.peers.values()) {
      if (this.selections.get(peer.id) !== conversationId) continue;
      try {
        peer.released?.(conversationId);
      } catch {
        /* A closed UI re-reads the stored owner on reconnect. */
      }
    }
  }

  /**
   * Drops an owner whose surface is no longer connected. Runs inside the conversation queue so
   * a concurrent transfer cannot have its freshly committed owner deleted underneath it.
   */
  private releaseIfOwnerLeft(conversationId: ConversationId, closedTabId?: number): Promise<void> {
    // Mark queued releases at schedule time: the serialized body only runs after the in-flight
    // transfer finished, but the transfer needs to know a disconnect is waiting behind it.
    if (this.transfers.has(conversationId)) this.queuedReleases.add(conversationId);
    return this.serialize(conversationId, async () => {
      // An in-flight transfer owns this conversation's lifecycle; its own compensation decides
      // the final owner, so a mid-transfer disconnect must not delete it here.
      if (this.transfers.has(conversationId)) {
        this.queuedReleases.add(conversationId);
        return;
      }
      // A failed transfer already restored the previous owner; skip this one queued release.
      if (this.reconciled.delete(conversationId)) return;
      const owner = await this.dependencies.owners.get(conversationId).catch(() => undefined);
      if (!owner) return;
      const stillHere = [...this.peers.values()].some((peer) => matches(peer, owner));
      const closedWithTab =
        closedTabId !== undefined && owner.surface === "page" && owner.tabId === closedTabId;
      if (stillHere && !closedWithTab) return;
      await this.dependencies.owners.delete(conversationId);
      this.publishPresence(conversationId);
      this.publishReleased(conversationId);
    });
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
