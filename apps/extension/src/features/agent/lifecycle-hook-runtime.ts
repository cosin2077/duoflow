import { PRODUCT_NAME } from "@web-assist/brand";
import { domainError } from "@web-assist/contracts";
import { z } from "zod";
import { onPortDisconnect } from "../../platform/messaging/port-disconnect";
import type { LifecycleHookRuntimePersistence } from "./lifecycle-hook-runtime-persistence";

const MAX_VALUE_BYTES = 64 * 1024;
const MAX_TOOL_ARGUMENT_BYTES = 16 * 1024;
const MAX_BINARY_FILE_ARGUMENT_BYTES = 42 * 1024 * 1024;
const MAX_FILE_STREAM_BYTES = 30 * 1024 * 1024;
const MAX_FILE_STREAM_CHUNK_BYTES = 256 * 1024;
const MAX_FILE_STREAM_CHUNKS = MAX_FILE_STREAM_BYTES / MAX_FILE_STREAM_CHUNK_BYTES;
const TOKEN_TTL_MS = 130_000;
const HOOK_STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const HOOK_STATE_MAX_VALUE_CHARS = 256 * 1024;
const HOOK_STATE_MAX_CONVERSATION_CHARS = 1024 * 1024;
const HOOK_STATE_RESERVED_NAMES = new Set(["__proto__", "prototype", "constructor"]);
export const LIFECYCLE_HOOK_RUNTIME_MESSAGE = "web-assist.lifecycle-hook.call";
export const LIFECYCLE_HOOK_STORAGE_WATCH_PORT = "web-assist.lifecycle-hook-storage-watch";
const MAX_STORAGE_WATCHES_PER_TOKEN = 128;
const MAX_BUFFERED_STORAGE_CHANGES = 256;

function containsAsciiControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && (codePoint < 0x20 || codePoint === 0x7f);
  });
}

const KeySchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine(
    (value) => !containsAsciiControlCharacters(value),
    "Storage keys cannot contain control characters",
  );
const HookCallSchema = z
  .object({
    type: z.literal(LIFECYCLE_HOOK_RUNTIME_MESSAGE),
    token: z.string().min(1).max(128),
    operation: z.enum([
      "storage.get",
      "storage.set",
      "storage.delete",
      "storage.list",
      "storage.snapshot",
      "state.save",
      "state.get",
      "state.load",
      "state.keys",
      "state.clear",
      "notify",
      "tools.call",
      "files.stage.begin",
      "files.readBytes",
      "files.stage.chunk",
      "files.stage.finish",
      "files.stage.abort",
    ]),
    input: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
const StorageWatchRequestSchema = z
  .object({
    type: z.literal("watch"),
    token: z.string().min(1).max(128),
    watcherId: z.string().min(1).max(64),
    key: KeySchema,
  })
  .strict();

export interface LifecycleHookRuntimeTarget {
  tabId: number;
  frameId: number;
  documentId: string;
  origin: string;
}

export interface LifecycleHookRuntimeStore {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

interface StorageChangeEvent<T> {
  addListener(listener: T): void;
  removeListener(listener: T): void;
}

export interface LifecycleHookRuntimeStorageChanges {
  addListener(
    listener: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
  ): void;
  removeListener(
    listener: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void,
  ): void;
}

interface LifecycleHookRuntimeWatchPort {
  name?: string;
  sender?: chrome.runtime.MessageSender;
  postMessage(message: unknown): void;
  disconnect?(): void;
  onMessage: StorageChangeEvent<(message: unknown) => void>;
  onDisconnect: StorageChangeEvent<() => void>;
}

export interface LifecycleHookRuntimeNotifications {
  create(id: string, options: chrome.notifications.NotificationOptions): Promise<string>;
}

interface Grant {
  expiresAt: number;
  hookId: string;
  hookName: string;
  revision: number;
  allowedToolNames: string[];
  stateConversationId?: string;
  parentRunId?: string;
  parentToolCallId?: string;
  target: LifecycleHookRuntimeTarget;
  controller: AbortController;
  fileStreams: Map<string, FileStreamStage>;
  readSources: Map<string, Promise<{ bytes: Uint8Array; file: Record<string, unknown> }>>;
  ready?: Promise<void>;
}

interface FileStreamStage {
  chunks: Uint8Array[];
  bytes: number;
  nextSequence: number;
  submitted?: boolean;
  complete?: { content?: Uint8Array; sha256: string };
}

const PersistedGrantSchema = z
  .object({
    token: z.string().uuid(),
    expiresAt: z.number().finite(),
    hookId: z.string().min(1),
    hookName: z.string().min(1),
    revision: z.number().int().positive(),
    allowedToolNames: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u)).max(128),
    stateConversationId: z.string().min(1).max(200).optional(),
    parentRunId: z.string().min(1).max(200).optional(),
    parentToolCallId: z.string().min(1).max(200).optional(),
    target: z
      .object({
        tabId: z.number().int().nonnegative(),
        frameId: z.number().int().nonnegative(),
        documentId: z.string().min(1).max(256),
        origin: z.string().min(1).max(2048),
      })
      .strict(),
  })
  .strict();

interface BrokerOptions {
  extensionId: string;
  iconUrl: string;
  isHookCurrent(hookId: string, revision: number, origin: string): Promise<boolean>;
  now?: () => number;
  notifications: LifecycleHookRuntimeNotifications;
  storage: LifecycleHookRuntimeStore;
  storageChanges?: LifecycleHookRuntimeStorageChanges;
  persistence?: LifecycleHookRuntimePersistence;
  readFile?(
    target: { fileRef: string },
    conversationId: string,
    origin: string,
    signal: AbortSignal,
  ): Promise<{ bytes: Uint8Array; file: Record<string, unknown> }>;
  callTool?(input: {
    hookId: string;
    revision: number;
    hookName: string;
    toolName: string;
    conversationId?: string;
    parentRunId?: string;
    parentToolCallId?: string;
    arguments: Record<string, unknown>;
    fileContent?: { content: Uint8Array; sha256: string };
    target: LifecycleHookRuntimeTarget;
    signal: AbortSignal;
  }): Promise<unknown>;
}

interface StorageWatchChange {
  watcherId: string;
  oldExists: boolean;
  newExists: boolean;
  oldValue?: unknown;
  newValue?: unknown;
  sourceToken?: string;
}

interface StorageWatchSubscription {
  token: string;
  watcherId: string;
  hookId: string;
  key: string;
  sourceToken?: string;
  initialized: boolean;
  pending: StorageWatchChange[];
  port: LifecycleHookRuntimeWatchPort;
  stop(): void;
}

type BrokerReply =
  | { ok: true; value?: unknown }
  | { ok: false; error: { code: string; message: string } };

function senderMatches(
  extensionId: string,
  sender: chrome.runtime.MessageSender,
  target: LifecycleHookRuntimeTarget,
): boolean {
  return (
    sender.id === extensionId &&
    sender.tab?.id === target.tabId &&
    sender.frameId === target.frameId &&
    sender.documentId === target.documentId &&
    sender.origin === target.origin
  );
}

function jsonValue(value: unknown): unknown {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw domainError("INVALID_MESSAGE", "Lifecycle Hook storage accepts JSON values only");
  }
  if (serialized === undefined) {
    throw domainError("INVALID_MESSAGE", "Lifecycle Hook storage accepts JSON values only");
  }
  if (new TextEncoder().encode(serialized).byteLength > MAX_VALUE_BYTES) {
    throw domainError("QUOTA_EXCEEDED", "Lifecycle Hook storage values cannot exceed 64 KiB");
  }
  return JSON.parse(serialized);
}

function storageKey(hookId: string, key: string): string {
  return `__wa_lifecycle_hook_storage_v1__:${hookId}:${key}`;
}

function storageOriginKey(hookId: string, key: string): string {
  return `__wa_lifecycle_hook_storage_origin_v1__:${hookId}:${key}`;
}

function storageOriginToken(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  return value.split(":", 1)[0];
}

interface StorageWatchSnapshot {
  exists: boolean;
  value?: unknown;
  sourceToken?: string;
}

function isStorageWatchSnapshotReply(
  value: unknown,
): value is { ok: true; value: StorageWatchSnapshot } {
  if (typeof value !== "object" || value === null || !("ok" in value) || value.ok !== true) {
    return false;
  }
  if (!("value" in value) || typeof value.value !== "object" || value.value === null) {
    return false;
  }
  return "exists" in value.value && typeof value.value.exists === "boolean";
}

function storageChangeMatchesSnapshot(
  change: StorageWatchChange,
  snapshot: StorageWatchSnapshot,
): boolean {
  if (change.newExists !== snapshot.exists) return false;
  if (!change.newExists) return true;
  try {
    return JSON.stringify(change.newValue) === JSON.stringify(snapshot.value);
  } catch {
    return false;
  }
}

function parseInput<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw domainError("INVALID_MESSAGE", "Invalid Lifecycle Hook operation input");
  }
  return parsed.data;
}

function failure(error: unknown): BrokerReply {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    "message" in error &&
    typeof error.code === "string" &&
    typeof error.message === "string"
  ) {
    return { ok: false, error: { code: error.code, message: error.message } };
  }
  return {
    ok: false,
    error: { code: "INTERNAL", message: "Lifecycle Hook runtime operation failed" },
  };
}

export class LifecycleHookRuntimeBroker {
  private readonly grants = new Map<string, Grant>();
  private readonly storageWatchers = new Set<StorageWatchSubscription>();
  private readonly now: () => number;
  private readonly handleStorageChanges = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => this.onStorageChanges(changes, areaName);

  constructor(private readonly options: BrokerOptions) {
    this.now = options.now ?? Date.now;
    options.storageChanges?.addListener(this.handleStorageChanges);
    void options.persistence?.cleanupExpired(this.now()).catch(() => undefined);
  }

  connectStorageWatch(port: LifecycleHookRuntimeWatchPort): () => void {
    if (port.name !== LIFECYCLE_HOOK_STORAGE_WATCH_PORT) {
      port.disconnect?.();
      return () => undefined;
    }

    let connected = true;
    let subscription: StorageWatchSubscription | undefined;
    const cleanup = onPortDisconnect(port, () => {
      if (!connected) return;
      connected = false;
      clearTimeout(initializationTimer);
      port.onMessage.removeListener(handleMessage);
      port.onDisconnect.removeListener(cleanup);
      if (subscription) {
        this.storageWatchers.delete(subscription);
        subscription.pending.length = 0;
      }
    });
    const initializationTimer = setTimeout(() => {
      cleanup();
      port.disconnect?.();
    }, 5_000);
    const handleMessage = (message: unknown) => {
      const parsed = StorageWatchRequestSchema.safeParse(message);
      if (!connected || subscription || !parsed.success || !port.sender) {
        cleanup();
        port.disconnect?.();
        return;
      }
      const { token, watcherId, key } = parsed.data;
      const activeCount = [...this.storageWatchers].filter((item) => item.token === token).length;
      if (activeCount >= MAX_STORAGE_WATCHES_PER_TOKEN) {
        cleanup();
        port.postMessage({
          type: "error",
          watcherId,
          message: "Lifecycle Hook storage watch limit exceeded",
        });
        port.disconnect?.();
        return;
      }

      const grant = this.grants.get(token);
      const hookId = grant?.hookId ?? "";
      const watch: StorageWatchSubscription = {
        token,
        watcherId,
        hookId,
        key,
        initialized: false,
        pending: [],
        port,
        stop: () => {
          cleanup();
          port.disconnect?.();
        },
      };
      subscription = watch;
      this.storageWatchers.add(watch);
      clearTimeout(initializationTimer);

      void this.handleMessage(
        {
          type: LIFECYCLE_HOOK_RUNTIME_MESSAGE,
          token,
          operation: "storage.snapshot",
          input: { key },
        },
        port.sender,
      )
        .then((reply) => {
          if (!connected || subscription !== watch) return;
          if (!isStorageWatchSnapshotReply(reply)) {
            port.postMessage({
              type: "error",
              watcherId,
              message:
                typeof reply === "object" &&
                reply !== null &&
                "error" in reply &&
                typeof reply.error === "object" &&
                reply.error !== null &&
                "message" in reply.error
                  ? String(reply.error.message)
                  : "Lifecycle Hook storage watch is unavailable",
            });
            cleanup();
            port.disconnect?.();
            return;
          }
          const restoredGrant = this.grants.get(token);
          if (restoredGrant) {
            watch.hookId = restoredGrant.hookId;
          } else if (!watch.hookId) {
            port.postMessage({
              type: "error",
              watcherId,
              message: "Lifecycle Hook storage watch grant is unavailable",
            });
            cleanup();
            port.disconnect?.();
            return;
          }
          const snapshot = reply.value;
          port.postMessage({ type: "snapshot", watcherId, ...snapshot });
          watch.initialized = true;
          const pending = watch.pending.splice(0);
          const lastIncluded = pending.reduce(
            (last, change, index) =>
              storageChangeMatchesSnapshot(change, snapshot) ? index : last,
            -1,
          );
          for (const change of pending.slice(lastIncluded + 1))
            this.postStorageChange(watch, change);
        })
        .catch(() => {
          if (!connected) return;
          port.postMessage({
            type: "error",
            watcherId,
            message: "Lifecycle Hook storage watch failed",
          });
          cleanup();
          port.disconnect?.();
        });
    };

    port.onMessage.addListener(handleMessage);
    return cleanup;
  }

  private onStorageChanges(
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void {
    if (areaName !== "local") return;
    for (const watch of this.storageWatchers) {
      const valueKey = storageKey(watch.hookId, watch.key);
      const originKey = storageOriginKey(watch.hookId, watch.key);
      const originChange = changes[originKey];
      if (originChange !== undefined) {
        const sourceToken = storageOriginToken(originChange.newValue);
        if (sourceToken === undefined) delete watch.sourceToken;
        else watch.sourceToken = sourceToken;
      }
      const change = changes[valueKey];
      if (change === undefined) continue;
      const item: StorageWatchChange = {
        watcherId: watch.watcherId,
        oldExists: Object.hasOwn(change, "oldValue"),
        newExists: Object.hasOwn(change, "newValue"),
        ...(Object.hasOwn(change, "oldValue") ? { oldValue: change.oldValue } : {}),
        ...(Object.hasOwn(change, "newValue") ? { newValue: change.newValue } : {}),
        ...(watch.sourceToken === undefined ? {} : { sourceToken: watch.sourceToken }),
      };
      if (!watch.initialized) {
        if (watch.pending.length >= MAX_BUFFERED_STORAGE_CHANGES) {
          watch.stop();
          continue;
        }
        watch.pending.push(item);
      } else {
        this.postStorageChange(watch, item);
      }
    }
  }

  private postStorageChange(watch: StorageWatchSubscription, change: StorageWatchChange): void {
    try {
      watch.port.postMessage({ type: "change", ...change });
    } catch {
      watch.stop();
    }
  }

  issue(input: {
    hookId: string;
    hookName?: string;
    revision: number;
    target: LifecycleHookRuntimeTarget;
    allowedToolNames?: string[];
    stateConversationId?: string;
    parentRunId?: string;
    parentToolCallId?: string;
  }): {
    token: string;
    signal: AbortSignal;
    ready: Promise<void>;
    revoke: () => void;
  } {
    const token = crypto.randomUUID();
    const controller = new AbortController();
    const grant: Grant = {
      hookId: input.hookId,
      hookName: input.hookName ?? input.hookId,
      revision: input.revision,
      allowedToolNames: [...new Set(input.allowedToolNames ?? [])],
      ...(input.parentRunId === undefined ? {} : { parentRunId: input.parentRunId }),
      ...(input.parentToolCallId === undefined ? {} : { parentToolCallId: input.parentToolCallId }),
      ...(input.stateConversationId === undefined
        ? {}
        : { stateConversationId: input.stateConversationId }),
      fileStreams: new Map(),
      readSources: new Map(),
      target: { ...input.target },
      controller,
      expiresAt: this.now() + TOKEN_TTL_MS,
    };
    if (this.options.persistence) {
      grant.ready = this.options.persistence.putGrant({
        token,
        expiresAt: grant.expiresAt,
        hookId: grant.hookId,
        hookName: grant.hookName,
        revision: grant.revision,
        allowedToolNames: grant.allowedToolNames,
        ...(grant.parentRunId === undefined ? {} : { parentRunId: grant.parentRunId }),
        ...(grant.parentToolCallId === undefined
          ? {}
          : { parentToolCallId: grant.parentToolCallId }),
        ...(grant.stateConversationId === undefined
          ? {}
          : { stateConversationId: grant.stateConversationId }),
        target: grant.target,
      });
    }
    this.grants.set(token, grant);
    return {
      token,
      signal: controller.signal,
      ready: grant.ready ?? Promise.resolve(),
      revoke: () => this.revoke(token),
    };
  }

  private readonly restoringGrants = new Map<string, Promise<Grant | undefined>>();

  private async restoreGrant(
    token: string,
    sender: chrome.runtime.MessageSender,
  ): Promise<Grant | undefined> {
    const inFlight = this.restoringGrants.get(token);
    if (inFlight) return inFlight;
    const restoration = this.restoreGrantInner(token, sender).finally(() => {
      if (this.restoringGrants.get(token) === restoration) {
        this.restoringGrants.delete(token);
      }
    });
    this.restoringGrants.set(token, restoration);
    return restoration;
  }

  private async restoreGrantInner(
    token: string,
    sender: chrome.runtime.MessageSender,
  ): Promise<Grant | undefined> {
    const record = await this.options.persistence?.getGrant(token);
    const parsed = PersistedGrantSchema.safeParse(record);
    if (!parsed.success || parsed.data.expiresAt <= this.now()) return undefined;
    const stored = parsed.data;
    if (!senderMatches(this.options.extensionId, sender, stored.target)) return undefined;
    if (!(await this.options.isHookCurrent(stored.hookId, stored.revision, stored.target.origin))) {
      await this.options.persistence?.deleteGrant(token);
      return undefined;
    }
    const grant: Grant = {
      hookId: stored.hookId,
      hookName: stored.hookName,
      revision: stored.revision,
      allowedToolNames: stored.allowedToolNames,
      ...(stored.parentRunId === undefined ? {} : { parentRunId: stored.parentRunId }),
      ...(stored.parentToolCallId === undefined
        ? {}
        : { parentToolCallId: stored.parentToolCallId }),
      ...(stored.stateConversationId === undefined
        ? {}
        : { stateConversationId: stored.stateConversationId }),
      target: stored.target,
      controller: new AbortController(),
      expiresAt: stored.expiresAt,
      fileStreams: new Map(),
      readSources: new Map(),
    };
    for (const stage of (await this.options.persistence?.listStages(token)) ?? []) {
      if (
        stage.expiresAt <= this.now() ||
        stage.status === "submitted" ||
        stage.bytes < 0 ||
        stage.bytes > MAX_FILE_STREAM_BYTES ||
        stage.nextSequence < 0 ||
        stage.nextSequence > MAX_FILE_STREAM_CHUNKS ||
        !["receiving", "complete"].includes(stage.status)
      ) {
        await this.options.persistence?.deleteStage(stage.id);
        continue;
      }
      grant.fileStreams.set(stage.id, {
        chunks: [],
        bytes: stage.bytes,
        nextSequence: stage.nextSequence,
        submitted: false,
        ...(stage.status === "complete" ? { complete: { sha256: stage.sha256 ?? "" } } : {}),
      });
    }
    const existing = this.grants.get(token);
    if (existing) return existing;
    this.grants.set(token, grant);
    return grant;
  }

  async handleMessage(
    message: unknown,
    sender: chrome.runtime.MessageSender,
  ): Promise<BrokerReply | undefined> {
    if (
      typeof message !== "object" ||
      message === null ||
      !("type" in message) ||
      message.type !== LIFECYCLE_HOOK_RUNTIME_MESSAGE
    ) {
      return undefined;
    }
    const parsed = HookCallSchema.safeParse(message);
    if (!parsed.success)
      return failure(domainError("INVALID_MESSAGE", "Invalid Lifecycle Hook request"));

    let grant = this.grants.get(parsed.data.token);
    if (grant === undefined && this.options.persistence) {
      try {
        grant = await this.restoreGrant(parsed.data.token, sender);
      } catch {
        return failure(domainError("INTERNAL", "Lifecycle Hook capability recovery failed", true));
      }
    }
    if (grant === undefined || grant.expiresAt <= this.now()) {
      if (grant !== undefined) this.revoke(parsed.data.token);
      return failure(domainError("PERMISSION_DENIED", "Lifecycle Hook capability is unavailable"));
    }
    try {
      await grant.ready;
    } catch {
      this.revoke(parsed.data.token);
      return failure(domainError("INTERNAL", "Lifecycle Hook capability persistence failed", true));
    }
    if (!senderMatches(this.options.extensionId, sender, grant.target)) {
      return failure(domainError("STALE_TARGET", "Lifecycle Hook document binding changed"));
    }
    if (!(await this.options.isHookCurrent(grant.hookId, grant.revision, grant.target.origin))) {
      this.revoke(parsed.data.token);
      return failure(domainError("PERMISSION_DENIED", "Lifecycle Hook capability was revoked"));
    }

    try {
      const input = parsed.data.input;
      switch (parsed.data.operation) {
        case "storage.get": {
          const args = parseInput(
            z.object({ key: KeySchema, fallback: z.unknown().optional() }).strict(),
            input,
          );
          const key = storageKey(grant.hookId, args.key);
          const stored = await this.options.storage.get(key);
          return { ok: true, value: key in stored ? jsonValue(stored[key]) : args.fallback };
        }
        case "storage.set": {
          const args = parseInput(z.object({ key: KeySchema, value: z.unknown() }).strict(), input);
          const key = storageKey(grant.hookId, args.key);
          const originKey = storageOriginKey(grant.hookId, args.key);
          const nextValue = jsonValue(args.value);
          await this.options.storage.set({
            [key]: nextValue,
            [originKey]: parsed.data.token,
          });
          return { ok: true, value: true };
        }
        case "storage.delete": {
          const args = parseInput(z.object({ key: KeySchema }).strict(), input);
          const key = storageKey(grant.hookId, args.key);
          const originKey = storageOriginKey(grant.hookId, args.key);
          await this.options.storage.set({ [originKey]: parsed.data.token });
          await this.options.storage.remove(key);
          return { ok: true, value: true };
        }
        case "storage.snapshot": {
          const args = parseInput(z.object({ key: KeySchema }).strict(), input);
          const key = storageKey(grant.hookId, args.key);
          const originKey = storageOriginKey(grant.hookId, args.key);
          const stored = await this.options.storage.get([key, originKey]);
          return {
            ok: true,
            value: {
              exists: key in stored,
              value: key in stored ? jsonValue(stored[key]) : undefined,
              sourceToken: storageOriginToken(stored[originKey]),
            },
          };
        }
        case "storage.list": {
          parseInput(z.object({}).strict(), input);
          const prefix = storageKey(grant.hookId, "");
          const stored = await this.options.storage.get(null);
          return {
            ok: true,
            value: Object.keys(stored)
              .filter((key) => key.startsWith(prefix))
              .map((key) => key.slice(prefix.length)),
          };
        }
        case "state.save": {
          const args = parseInput(
            z.object({ name: z.string().min(1), value: z.unknown() }).strict(),
            input,
          );
          if (!grant.stateConversationId) {
            return { ok: true, value: { ok: false, error: "无当前对话" } };
          }
          if (HOOK_STATE_RESERVED_NAMES.has(args.name)) {
            return {
              ok: true,
              value: { ok: false, error: `变量名 ${args.name} 为保留名，无法保存` },
            };
          }
          let serialized: string | undefined;
          try {
            serialized = JSON.stringify(args.value);
          } catch {
            return {
              ok: true,
              value: { ok: false, error: "值必须 JSON 可序列化（不含函数/循环引用）" },
            };
          }
          if (serialized === undefined) {
            return {
              ok: true,
              value: { ok: false, error: "值必须 JSON 可序列化（不含函数/循环引用）" },
            };
          }
          const size = serialized.length;
          if (size > HOOK_STATE_MAX_VALUE_CHARS) {
            return {
              ok: true,
              value: {
                ok: false,
                error: `值过大(${size} 字符 > ${HOOK_STATE_MAX_VALUE_CHARS} 字符)`,
              },
            };
          }
          if (!this.options.persistence) {
            throw domainError(
              "INTERNAL",
              "Lifecycle Hook conversation state storage is unavailable",
            );
          }
          const result = await this.options.persistence.saveState(
            {
              conversationId: grant.stateConversationId,
              name: args.name,
              value: JSON.parse(serialized),
              savedAt: this.now(),
              size,
            },
            HOOK_STATE_MAX_CONVERSATION_CHARS,
          );
          return { ok: true, value: result };
        }
        case "state.get":
        case "state.load": {
          const args = parseInput(z.object({ name: z.string().optional() }).strict(), input);
          const snapshot = parsed.data.operation === "state.load" && !args.name;
          if (!grant.stateConversationId) {
            return {
              ok: true,
              value:
                parsed.data.operation === "state.get"
                  ? undefined
                  : { ok: false, error: "无当前对话" },
            };
          }
          if (!this.options.persistence) {
            return {
              ok: true,
              value:
                parsed.data.operation === "state.get"
                  ? undefined
                  : snapshot
                    ? {
                        ok: false,
                        found: false,
                        keys: [],
                        values: {},
                        error: "状态存储不可用",
                      }
                    : {
                        ok: false,
                        found: false,
                        name: args.name,
                        error: "状态存储不可用",
                      },
            };
          }
          if (snapshot) {
            const records = await this.options.persistence.listState(
              grant.stateConversationId,
              this.now(),
              HOOK_STATE_TTL_MS,
            );
            const keys = records.map((record) => record.name);
            return {
              ok: true,
              value: {
                ok: true,
                found: keys.length > 0,
                keys,
                values: Object.fromEntries(records.map((record) => [record.name, record.value])),
              },
            };
          }
          if (args.name === undefined) return { ok: true, value: undefined };
          const record = await this.options.persistence.getState(
            grant.stateConversationId,
            args.name,
            this.now(),
            HOOK_STATE_TTL_MS,
          );
          if (parsed.data.operation === "state.get") {
            return { ok: true, value: record?.value };
          }
          return {
            ok: true,
            value: record
              ? { ok: true, found: true, name: args.name, value: record.value }
              : { ok: true, found: false, name: args.name },
          };
        }
        case "state.keys": {
          parseInput(z.object({}).strict(), input);
          if (!grant.stateConversationId || !this.options.persistence)
            return { ok: true, value: [] };
          const records = await this.options.persistence.listState(
            grant.stateConversationId,
            this.now(),
            HOOK_STATE_TTL_MS,
          );
          return { ok: true, value: records.map((record) => record.name) };
        }
        case "state.clear": {
          const args = parseInput(z.object({ name: z.string().optional() }).strict(), input);
          if (!grant.stateConversationId) {
            return { ok: true, value: { ok: false, error: "无当前对话" } };
          }
          if (!this.options.persistence) {
            return { ok: true, value: { ok: false, error: "状态存储不可用" } };
          }
          const cleared = await this.options.persistence.deleteState(
            grant.stateConversationId,
            args.name,
          );
          return {
            ok: true,
            value: {
              ok: true,
              cleared,
              ...(cleared === 0 || args.name == null ? {} : { name: args.name }),
            },
          };
        }
        case "notify": {
          const args = parseInput(
            z
              .object({
                title: z.string().trim().min(1).max(100).default(PRODUCT_NAME),
                text: z.string().trim().min(1).max(4_000),
              })
              .strict(),
            input,
          );
          const id = `lifecycle-hook:${crypto.randomUUID()}`;
          await this.options.notifications.create(id, {
            type: "basic",
            iconUrl: this.options.iconUrl,
            title: args.title,
            message: args.text,
          });
          return { ok: true, value: { id } };
        }
        case "files.readBytes": {
          const args = parseInput(
            z
              .object({
                fileRef: z.string().min(1).max(4096),
                offset: z.number().int().nonnegative(),
                limit: z.number().int().min(1).max(262144),
                release: z.boolean().default(false),
              })
              .strict(),
            input,
          );
          if (
            !grant.stateConversationId ||
            !grant.allowedToolNames.includes("file_system") ||
            !this.options.readFile
          )
            throw domainError("PERMISSION_DENIED", "Hook文件原件读取需要已授权会话FileSystem");
          let pending = grant.readSources.get(args.fileRef);
          if (!pending) {
            if (grant.readSources.size >= 2)
              throw domainError("QUOTA_EXCEEDED", "一次最多读取两份文件原件，请先释放已读取文件");
            pending = this.options.readFile(
              { fileRef: args.fileRef },
              grant.stateConversationId,
              grant.target.origin,
              grant.controller.signal,
            );
            grant.readSources.set(args.fileRef, pending);
          }
          let source: Awaited<typeof pending>;
          try {
            source = await pending;
            if (source.bytes.byteLength > 30 * 1024 * 1024)
              throw domainError("QUOTA_EXCEEDED", "文件原件超过30MiB");
          } catch (error) {
            if (grant.readSources.get(args.fileRef) === pending)
              grant.readSources.delete(args.fileRef);
            throw error;
          }
          if (
            grant.expiresAt <= this.now() ||
            !(await this.options.isHookCurrent(grant.hookId, grant.revision, grant.target.origin))
          ) {
            this.revoke(parsed.data.token);
            throw domainError("PERMISSION_DENIED", "原件读取期间Hook授权已失效");
          }
          grant.controller.signal.throwIfAborted();
          if (args.offset > source.bytes.byteLength)
            throw domainError("INVALID_MESSAGE", "读取offset超过文件大小");
          const bytes = source.bytes.subarray(args.offset, args.offset + args.limit);
          let binary = "";
          for (let index = 0; index < bytes.length; index += 32768)
            binary += String.fromCharCode(...bytes.subarray(index, index + 32768));
          const value = {
            base64: btoa(binary),
            offset: args.offset,
            nextOffset: args.offset + bytes.length,
            bytes: source.bytes.byteLength,
            complete: args.offset + bytes.length === source.bytes.byteLength,
            file: source.file,
          };
          if (args.release) grant.readSources.delete(args.fileRef);
          return { ok: true, value };
        }
        case "files.stage.begin": {
          const args = parseInput(
            z.object({ streamId: z.string().uuid().optional() }).strict(),
            input,
          );
          if (!grant.allowedToolNames.includes("file_system")) {
            throw domainError("PERMISSION_DENIED", "Lifecycle Hook has no FileSystem grant");
          }
          const streamId = args.streamId ?? crypto.randomUUID();
          const existing = grant.fileStreams.get(streamId);
          if (existing) {
            return {
              ok: true,
              value: { streamId, chunkBytes: MAX_FILE_STREAM_CHUNK_BYTES },
            };
          }
          if (grant.fileStreams.size > 0) {
            throw domainError(
              "INVALID_MESSAGE",
              "Lifecycle Hook already has an active FileSystem write",
            );
          }
          const stage = { chunks: [], bytes: 0, nextSequence: 0 };
          grant.fileStreams.set(streamId, stage);
          await this.options.persistence?.createStage({
            id: streamId,
            token: parsed.data.token,
            expiresAt: grant.expiresAt,
            bytes: 0,
            nextSequence: 0,
            status: "receiving",
          });
          return { ok: true, value: { streamId, chunkBytes: MAX_FILE_STREAM_CHUNK_BYTES } };
        }
        case "files.stage.chunk": {
          const args = parseInput(
            z
              .object({
                streamId: z.string().uuid(),
                sequence: z.number().int().nonnegative(),
                contentBase64: z.string().max(349_528),
              })
              .strict(),
            input,
          );
          const stage = grant.fileStreams.get(args.streamId);
          if (
            !stage ||
            stage.complete ||
            args.sequence > stage.nextSequence ||
            args.sequence >= MAX_FILE_STREAM_CHUNKS
          ) {
            throw domainError(
              "PERMISSION_DENIED",
              "Lifecycle Hook FileSystem stream is unavailable",
            );
          }
          if (
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
              args.contentBase64,
            )
          ) {
            throw domainError("INVALID_MESSAGE", "FileSystem stream chunk 不是标准 Base64");
          }
          const binary = atob(args.contentBase64);
          if (btoa(binary) !== args.contentBase64) {
            throw domainError("INVALID_MESSAGE", "FileSystem stream chunk 不是规范 Base64");
          }
          const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
          if (bytes.byteLength === 0 || bytes.byteLength > MAX_FILE_STREAM_CHUNK_BYTES) {
            throw domainError("INVALID_MESSAGE", "FileSystem stream chunk 必须为 1..256 KiB");
          }
          if (
            args.sequence === stage.nextSequence &&
            stage.bytes + bytes.byteLength > MAX_FILE_STREAM_BYTES
          ) {
            grant.fileStreams.delete(args.streamId);
            await this.options.persistence?.deleteStage(args.streamId);
            throw domainError("QUOTA_EXCEEDED", "FileSystem 单文件不能超过 30 MiB");
          }
          if (this.options.persistence) {
            const updated = await this.options.persistence.appendChunk(
              args.streamId,
              args.sequence,
              bytes,
              MAX_FILE_STREAM_BYTES,
            );
            stage.bytes = updated.bytes;
            stage.nextSequence = updated.nextSequence;
          } else {
            if (args.sequence < stage.nextSequence) {
              const previous = stage.chunks[args.sequence];
              if (
                !previous ||
                previous.byteLength !== bytes.byteLength ||
                previous.some((byte, index) => byte !== bytes[index])
              ) {
                throw domainError("INVALID_MESSAGE", "FileSystem stream 重试块与已保存内容不一致");
              }
              return { ok: true, value: { byteLength: bytes.byteLength, totalBytes: stage.bytes } };
            }
            stage.chunks.push(bytes);
            stage.bytes += bytes.byteLength;
            stage.nextSequence += 1;
          }
          return { ok: true, value: { byteLength: bytes.byteLength, totalBytes: stage.bytes } };
        }
        case "files.stage.finish": {
          const args = parseInput(z.object({ streamId: z.string().uuid() }).strict(), input);
          const stage = grant.fileStreams.get(args.streamId);
          if (!stage) {
            throw domainError(
              "PERMISSION_DENIED",
              "Lifecycle Hook FileSystem stream is unavailable",
            );
          }
          if (stage.complete) {
            return {
              ok: true,
              value: {
                streamId: args.streamId,
                byteLength: stage.bytes,
                sha256: stage.complete.sha256,
              },
            };
          }
          const content = new Uint8Array(stage.bytes);
          let offset = 0;
          const chunks = this.options.persistence
            ? await this.options.persistence.getChunks(args.streamId)
            : stage.chunks;
          if (chunks.length !== stage.nextSequence) {
            await this.options.persistence?.deleteStage(args.streamId);
            grant.fileStreams.delete(args.streamId);
            throw domainError("INTERNAL", "Lifecycle Hook FileSystem stage is incomplete", true);
          }
          for (const entry of chunks) {
            const chunk = entry instanceof Uint8Array ? entry : new Uint8Array(entry.bytes);
            content.set(chunk, offset);
            offset += chunk.byteLength;
          }
          if (offset !== stage.bytes) {
            await this.options.persistence?.deleteStage(args.streamId);
            grant.fileStreams.delete(args.streamId);
            throw domainError(
              "INTERNAL",
              "Lifecycle Hook FileSystem stage length is inconsistent",
              true,
            );
          }
          const digest = await crypto.subtle.digest("SHA-256", content);
          const sha256 = Array.from(new Uint8Array(digest), (byte) =>
            byte.toString(16).padStart(2, "0"),
          ).join("");
          stage.complete = { content, sha256 };
          stage.chunks.length = 0;
          await this.options.persistence?.updateStage({
            id: args.streamId,
            token: parsed.data.token,
            expiresAt: grant.expiresAt,
            bytes: stage.bytes,
            nextSequence: stage.nextSequence,
            status: "complete",
            sha256,
          });
          return { ok: true, value: { streamId: args.streamId, byteLength: stage.bytes, sha256 } };
        }
        case "files.stage.abort": {
          const args = parseInput(z.object({ streamId: z.string().uuid() }).strict(), input);
          if (!grant.fileStreams.get(args.streamId)?.submitted) {
            grant.fileStreams.delete(args.streamId);
            await this.options.persistence?.deleteStage(args.streamId);
          }
          return { ok: true, value: { aborted: true } };
        }
        case "tools.call": {
          const args = parseInput(
            z
              .object({
                name: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u),
                args: z.record(z.string(), z.unknown()).default({}),
              })
              .strict(),
            input,
          );
          if (!grant.allowedToolNames.includes(args.name) || !this.options.callTool) {
            return failure(
              domainError("PERMISSION_DENIED", "Lifecycle Hook has no grant for this tool"),
            );
          }
          let fileContent: { content: Uint8Array; sha256: string } | undefined;
          let fileContentStreamId: string | undefined;
          let fileContentStage: FileStreamStage | undefined;
          const toolArguments = { ...args.args };
          if (args.args.contentStreamId !== undefined) {
            if (args.name !== "file_system" || typeof args.args.contentStreamId !== "string") {
              throw domainError("INVALID_MESSAGE", "FileSystem stream 只能用于 file_system");
            }
            if (args.args.action !== "write") {
              throw domainError("INVALID_MESSAGE", "FileSystem stream 只能用于 write 操作");
            }
            const streamId = args.args.contentStreamId;
            const stage = grant.fileStreams.get(streamId);
            if (!stage?.complete || stage.submitted) {
              throw domainError("PERMISSION_DENIED", "Lifecycle Hook FileSystem stream 尚未完成");
            }
            if (
              args.args.contentStreamByteLength !== stage.bytes ||
              args.args.contentStreamSha256 !== stage.complete.sha256
            ) {
              grant.fileStreams.delete(streamId);
              throw domainError("INVALID_MESSAGE", "FileSystem stream 元数据与暂存正文不匹配");
            }
            let content = stage.complete.content;
            if (!content && this.options.persistence) {
              const chunks = await this.options.persistence.getChunks(streamId);
              content = new Uint8Array(stage.bytes);
              let offset = 0;
              for (const chunk of chunks) {
                const bytes = new Uint8Array(chunk.bytes);
                content.set(bytes, offset);
                offset += bytes.byteLength;
              }
              if (
                offset !== stage.bytes ||
                chunks.length !== stage.nextSequence ||
                (await sha256(content)) !== stage.complete.sha256
              ) {
                throw domainError(
                  "INTERNAL",
                  "Lifecycle Hook FileSystem stage integrity check failed",
                  true,
                );
              }
              stage.complete.content = content;
            }
            if (!content)
              throw domainError(
                "INTERNAL",
                "Lifecycle Hook FileSystem stage body is unavailable",
                true,
              );
            fileContent = { content, sha256: stage.complete.sha256 };
            fileContentStreamId = streamId;
            fileContentStage = stage;
            delete toolArguments.contentStreamId;
            delete toolArguments.contentStreamByteLength;
            delete toolArguments.contentStreamSha256;
          }
          let serialized: string;
          try {
            serialized = JSON.stringify(toolArguments);
          } catch {
            return failure(
              domainError("INVALID_MESSAGE", "Lifecycle Hook tool arguments are not serializable"),
            );
          }
          const binaryFileWrite =
            args.name === "file_system" &&
            args.args.action === "write" &&
            typeof args.args.contentBase64 === "string";
          const maxArgumentBytes = binaryFileWrite
            ? MAX_BINARY_FILE_ARGUMENT_BYTES
            : MAX_TOOL_ARGUMENT_BYTES;
          if (new TextEncoder().encode(serialized).byteLength > maxArgumentBytes) {
            return failure(
              domainError(
                "INVALID_MESSAGE",
                binaryFileWrite
                  ? "Lifecycle Hook FileSystem payload exceeds 42 MiB"
                  : "Lifecycle Hook tool arguments exceed 16 KiB",
              ),
            );
          }
          if (fileContentStage) {
            fileContentStage.submitted = true;
            if (fileContentStreamId && this.options.persistence) {
              await this.options.persistence.updateStage({
                id: fileContentStreamId,
                token: parsed.data.token,
                expiresAt: grant.expiresAt,
                bytes: fileContentStage.bytes,
                nextSequence: fileContentStage.nextSequence,
                status: "submitted",
                ...(fileContentStage.complete?.sha256 === undefined
                  ? {}
                  : { sha256: fileContentStage.complete.sha256 }),
              });
            }
          }
          try {
            return {
              ok: true,
              value: await this.options.callTool({
                hookId: grant.hookId,
                revision: grant.revision,
                hookName: grant.hookName,
                toolName: args.name,
                ...(grant.parentRunId === undefined ? {} : { parentRunId: grant.parentRunId }),
                ...(grant.parentToolCallId === undefined
                  ? {}
                  : { parentToolCallId: grant.parentToolCallId }),
                ...(grant.stateConversationId === undefined
                  ? {}
                  : { conversationId: grant.stateConversationId }),
                arguments: toolArguments,
                ...(fileContent === undefined ? {} : { fileContent }),
                target: grant.target,
                signal: grant.controller.signal,
              }),
            };
          } finally {
            if (fileContentStreamId) {
              grant.fileStreams.delete(fileContentStreamId);
              await this.options.persistence?.deleteStage(fileContentStreamId);
            }
          }
        }
      }
    } catch (error) {
      return failure(error);
    }
  }

  revoke(token: string): boolean {
    const grant = this.grants.get(token);
    if (!grant) {
      void this.options.persistence?.deleteGrant(token).catch(() => undefined);
      return false;
    }
    grant.controller.abort(new DOMException("Lifecycle Hook capability revoked", "AbortError"));
    grant.fileStreams.clear();
    grant.readSources.clear();
    for (const watch of this.storageWatchers) {
      if (watch.token === token) watch.stop();
    }
    void (grant.ready ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.options.persistence?.deleteGrant(token))
      .catch(() => undefined);
    return this.grants.delete(token);
  }

  revokeAll(): void {
    for (const token of this.grants.keys()) this.revoke(token);
    void this.options.persistence?.clearGrants().catch(() => undefined);
  }
}

async function sha256(content: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", content.slice().buffer as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
