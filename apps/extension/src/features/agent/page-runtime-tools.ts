import {
  domainError,
  type PageProvidedTool,
  PageProvidedToolSchema,
  type PageTarget,
} from "@web-assist/contracts";

import type { DynamicExtensionGateway } from "../extensions/gateway";
import type { PageScopeLease } from "../extensions/page-scope-lease";
import type { RegisteredTool } from "../tools/registry";

export type PageRuntimeToolExecutor = (
  target: PageTarget,
  name: string,
  arguments_: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<{ observation: string }>;

export async function createPageRuntimeTools(
  gateway: DynamicExtensionGateway,
  target: PageTarget & { documentId: string; url: string },
  lease: PageScopeLease,
  input: PageProvidedTool[] | PromiseLike<unknown>,
  reservedNames: ReadonlySet<string>,
  execute: PageRuntimeToolExecutor,
): Promise<RegisteredTool[]> {
  let rejectRevoked: (() => void) | undefined;
  const revoked = new Promise<never>((_resolve, reject) => {
    rejectRevoked = () => reject(domainError("PERMISSION_DENIED", "页面扩展授权已撤销"));
    lease.signal.addEventListener("abort", rejectRevoked, { once: true });
    if (lease.signal.aborted) rejectRevoked();
  });
  let value: unknown;
  try {
    value = await Promise.race([Promise.resolve(input), revoked]);
  } finally {
    if (rejectRevoked !== undefined) {
      lease.signal.removeEventListener("abort", rejectRevoked);
    }
  }
  const tools = PageProvidedToolSchema.array().max(64).parse(value);
  const identity = {
    origin: new URL(target.url).origin,
    tabId: target.tabId,
    frameId: target.frameId,
    documentId: target.documentId,
  };
  const registered = await gateway.register(
    identity,
    lease,
    tools,
    reservedNames,
    ({ name, arguments: arguments_, signal }) => execute(target, name, arguments_, signal),
  );
  // The page learns about dropped names only through this report; a silent
  // shortfall used to look like a page that declared fewer tools.
  const rejected = gateway.rejectedTools(identity);
  if (rejected.length > 0) {
    console.warn("[web-assist] 页面扩展工具未注册", {
      origin: identity.origin,
      documentId: identity.documentId,
      rejected,
    });
  }
  return registered;
}
