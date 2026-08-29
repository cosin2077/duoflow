import { domainError } from "@web-assist/contracts";

import type { DocumentRegistry } from "../supervisor/document-registry";

export function authorizePageRuntimePlugin(
  params: { documentId: string },
  sender: { tabId?: number; frameId?: number },
  documents: DocumentRegistry,
  capabilities: { enhancedControl: boolean; runJs: boolean; pageRuntimePlugins: boolean },
): { origin: string; tabId: number; frameId: number; documentId: string } {
  if (!capabilities.enhancedControl || !capabilities.runJs) {
    throw domainError(
      "PERMISSION_DENIED",
      "页面 Runtime Plugin 需要启用 Enhanced Page Control 与 run_js",
    );
  }
  if (!capabilities.pageRuntimePlugins) {
    throw domainError("PERMISSION_DENIED", "页面 Runtime Plugin 需要用户独立授权");
  }
  if (sender.tabId === undefined) {
    throw domainError("PERMISSION_DENIED", "页面 Runtime Plugin 缺少标签页身份");
  }
  const binding = documents.get(sender.tabId, sender.frameId ?? 0);
  if (binding === undefined || binding.documentId !== params.documentId) {
    throw domainError("STALE_TARGET", "页面 Runtime Plugin 的文档身份已失效");
  }
  return {
    origin: new URL(binding.url).origin,
    tabId: binding.tabId,
    frameId: binding.frameId,
    documentId: binding.documentId,
  };
}
