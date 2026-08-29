import { transitionRun } from "@web-assist/agent-core";
import {
  type AgentRun,
  AgentRunSchema,
  type RunEvent,
  type RunEventType,
  type RunId,
} from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";
import { RunRepository } from "../../platform/storage/repositories";
import { commitRunTransition } from "../../platform/storage/transactions";
import { createRunEvent } from "./events";
import { KeyedRunLease } from "./run-lease";

interface Subscriber {
  cursor: number;
  listener: (event: RunEvent) => void;
  replaying: boolean;
  pending: RunEvent[];
}

export class RunService {
  private readonly repository: RunRepository;
  private readonly lease = new KeyedRunLease<RunId>();
  private readonly subscribers = new Map<RunId, Set<Subscriber>>();
  private readonly snapshotSubscribers = new Set<(run: AgentRun, event: RunEvent) => void>();

  constructor(private readonly database: WebAssistDatabase) {
    this.repository = new RunRepository(database);
  }

  create(input: unknown): Promise<AgentRun> {
    const seed = AgentRunSchema.parse(input);
    return this.lease.run(seed.id, async () => {
      if (await this.repository.get(seed.id)) throw new Error(`Run already exists: ${seed.id}`);
      const event = createRunEvent(seed, "created", {}, seed.createdAt);
      const created = transitionRun(seed, event);
      await commitRunTransition(this.database, created, event);
      this.publish(event);
      for (const listener of this.snapshotSubscribers) listener(created, event);
      return created;
    });
  }

  getRun(id: RunId): Promise<AgentRun | undefined> {
    return this.repository.get(id);
  }

  listRuns(): Promise<AgentRun[]> {
    return this.repository.list();
  }

  deleteDraft(id: RunId): Promise<void> {
    return this.lease.run(id, async () => {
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
    return this.lease.run(id, async () => {
      const current = await this.repository.get(id);
      if (!current) throw new Error(`Run not found: ${id}`);
      const event = createRunEvent(current, type, payload);
      const next = AgentRunSchema.parse(mutate(transitionRun(current, event)));
      await commitRunTransition(this.database, next, event);
      this.publish(event);
      for (const listener of this.snapshotSubscribers) listener(next, event);
      return next;
    });
  }

  subscribeSnapshots(listener: (run: AgentRun, event: RunEvent) => void): () => void {
    this.snapshotSubscribers.add(listener);
    return () => this.snapshotSubscribers.delete(listener);
  }

  async subscribe(
    runId: RunId,
    cursor: number,
    listener: (event: RunEvent) => void,
  ): Promise<() => void> {
    const subscriber: Subscriber = { cursor, listener, replaying: true, pending: [] };
    const subscribers = this.subscribers.get(runId) ?? new Set<Subscriber>();
    subscribers.add(subscriber);
    this.subscribers.set(runId, subscribers);

    const replay = await this.database.runEvents
      .where("[runId+sequence]")
      .between([runId, cursor + 1], [runId, Number.MAX_SAFE_INTEGER], true, true)
      .sortBy("sequence");
    this.deliver(subscriber, replay);
    subscriber.replaying = false;
    this.deliver(
      subscriber,
      subscriber.pending.sort((left, right) => left.sequence - right.sequence),
    );
    subscriber.pending = [];

    return () => {
      subscribers.delete(subscriber);
      if (subscribers.size === 0) this.subscribers.delete(runId);
    };
  }

  private publish(event: RunEvent): void {
    for (const subscriber of this.subscribers.get(event.runId) ?? []) {
      if (subscriber.replaying) subscriber.pending.push(event);
      else this.deliver(subscriber, [event]);
    }
  }

  private deliver(subscriber: Subscriber, events: readonly RunEvent[]): void {
    for (const event of events) {
      if (event.sequence <= subscriber.cursor) continue;
      subscriber.listener(event);
      subscriber.cursor = event.sequence;
    }
  }
}
