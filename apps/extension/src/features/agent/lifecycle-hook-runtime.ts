import { domainError } from "@web-assist/contracts";
import { z } from "zod";

const MAX_VALUE_BYTES = 64 * 1024;
const TOKEN_TTL_MS = 130_000;
export const LIFECYCLE_HOOK_RUNTIME_MESSAGE = "web-assist.lifecycle-hook.call";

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
    operation: z.enum(["storage.get", "storage.set", "storage.delete", "storage.list", "notify"]),
    input: z.record(z.string(), z.unknown()).default({}),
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

export interface LifecycleHookRuntimeNotifications {
  create(id: string, options: chrome.notifications.NotificationOptions): Promise<string>;
}

interface Grant {
  expiresAt: number;
  hookId: string;
  revision: number;
  target: LifecycleHookRuntimeTarget;
}

interface BrokerOptions {
  extensionId: string;
  iconUrl: string;
  isHookCurrent(hookId: string, revision: number, origin: string): Promise<boolean>;
  now?: () => number;
  notifications: LifecycleHookRuntimeNotifications;
  storage: LifecycleHookRuntimeStore;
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
  private readonly now: () => number;

  constructor(private readonly options: BrokerOptions) {
    this.now = options.now ?? Date.now;
  }

  issue(input: { hookId: string; revision: number; target: LifecycleHookRuntimeTarget }): {
    token: string;
    revoke: () => void;
  } {
    const token = crypto.randomUUID();
    this.grants.set(token, {
      hookId: input.hookId,
      revision: input.revision,
      target: { ...input.target },
      expiresAt: this.now() + TOKEN_TTL_MS,
    });
    return { token, revoke: () => this.revoke(token) };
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

    const grant = this.grants.get(parsed.data.token);
    if (grant === undefined || grant.expiresAt <= this.now()) {
      if (grant !== undefined) this.revoke(parsed.data.token);
      return failure(domainError("PERMISSION_DENIED", "Lifecycle Hook capability is unavailable"));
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
          await this.options.storage.set({
            [storageKey(grant.hookId, args.key)]: jsonValue(args.value),
          });
          return { ok: true, value: true };
        }
        case "storage.delete": {
          const args = parseInput(z.object({ key: KeySchema }).strict(), input);
          await this.options.storage.remove(storageKey(grant.hookId, args.key));
          return { ok: true, value: true };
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
        case "notify": {
          const args = parseInput(
            z
              .object({
                title: z.string().trim().min(1).max(100).default("Web Assist"),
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
      }
    } catch (error) {
      return failure(error);
    }
  }

  revoke(token: string): boolean {
    return this.grants.delete(token);
  }

  revokeAll(): void {
    this.grants.clear();
  }
}
