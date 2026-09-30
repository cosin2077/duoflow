import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";

export interface PageSiteToolRegistrationResult {
  ok: boolean;
  registered: string[];
  errors: string[];
  approvalRequired?: boolean;
  pending?: boolean;
  capabilityHash?: string;
}

interface DevToolsNode {
  nodeId: number;
  shadowRoots?: DevToolsNode[];
}

export async function registerPageSiteToolsWithApproval(
  page: Page,
  registration: Record<string, unknown>,
): Promise<PageSiteToolRegistrationResult> {
  const started = await page.evaluate((input) => {
    const target = window as Window & {
      webAssistBridge?: { registerTools(input: unknown): PageSiteToolRegistrationResult };
      __webAssistPageToolRegistration?: PageSiteToolRegistrationResult;
    };
    const bridge = target.webAssistBridge;
    if (!bridge) throw new Error("webAssistBridge is not installed");

    const result = bridge.registerTools(input);
    target.__webAssistPageToolRegistration = result;
    if (result.pending && result.capabilityHash) {
      const expectedHash = result.capabilityHash;
      const onComplete = (event: Event) => {
        const detail = (
          event as CustomEvent<{
            registrationHash: string;
            result: PageSiteToolRegistrationResult;
          }>
        ).detail;
        if (detail?.registrationHash !== expectedHash) return;
        target.__webAssistPageToolRegistration = detail.result;
        target.removeEventListener("web-assist-page-tools-registered", onComplete);
      };
      target.addEventListener("web-assist-page-tools-registered", onComplete);
    }
    return result;
  }, registration);

  if (!started.ok && started.pending) {
    const approvalHost = page.locator('[data-web-assist-hook-approval][data-state="pending"]');
    await expect(approvalHost).toBeAttached();
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("DOM.enable");
      const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
      const { nodeId: hostId } = await cdp.send("DOM.querySelector", {
        nodeId: root.nodeId,
        selector: '[data-web-assist-hook-approval][data-state="pending"]',
      });
      if (hostId === undefined) throw new Error("Site tool approval UI is not attached");
      const { node } = (await cdp.send("DOM.describeNode", {
        nodeId: hostId,
        depth: -1,
        pierce: true,
      })) as { node: DevToolsNode };
      const shadowRoot = node.shadowRoots?.find((candidate) => candidate.nodeId > 0);
      if (shadowRoot === undefined) throw new Error("Site tool approval shadow root is missing");
      const { nodeId: buttonId } = await cdp.send("DOM.querySelector", {
        nodeId: shadowRoot.nodeId,
        selector: ".wa-hook-approval-actions button.is-primary",
      });
      if (buttonId === undefined) throw new Error("Site tool approval button is missing");
      const { model } = (await cdp.send("DOM.getBoxModel", { nodeId: buttonId })) as {
        model: { content: number[] };
      };
      const coordinates = model.content;
      if (coordinates.length !== 8) throw new Error("Site tool approval button has no box");
      const coordinate = (index: number) => {
        const value = coordinates[index];
        if (typeof value !== "number" || !Number.isFinite(value)) {
          throw new Error("Site tool approval button has invalid coordinates");
        }
        return value;
      };
      const x = (coordinate(0) + coordinate(2) + coordinate(4) + coordinate(6)) / 4;
      const y = (coordinate(1) + coordinate(3) + coordinate(5) + coordinate(7)) / 4;
      await page.mouse.click(x, y);
    } finally {
      await cdp.detach();
    }
  }
  if (!started.ok && !started.pending) {
    throw new Error(started.errors.join("; ") || "Page site tool registration failed");
  }

  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as Window & { __webAssistPageToolRegistration?: PageSiteToolRegistrationResult })
            .__webAssistPageToolRegistration,
      ),
    )
    .toMatchObject({ ok: true });
  return page.evaluate(() => {
    const target = window as Window & {
      __webAssistPageToolRegistration?: PageSiteToolRegistrationResult;
    };
    const result = target.__webAssistPageToolRegistration;
    delete target.__webAssistPageToolRegistration;
    if (!result) throw new Error("Page site tool registration result is missing");
    return result;
  });
}
