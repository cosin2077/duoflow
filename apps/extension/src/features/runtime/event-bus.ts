import {
  type RuntimeEventEnvelope,
  RuntimeEventEnvelopeSchema,
  type RuntimeEventScope,
  RuntimeEventScopeSchema,
  type RuntimeLifecycleEventType,
  RuntimeLifecycleEventTypeSchema,
} from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";

export interface RuntimeEventEmitOptions {
  source: string;
  scope: RuntimeEventScope;
  correlationId?: string;
}

export interface RuntimeEventReplayFilter {
  scope: RuntimeEventScope;
  afterSequence?: number;
  type?: RuntimeLifecycleEventType;
}

type RuntimeEventListener = (event: RuntimeEventEnvelope) => void | Promise<void>;

function scopeKey(scopeInput: RuntimeEventScope): string {
  const scope = RuntimeEventScopeSchema.parse(scopeInput);
  return Object.entries(scope)
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join("&");
}

function assertPayloadScope(payload: Record<string, unknown>, scope: RuntimeEventScope): void {
  for (const key of ["conversationId", "runId", "tabId"] as const) {
    if (payload[key] !== undefined && scope[key] !== undefined && payload[key] !== scope[key]) {
      throw new Error(`Runtime event payload ${key} scope conflicts with the envelope`);
    }
  }
}

function eventId(type: RuntimeLifecycleEventType, correlationId?: string): string {
  if (correlationId !== undefined) return `${type}:${correlationId}`;
  return `runtime-event-${crypto.randomUUID()}`;
}

export class RuntimeEventBus {
  private readonly listeners = new Map<RuntimeLifecycleEventType, Set<RuntimeEventListener>>();

  constructor(
    private readonly database: WebAssistDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  subscribe(typeInput: RuntimeLifecycleEventType, listener: RuntimeEventListener): () => void {
    const type = RuntimeLifecycleEventTypeSchema.parse(typeInput);
    const listeners = this.listeners.get(type) ?? new Set<RuntimeEventListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(type);
    };
  }

  async emit(
    typeInput: RuntimeLifecycleEventType,
    payloadInput: Record<string, unknown>,
    optionsInput: RuntimeEventEmitOptions,
  ): Promise<RuntimeEventEnvelope> {
    const type = RuntimeLifecycleEventTypeSchema.parse(typeInput);
    const scope = RuntimeEventScopeSchema.parse(optionsInput.scope);
    const payload = RuntimeEventEnvelopeSchema.shape.payload.parse(payloadInput);
    assertPayloadScope(payload, scope);
    const key = scopeKey(scope);
    const id = eventId(type, optionsInput.correlationId);
    const committed = await this.database.transaction(
      "rw",
      this.database.runtimeEvents,
      async () => {
        const duplicate = await this.database.runtimeEvents.get(id);
        if (duplicate !== undefined) {
          return { event: RuntimeEventEnvelopeSchema.parse(duplicate), duplicate: true };
        }
        const last = await this.database.runtimeEvents
          .where("scopeKey")
          .equals(key)
          .sortBy("sequence");
        const event = RuntimeEventEnvelopeSchema.parse({
          id,
          type,
          payload,
          source: optionsInput.source,
          scope,
          scopeKey: key,
          ...(optionsInput.correlationId === undefined
            ? {}
            : { correlationId: optionsInput.correlationId }),
          sequence: (last.at(-1)?.sequence ?? 0) + 1,
          createdAt: this.now(),
        });
        await this.database.runtimeEvents.add(event);
        return { event, duplicate: false };
      },
    );
    if (!committed.duplicate) {
      const listeners = [...(this.listeners.get(type) ?? [])];
      await Promise.all(listeners.map((listener) => listener(committed.event)));
    }
    return committed.event;
  }

  async replay(filterInput: RuntimeEventReplayFilter): Promise<RuntimeEventEnvelope[]> {
    const scope = RuntimeEventScopeSchema.parse(filterInput.scope);
    const type =
      filterInput.type === undefined
        ? undefined
        : RuntimeLifecycleEventTypeSchema.parse(filterInput.type);
    const afterSequence = filterInput.afterSequence ?? 0;
    const events = await this.database.runtimeEvents
      .where("scopeKey")
      .equals(scopeKey(scope))
      .sortBy("sequence");
    return events
      .map((event) => RuntimeEventEnvelopeSchema.parse(event))
      .filter(
        (event) => event.sequence > afterSequence && (type === undefined || event.type === type),
      );
  }
}
