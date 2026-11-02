import { domainError, type PageProvidedTool, PageProvidedToolSchema } from "@web-assist/contracts";

import type { RegisteredTool, ToolExecutionResult } from "../tools/registry";
import { pageToolDefinition } from "./manifest";
import { type PageScopeLease, PageScopeRevocations } from "./page-scope-lease";

export interface DynamicExtensionIdentity {
  origin: string;
  tabId: number;
  frameId: number;
  documentId: string;
}

export interface DynamicExtensionExecution {
  identity: DynamicExtensionIdentity;
  name: string;
  arguments: Record<string, unknown>;
  signal: AbortSignal;
}

export type DynamicExtensionExecutor = (
  request: DynamicExtensionExecution,
) => Promise<ToolExecutionResult>;

interface Registration {
  identity: DynamicExtensionIdentity;
  controller: AbortController;
}

export interface RejectedPageTool {
  name: string;
  reason: "reserved" | "duplicate";
}

function identityKey(identity: DynamicExtensionIdentity): string {
  return `${identity.origin}\u0000${identity.tabId}\u0000${identity.frameId}\u0000${identity.documentId}`;
}

function sameIdentity(
  identity: DynamicExtensionIdentity,
  target: NonNullable<Parameters<RegisteredTool["execute"]>[1]["target"]>,
): boolean {
  let origin = "";
  try {
    if (target.url === undefined) return false;
    origin = new URL(target.url).origin;
  } catch {
    return false;
  }
  return (
    identity.origin === origin &&
    identity.tabId === target.tabId &&
    identity.frameId === target.frameId &&
    identity.documentId === target.documentId
  );
}

export class DynamicExtensionGateway {
  private readonly registrations = new Map<string, Registration>();
  private readonly revocations = new PageScopeRevocations();
  private readonly rejected = new Map<string, RejectedPageTool[]>();

  captureRegistrationLease(identity: DynamicExtensionIdentity): PageScopeLease {
    return this.revocations.capture(identity);
  }

  async register(
    identity: DynamicExtensionIdentity,
    lease: PageScopeLease,
    input: PageProvidedTool[],
    reservedNames: ReadonlySet<string>,
    execute: DynamicExtensionExecutor,
  ): Promise<RegisteredTool[]> {
    this.assertLease(identity, lease);
    for (const registration of [...this.registrations.values()]) {
      if (
        registration.identity.tabId === identity.tabId &&
        registration.identity.frameId === identity.frameId
      ) {
        this.remove(registration.identity);
      }
    }
    this.remove(identity);
    this.assertLease(identity, lease);
    const registration = { identity: { ...identity }, controller: new AbortController() };
    this.registrations.set(identityKey(identity), registration);
    this.revocations.pruneDocuments(identity.tabId, identity.frameId, identity.documentId);
    const seen = new Set(reservedNames);
    const tools: RegisteredTool[] = [];
    const rejected: RejectedPageTool[] = [];
    for (const raw of input) {
      const tool = PageProvidedToolSchema.parse(raw);
      if (seen.has(tool.name)) {
        // Reported instead of silently skipped: the page previously had no way to
        // learn that one of its declared tools never made it to the agent.
        rejected.push({
          name: tool.name,
          reason: reservedNames.has(tool.name) ? "reserved" : "duplicate",
        });
        continue;
      }
      seen.add(tool.name);
      tools.push({
        definition: pageToolDefinition(tool),
        execute: async (call, context) => {
          const current = this.registrations.get(identityKey(identity));
          if (current !== registration || context.target === undefined) {
            throw domainError("STALE_TARGET", "页面扩展所绑定的文档已失效");
          }
          if (!sameIdentity(identity, context.target)) {
            throw domainError(
              context.target.documentId === identity.documentId
                ? "PERMISSION_DENIED"
                : "STALE_TARGET",
              "页面扩展调用身份不匹配",
            );
          }
          const signal = context.signal
            ? AbortSignal.any([context.signal, registration.controller.signal, lease.signal])
            : AbortSignal.any([registration.controller.signal, lease.signal]);
          signal.throwIfAborted();
          const execution = execute({
            identity,
            name: tool.name,
            arguments: call.arguments,
            signal,
          });
          void execution.catch(() => undefined);
          let onAbort: (() => void) | undefined;
          const aborted = new Promise<never>((_resolve, reject) => {
            onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
            signal.addEventListener("abort", onAbort, { once: true });
            if (signal.aborted) onAbort();
          });
          try {
            return await Promise.race([execution, aborted]);
          } finally {
            if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
          }
        },
      });
    }
    if (rejected.length > 0) this.rejected.set(identityKey(identity), rejected);
    else this.rejected.delete(identityKey(identity));
    return tools;
  }

  /**
   * Tools a page declared but never received, because the name is reserved or
   * already taken. Exposed so the caller can report the shortfall instead of
   * silently returning a shorter tool list than the page declared.
   */
  rejectedTools(identity: DynamicExtensionIdentity): readonly RejectedPageTool[] {
    return this.rejected.get(identityKey(identity)) ?? [];
  }

  unregister(identity: DynamicExtensionIdentity): boolean {
    this.revocations.revoke(identity);
    return this.remove(identity);
  }

  private remove(identity: DynamicExtensionIdentity): boolean {
    const key = identityKey(identity);
    const registration = this.registrations.get(key);
    if (!registration) return false;
    this.registrations.delete(key);
    this.rejected.delete(key);
    registration.controller.abort(new DOMException("Page extension unregistered", "AbortError"));
    return true;
  }

  unregisterTab(tabId: number): number {
    this.revocations.revoke({ tabId });
    const identities = [...this.registrations.values()]
      .map(({ identity }) => identity)
      .filter((identity) => identity.tabId === tabId);
    for (const identity of identities) this.remove(identity);
    return identities.length;
  }

  unregisterAll(): number {
    this.revocations.revoke({});
    const identities = [...this.registrations.values()].map(({ identity }) => identity);
    for (const identity of identities) this.remove(identity);
    return identities.length;
  }

  private assertLease(identity: DynamicExtensionIdentity, lease: PageScopeLease): void {
    if (!this.revocations.isCurrent(identity, lease)) {
      throw domainError("PERMISSION_DENIED", "页面扩展授权已撤销");
    }
  }
}
