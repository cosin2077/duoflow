import { type PageTarget, PageTargetSchema } from "@web-assist/contracts";

export interface DocumentBinding {
  tabId: number;
  frameId: number;
  documentId: string;
  url: string;
  navigationEpoch: number;
  registeredAt: number;
}

export function pageTargetFromDocument(binding: DocumentBinding): PageTarget {
  return PageTargetSchema.parse({
    tabId: binding.tabId,
    frameId: binding.frameId,
    documentId: binding.documentId,
    url: binding.url,
    navigationEpoch: binding.navigationEpoch,
  });
}

export interface ContentDocumentSender {
  tabId: number;
  frameId: number;
  chromeDocumentId?: string;
  url?: string;
}

export interface ContentDocumentRegistration {
  documentId: string;
  url: string;
}

export function registerContentDocument(
  registry: DocumentRegistry,
  sender: ContentDocumentSender,
  registration: ContentDocumentRegistration,
  registeredAt = Date.now(),
): DocumentBinding {
  return registry.registerNew({
    tabId: sender.tabId,
    frameId: sender.frameId,
    documentId: registration.documentId,
    url: sender.url ?? registration.url,
    registeredAt,
  });
}

interface DocumentWaiter {
  afterEpoch: number;
  resolve(binding: DocumentBinding): void;
  reject(error: Error): void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export class DocumentRegistry {
  private readonly bindings = new Map<string, DocumentBinding>();
  private readonly waiters = new Map<number, Set<DocumentWaiter>>();

  register(binding: DocumentBinding): void {
    this.bindings.set(this.key(binding.tabId, binding.frameId), binding);
    for (const waiter of this.waiters.get(binding.tabId) ?? []) {
      if (binding.navigationEpoch <= waiter.afterEpoch) continue;
      waiter.resolve(binding);
      this.removeWaiter(binding.tabId, waiter);
    }
  }

  registerNew(binding: Omit<DocumentBinding, "navigationEpoch">): DocumentBinding {
    const registered = { ...binding, navigationEpoch: this.currentEpoch(binding.tabId) + 1 };
    this.register(registered);
    return registered;
  }

  currentEpoch(tabId: number): number {
    let epoch = 0;
    for (const binding of this.bindings.values()) {
      if (binding.tabId === tabId) epoch = Math.max(epoch, binding.navigationEpoch);
    }
    return epoch;
  }

  get(tabId: number, frameId = 0): DocumentBinding | undefined {
    return this.bindings.get(this.key(tabId, frameId));
  }

  list(): DocumentBinding[] {
    return [...this.bindings.values()];
  }

  waitFor(tabId: number, afterEpoch: number, signal?: AbortSignal): Promise<DocumentBinding> {
    const current = this.get(tabId);
    if (current && current.navigationEpoch > afterEpoch) return Promise.resolve(current);

    return new Promise((resolve, reject) => {
      const waiter: DocumentWaiter = {
        afterEpoch,
        resolve,
        reject,
        ...(signal ? { signal } : {}),
      };
      const abort = () => {
        this.removeWaiter(tabId, waiter);
        reject(new DOMException("Document wait aborted", "AbortError"));
      };
      waiter.onAbort = abort;
      if (signal?.aborted) {
        abort();
        return;
      }
      signal?.addEventListener("abort", abort, { once: true });
      const waiters = this.waiters.get(tabId) ?? new Set<DocumentWaiter>();
      waiters.add(waiter);
      this.waiters.set(tabId, waiters);
    });
  }

  removeTab(tabId: number): void {
    for (const [key, binding] of this.bindings) {
      if (binding.tabId === tabId) this.bindings.delete(key);
    }
    for (const waiter of this.waiters.get(tabId) ?? []) {
      waiter.reject(new Error("Target tab was closed"));
      this.removeWaiter(tabId, waiter);
    }
  }

  private removeWaiter(tabId: number, waiter: DocumentWaiter): void {
    if (waiter.onAbort) waiter.signal?.removeEventListener("abort", waiter.onAbort);
    const waiters = this.waiters.get(tabId);
    waiters?.delete(waiter);
    if (waiters?.size === 0) this.waiters.delete(tabId);
  }

  private key(tabId: number, frameId: number): string {
    return `${tabId}:${frameId}`;
  }
}
