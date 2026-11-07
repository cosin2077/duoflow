import {
  type DomainError,
  domainError,
  type PermissionDomain,
  type RunId,
} from "@web-assist/contracts";

export type EnhancedExecutionWorld = chrome.userScripts.ExecutionWorld;

export interface EnhancedExecutionContext {
  runId: RunId;
  site: string;
  target: {
    tabId: number;
    frameId: number;
    documentId?: string;
    chromeDocumentId?: string;
  };
  approvalGranted: boolean;
  signal?: AbortSignal;
  registerAbortConfirmation?: (confirmation: Promise<DomainError | undefined>) => void;
  beforeInject?: () => Promise<void>;
}

export class EnhancedControlPolicy {
  assertEnabled(settings: PermissionDomain): void {
    if (!settings.enabled || settings.acknowledgedAt === undefined) {
      throw domainError("PERMISSION_DENIED", "Enhanced Page Control is not enabled");
    }
  }

  assertWorldAllowed(world: EnhancedExecutionWorld, context: EnhancedExecutionContext): void {
    if (world === "MAIN" && !context.approvalGranted) {
      throw domainError("APPROVAL_REQUIRED", "MAIN world execution requires run-scoped approval");
    }
  }

  sitePattern(site: string): string {
    try {
      const url = new URL(site);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error("unsupported protocol");
      return `${url.origin}/*`;
    } catch {
      throw domainError("UNSUPPORTED_PAGE", "User scripts require an HTTP(S) page");
    }
  }
}
