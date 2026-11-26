import { transitionRun } from "@duoflow/agent-core";
import {
  type AgentRun,
  AgentRunSchema,
  type ConversationId,
  type RunEvent,
  type RunEventType,
  type RunId,
} from "@duoflow/contracts";
import Dexie, { type Transaction } from "dexie";

import type { ConversationLeaseAuthority, DuoFlowDatabase } from "../../platform/storage/database";
import { RunRepository } from "../../platform/storage/repositories";
import { commitRunTransition } from "../../platform/storage/transactions";
import { createRunEvent } from "./events";
import { KeyedRunLease } from "./run-lease";

interface Subscriber {
  cursor: number;
  listener: (event: RunEvent) => void;
  replaying: boolean;
  pending: RunEvent[];
  failed: boolean;
}

export interface RunServiceOptions {
  onPublicationError?: (
    error: unknown,
    context: {
      stage: "run-event-deliver" | "run-snapshot-publish" | "run-publication-invariant";
      runId: RunId;
      eventId: RunEvent["id"];
      eventType: RunEventType;
    },
  ) => void;
}

type SnapshotSubscriber = (run: AgentRun, event: RunEvent) => void;

interface Publication {
  run: AgentRun;
  event: RunEvent;
  subscribers: Subscriber[];
  snapshots: SnapshotSubscriber[];
}

interface PublicationQueue {
  status: "pending" | "committed" | "aborted";
  publications: Publication[];
}

// Commands join the caller's transaction; awaiting one does not commit that
// outer transaction. Both observation channels publish only after its root commits.
export class RunService {
  private readonly repository: RunRepository;
  private readonly lease = new KeyedRunLease<RunId>();
  private readonly subscribers = new Map<RunId, Set<Subscriber>>();
  private readonly snapshotSubscribers = new Set<SnapshotSubscriber>();
  private readonly publicationQueues = new WeakMap<Transaction, PublicationQueue>();
  private readonly lastPublishedRuns = new Map<RunId, AgentRun>();

  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly options: RunServiceOptions = {},
  ) {
    this.repository = new RunRepository(database);
  }

  private runSerialized<T>(id: RunId, operation: () => Promise<T>): Promise<T> {
    // Inside an already-open Dexie transaction, awaiting a non-Dexie Promise (like KeyedRunLease)
    // causes IndexedDB to auto-commit the transaction early ("Transaction committed too early").
    // IndexedDB's own rw table lock already serializes concurrent transactions.
    if (this.currentRootTransaction() !== undefined) {
      return operation();
    }
    return this.lease.run(id, operation);
  }

  create(input: unknown): Promise<AgentRun> {
    const seed = AgentRunSchema.parse(input);
    return this.runSerialized(seed.id, async () => {
      const publicationQueue = this.capturePublicationQueue();
      if (await this.repository.get(seed.id)) throw new Error(`Run already exists: ${seed.id}`);
      const event = createRunEvent(seed, "created", {}, seed.createdAt);
      const created = transitionRun(seed, event);
      await commitRunTransition(this.database, created, event);
      this.publishCommitted(publicationQueue, created, event);
      return created;
    });
  }

  getRun(id: RunId): Promise<AgentRun | undefined> {
    return this.repository.get(id);
  }

  listRuns(): Promise<AgentRun[]> {
    return this.repository.list();
  }

  listRunsByConversation(conversationId: ConversationId): Promise<AgentRun[]> {
    return this.repository.listByConversation(conversationId);
  }

  deleteDraft(id: RunId): Promise<void> {
    return this.runSerialized(id, async () => {
      const current = await this.repository.get(id);
      if (!current) return;
      if (current.status !== "created")
        throw new Error("Only an unstarted Draft Run can be deleted");
      const eventIds = await this.database.runEvents.where("runId").equals(id).primaryKeys();
      await this.database.transaction(
        "rw",
        [this.database.runs, this.database.runEvents],
        async () => {
          await this.database.runEvents.bulkDelete(eventIds);
          await this.database.runs.delete(id);
        },
      );
      this.subscribers.delete(id);
      this.lastPublishedRuns.delete(id);
    });
  }

  /**
   * Broadcasts an ephemeral streaming transcript update to live snapshot subscribers without
   * persisting a runEvents row, rewriting runs, or running full AgentRunSchema validation.
   */
  async notifyTranscriptUpdated(id: RunId, payload: Record<string, unknown> = {}): Promise<void> {
    if (this.snapshotSubscribers.size === 0) return;
    const base = this.lastPublishedRuns.get(id) ?? (await this.repository.get(id));
    if (!base) return;
    const now = Date.now();
    const run: AgentRun = {
      ...base,
      updatedAt: Math.max(base.updatedAt, now),
    };
    const event = createRunEvent(run, "transcript_updated", payload, now);
    const listeners = [...this.snapshotSubscribers];
    Dexie.ignoreTransaction(() => {
      for (const listener of listeners) {
        try {
          listener(structuredClone(run), structuredClone(event));
        } catch (error) {
          this.reportPublicationError(error, "run-snapshot-publish", event);
        }
      }
    });
  }

  transition(
    id: RunId,
    type: RunEventType,
    payload: Record<string, unknown> = {},
  ): Promise<AgentRun> {
    return this.transitionWith(id, type, payload, (run) => run);
  }

  transitionWith(
    id: RunId,
    type: RunEventType,
    payload: Record<string, unknown>,
    mutate: (run: AgentRun) => AgentRun,
  ): Promise<AgentRun> {
    return this.runSerialized(id, async () => {
      const publicationQueue = this.capturePublicationQueue();
      const current = await this.repository.get(id);
      if (!current) throw new Error(`Run not found: ${id}`);
      const event = createRunEvent(current, type, payload);
      const next = AgentRunSchema.parse(mutate(transitionRun(current, event)));
      await commitRunTransition(this.database, next, event);
      this.publishCommitted(publicationQueue, next, event);
      return next;
    });
  }

  transitionWithConversationLease(
    id: RunId,
    conversationId: ConversationId,
    authority: ConversationLeaseAuthority,
    type: RunEventType,
    payload: Record<string, unknown> = {},
    mutate: (run: AgentRun) => AgentRun = (run) => run,
    now = Date.now(),
  ): Promise<AgentRun | undefined> {
    return this.runSerialized(id, async () => {
      const publicationQueue = this.capturePublicationQueue();
      const committed = await this.database.transaction(
        "rw",
        [this.database.runs, this.database.runEvents, this.database.conversationLeases],
        async () => {
          const lease = await this.database.conversationLeases.get(conversationId);
          if (
            lease?.owner !== authority.owner ||
            lease.token !== authority.token ||
            lease.expiresAt <= now
          ) {
            return undefined;
          }
          const current = await this.repository.get(id);
          if (!current) throw new Error(`Run not found: ${id}`);
          if (current.conversationId !== conversationId) {
            throw new Error("Run does not belong to the leased conversation");
          }
          const event = createRunEvent(current, type, payload);
          const next = AgentRunSchema.parse(mutate(transitionRun(current, event)));
          if (event.sequence !== next.eventSequence) {
            throw new Error("Run event does not match its snapshot");
          }
          await this.database.runEvents.add(event);
          await this.database.runs.put(next);
          return { event, run: next };
        },
      );
      if (!committed) return undefined;
      this.publishCommitted(publicationQueue, committed.run, committed.event);
      return committed.run;
    });
  }

  // Disconnect stops new acceptance; updates accepted before it still drain on commit.
  subscribeSnapshots(listener: SnapshotSubscriber): () => void {
    this.snapshotSubscribers.add(listener);
    return () => this.snapshotSubscribers.delete(listener);
  }

  // As with snapshots, disconnect does not cancel updates already accepted for delivery.
  async subscribe(
    runId: RunId,
    cursor: number,
    listener: (event: RunEvent) => void,
  ): Promise<() => void> {
    // An independent replay read could wait for the transaction awaiting subscribe.
    const transaction = this.currentRootTransaction();
    if (
      transaction?.db === this.database &&
      transaction.active &&
      transaction.mode === "readwrite"
    ) {
      throw new Error("Cannot subscribe to run replay inside a write transaction");
    }
    const subscriber: Subscriber = {
      cursor,
      listener,
      replaying: true,
      pending: [],
      failed: false,
    };
    const subscribers = this.subscribers.get(runId) ?? new Set<Subscriber>();
    subscribers.add(subscriber);
    this.subscribers.set(runId, subscribers);

    try {
      const replay = await Dexie.ignoreTransaction(() =>
        this.database.runEvents
          .where("[runId+sequence]")
          .between([runId, cursor + 1], [runId, Number.MAX_SAFE_INTEGER], true, true)
          .sortBy("sequence"),
      );
      Dexie.ignoreTransaction(() => {
        this.deliver(subscriber, replay);
        subscriber.replaying = false;
        this.deliver(
          subscriber,
          subscriber.pending.sort((left, right) => left.sequence - right.sequence),
        );
        subscriber.pending = [];
      });
      return () => this.removeSubscriber(runId, subscriber);
    } catch (error) {
      subscriber.failed = true;
      subscriber.pending.length = 0;
      this.removeSubscriber(runId, subscriber);
      throw error;
    }
  }

  private currentRootTransaction(): Transaction | undefined {
    let transaction = Dexie.currentTransaction;
    if (!transaction || transaction.db !== this.database) return undefined;
    while (transaction.parent) {
      const parent = transaction.parent;
      if (parent.db !== this.database || parent.idbtrans !== transaction.idbtrans) {
        throw new Error("Run publication transaction does not share its parent database");
      }
      transaction = parent;
    }
    return transaction;
  }

  private capturePublicationQueue(): PublicationQueue | undefined {
    const transaction = this.currentRootTransaction();
    if (!transaction) return undefined;
    if (!transaction.active) throw new Error("Cannot publish runs from an inactive transaction");
    const existing = this.publicationQueues.get(transaction);
    if (existing) return existing;
    const root = transaction;
    const queue: PublicationQueue = { status: "pending", publications: [] };
    this.publicationQueues.set(root, queue);
    // Inner scopes can complete before the caller commits. Only the root IDB
    // transaction owns publication, and its hooks must be installed before awaits.
    root.on("complete", () => {
      queue.status = "committed";
      this.publicationQueues.delete(root);
      const publications = queue.publications.splice(0);
      Dexie.ignoreTransaction(() => {
        for (const publication of publications) this.deliverPublication(publication);
      });
    });
    root.on("abort", () => {
      queue.status = "aborted";
      queue.publications.length = 0;
      this.publicationQueues.delete(root);
    });
    return queue;
  }

  private publishCommitted(
    queue: PublicationQueue | undefined,
    run: AgentRun,
    event: RunEvent,
  ): void {
    if (queue?.status === "aborted") {
      this.reportPublicationError(
        new Error("Run publication was accepted after its transaction aborted"),
        "run-publication-invariant",
        event,
      );
      return;
    }
    const clonedRun = structuredClone(run);
    this.lastPublishedRuns.set(run.id, clonedRun);
    const publication: Publication = {
      run: clonedRun,
      event: structuredClone(event),
      subscribers: [...(this.subscribers.get(run.id) ?? [])],
      snapshots: [...this.snapshotSubscribers],
    };
    if (queue?.status === "pending") queue.publications.push(publication);
    else Dexie.ignoreTransaction(() => this.deliverPublication(publication));
  }

  private deliverPublication(publication: Publication): void {
    this.publish(publication.event, publication.subscribers);
    for (const listener of publication.snapshots) {
      try {
        listener(structuredClone(publication.run), structuredClone(publication.event));
      } catch (error) {
        this.reportPublicationError(error, "run-snapshot-publish", publication.event);
      }
    }
  }

  private publish(event: RunEvent, subscribers: readonly Subscriber[]): void {
    for (const subscriber of subscribers) {
      if (subscriber.failed) continue;
      try {
        if (subscriber.replaying) subscriber.pending.push(event);
        else this.deliver(subscriber, [event]);
      } catch {
        subscriber.failed = true;
        subscriber.pending.length = 0;
        this.removeSubscriber(event.runId, subscriber);
      }
    }
  }

  private deliver(subscriber: Subscriber, events: readonly RunEvent[]): void {
    for (const event of events) {
      if (event.sequence <= subscriber.cursor) continue;
      try {
        subscriber.listener(structuredClone(event));
      } catch (error) {
        this.reportPublicationError(error, "run-event-deliver", event);
        throw error;
      }
      subscriber.cursor = event.sequence;
    }
  }

  private removeSubscriber(runId: RunId, subscriber: Subscriber): void {
    const subscribers = this.subscribers.get(runId);
    subscribers?.delete(subscriber);
    if (subscribers?.size === 0) this.subscribers.delete(runId);
  }

  private reportPublicationError(
    error: unknown,
    stage: "run-event-deliver" | "run-snapshot-publish" | "run-publication-invariant",
    event: RunEvent,
  ): void {
    const context = { stage, runId: event.runId, eventId: event.id, eventType: event.type };
    try {
      if (this.options.onPublicationError) this.options.onPublicationError(error, context);
      else console.error("[duoflow] Run publication failed", context, error);
    } catch {
      // Observers and diagnostics cannot roll back a committed run or stop the queue.
    }
  }
}
