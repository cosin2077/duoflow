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

const SEQUENCE_KEY_PREFIX = "runtime-events:sequence:";
const DEFAULT_RETAINED_EVENTS_PER_SCOPE = 1_000;

export interface RuntimeEventBusOptions {
  /** 每个 scope 保留的最近事件条数；超过上限后按 sequence 裁剪最旧的行。 */
  retainPerScope?: number;
}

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

  private readonly retainPerScope: number;

  constructor(
    private readonly database: WebAssistDatabase,
    private readonly now: () => number = Date.now,
    options: RuntimeEventBusOptions = {},
  ) {
    this.retainPerScope = options.retainPerScope ?? DEFAULT_RETAINED_EVENTS_PER_SCOPE;
  }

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
      this.database.globalState,
      async () => {
        const duplicate = await this.database.runtimeEvents.get(id);
        if (duplicate !== undefined) {
          return { event: RuntimeEventEnvelopeSchema.parse(duplicate), duplicate: true };
        }
        const sequence = await this.allocateSequence(key);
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
          sequence,
          createdAt: this.now(),
        });
        await this.database.runtimeEvents.add(event);
        await this.trimScope(key, sequence);
        return { event, duplicate: false };
      },
    );
    if (!committed.duplicate) {
      const listeners = [...(this.listeners.get(type) ?? [])];
      await Promise.all(listeners.map((listener) => listener(committed.event)));
    }
    return committed.event;
  }

  private async allocateSequence(key: string): Promise<number> {
    const sequenceKey = `${SEQUENCE_KEY_PREFIX}${key}`;
    const counter = await this.database.globalState.get(sequenceKey);
    const committed =
      typeof counter?.value === "number" &&
      Number.isSafeInteger(counter.value) &&
      counter.value >= 0
        ? counter.value
        : undefined;
    // 旧版本只写事件行、没有计数器：读一次索引尾部把计数器播种，避免 sequence 回退。
    const seeded =
      committed ??
      (
        await this.database.runtimeEvents
          .where("[scopeKey+sequence]")
          .between([key, 0], [key, Number.MAX_SAFE_INTEGER])
          .last()
      )?.sequence ??
      0;
    const next = seeded + 1;
    await this.database.globalState.put({ key: sequenceKey, value: next, updatedAt: this.now() });
    return next;
  }

  private async trimScope(key: string, sequence: number): Promise<void> {
    const cutoff = sequence - this.retainPerScope;
    if (cutoff <= 0) return;
    await this.database.runtimeEvents
      .where("[scopeKey+sequence]")
      .between([key, 0], [key, cutoff], true, true)
      .delete();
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
