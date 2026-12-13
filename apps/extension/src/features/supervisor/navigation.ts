import { RunTransitionError } from "@duoflow/agent-core";
import { type AgentRun, AgentRunSchema, type RunId } from "@duoflow/contracts";
import { selectCanonicalRunsByConversation } from "../agent/canonical-run";

import {
  type DocumentBinding,
  type DocumentRegistry,
  type HistoryDocumentRegistration,
  registerHistoryDocument,
} from "./document-registry";
import { KeyedRunLease } from "./run-lease";
import type { AgentSupervisor } from "./supervisor";

export interface TabsAdapter {
  update(tabId: number, properties: { url: string }): Promise<void>;
  create(properties: { url: string; active: boolean }): Promise<{ id?: number | undefined }>;
  goBack(tabId: number): Promise<void>;
}

export interface RemoteNavigationRecovery {
  prepareNavigation(runId: RunId, url?: string): Promise<void>;
  resumeNavigation(
    runId: RunId,
    binding: Pick<DocumentBinding, "tabId" | "documentId" | "chromeDocumentId" | "url">,
  ): Promise<boolean>;
}

export class ChromeTabsAdapter implements TabsAdapter {
  async update(tabId: number, properties: { url: string }): Promise<void> {
    await chrome.tabs.update(tabId, properties);
  }

  async create(properties: { url: string; active: boolean }): Promise<{ id?: number | undefined }> {
    return chrome.tabs.create(properties);
  }

  async goBack(tabId: number): Promise<void> {
    await chrome.tabs.goBack(tabId);
  }
}

export class NavigationService {
  private readonly documentBindings = new KeyedRunLease<RunId>();

  constructor(
    private readonly supervisor: AgentSupervisor,
    private readonly documents: DocumentRegistry,
    private readonly tabs: TabsAdapter = new ChromeTabsAdapter(),
    private readonly remote?: RemoteNavigationRecovery,
  ) {}

  async navigateRun(runId: RunId, url: string): Promise<AgentRun> {
    const run = await this.requireRun(runId);
    if (!run.target) throw new Error("Run has no target tab");
    const destination = new URL(url);
    if (!["http:", "https:"].includes(destination.protocol)) {
      throw new Error("Navigation only supports HTTP(S) URLs");
    }
    await this.remote?.prepareNavigation(runId, destination.href);
    const epoch = this.documents.currentEpoch(run.target.tabId);
    const waiting = await this.supervisor.transitionWith(
      runId,
      "document_waiting",
      { tabId: run.target.tabId, navigationEpoch: epoch, stage: "navigation_prepare" },
      (next) =>
        AgentRunSchema.parse({
          ...next,
          target: {
            tabId: run.target?.tabId,
            frameId: 0,
            ...(run.target?.windowId === undefined ? {} : { windowId: run.target.windowId }),
            url,
            navigationEpoch: epoch,
          },
        }),
    );
    await this.tabs.update(run.target.tabId, { url });
    return waiting;
  }

  async openRunTab(runId: RunId, url: string): Promise<AgentRun> {
    const existing = await this.supervisor.getRun(runId);
    let openActive = true;
    if (
      existing?.target?.tabId !== undefined &&
      typeof chrome !== "undefined" &&
      chrome.tabs?.get
    ) {
      try {
        const currentTab = await chrome.tabs.get(existing.target.tabId);
        if (currentTab.active === false) openActive = false;
      } catch {
        // Keep active: true if the prior tab is gone.
      }
    }
    await this.supervisor.transition(runId, "document_waiting", {
      url,
      openTab: true,
      stage: "navigation_prepare",
    });
    const tab = await this.tabs.create({ url, active: openActive });
    if (tab.id === undefined) throw new Error("Chrome did not return the created tab ID");
    const epoch = this.documents.currentEpoch(tab.id);
    return this.supervisor.transitionWith(runId, "tab_opened", { tabId: tab.id }, (next) =>
      AgentRunSchema.parse({
        ...next,
        target: { tabId: tab.id, frameId: 0, url, navigationEpoch: epoch },
      }),
    );
  }

  async goBack(runId: RunId): Promise<AgentRun> {
    const run = await this.requireRun(runId);
    if (!run.target) throw new Error("Run has no target tab");
    await this.remote?.prepareNavigation(runId);
    const epoch = this.documents.currentEpoch(run.target.tabId);
    const waiting = await this.supervisor.transitionWith(
      runId,
      "document_waiting",
      {
        tabId: run.target.tabId,
        navigationEpoch: epoch,
        history: "back",
        stage: "navigation_prepare",
      },
      (next) =>
        AgentRunSchema.parse({
          ...next,
          target: {
            tabId: run.target?.tabId,
            frameId: 0,
            ...(run.target?.windowId === undefined ? {} : { windowId: run.target.windowId }),
            url: run.target?.url,
            navigationEpoch: epoch,
          },
        }),
    );
    await this.tabs.goBack(run.target.tabId);
    return waiting;
  }

  async waitForDocument(runId: RunId, signal?: AbortSignal): Promise<DocumentBinding> {
    const run = await this.requireRun(runId);
    if (!run.target) throw new Error("Run is not waiting for a target document");
    const tabId = run.target.tabId;
    const frameId = run.target.frameId ?? 0;
    try {
      const binding = await this.documents.waitFor(
        tabId,
        run.target.navigationEpoch ?? 0,
        signal,
        frameId,
      );
      const current = await this.requireRun(runId);
      if (current.status === "waiting_document") await this.rebindRunTarget(runId, binding);
      return binding;
    } catch (error) {
      // If waiting for the replacement document fails/times out while the run is still
      // waiting_document without a documentId, restore the tab's latest registered document
      // so the subsequent tool_committed transition satisfies AgentRunSchema and returns
      // the navigation error to the model instead of crashing the run.
      const current = await this.supervisor.getRun(runId).catch(() => undefined);
      if (current?.status === "waiting_document" && !current.target?.documentId) {
        const fallback = this.documents.get(tabId, frameId);
        if (fallback) {
          const restoredTarget = {
            tabId: fallback.tabId,
            frameId: fallback.frameId,
            documentId: fallback.documentId,
            ...(fallback.chromeDocumentId === undefined
              ? {}
              : { chromeDocumentId: fallback.chromeDocumentId }),
            url: fallback.url,
            navigationEpoch: fallback.navigationEpoch,
          };
          await this.supervisor
            .transitionWith(
              runId,
              "document_bound",
              {
                documentId: fallback.documentId,
                navigationEpoch: fallback.navigationEpoch,
                target: restoredTarget,
                recoveredFromWaitFailure: true,
              },
              (next) =>
                AgentRunSchema.parse({
                  ...next,
                  target: restoredTarget,
                }),
            )
            .catch(() => undefined);
        }
      }
      throw error;
    }
  }

  async rebindRunTarget(runId: RunId, binding: DocumentBinding): Promise<AgentRun | undefined> {
    return this.documentBindings.run(runId, async () => {
      // The tool waiter and content registration can observe the same pending
      // navigation. Recheck after taking ownership rather than binding it twice.
      const current = await this.requireRun(runId);
      const pendingTarget = current.target;
      if (
        current.status !== "waiting_document" ||
        !pendingTarget ||
        pendingTarget.tabId !== binding.tabId ||
        (pendingTarget.frameId ?? 0) !== binding.frameId ||
        (pendingTarget.navigationEpoch ?? 0) >= binding.navigationEpoch
      )
        return undefined;
      const target = {
        tabId: binding.tabId,
        frameId: binding.frameId,
        documentId: binding.documentId,
        ...(binding.chromeDocumentId === undefined
          ? {}
          : { chromeDocumentId: binding.chromeDocumentId }),
        url: binding.url,
        navigationEpoch: binding.navigationEpoch,
      };
      let rebound: AgentRun;
      try {
        rebound = await this.supervisor.transitionWith(
          runId,
          "document_bound",
          { documentId: binding.documentId, navigationEpoch: binding.navigationEpoch, target },
          (next) =>
            AgentRunSchema.parse({
              ...next,
              target,
            }),
        );
      } catch (error) {
        // A stop can win the supervisor lease after the navigation snapshot read.
        if (
          error instanceof RunTransitionError &&
          (await this.requireRun(runId)).status !== "waiting_document"
        )
          return undefined;
        throw error;
      }
      if (this.remote && !(await this.remote.resumeNavigation(runId, binding))) {
        throw new Error("Remote Agent execution could not resume in the new document");
      }
      return rebound;
    });
  }

  async rebindActiveDocument(binding: DocumentBinding): Promise<void> {
    const statuses = new Set(["created", "running", "waiting_model", "waiting_tool", "uncertain"]);
    const runs = [
      ...selectCanonicalRunsByConversation(await this.supervisor.listRuns()).values(),
    ].filter(
      (run) =>
        statuses.has(run.status) &&
        run.target?.tabId === binding.tabId &&
        run.target.frameId === binding.frameId &&
        (run.target.documentId !== binding.documentId ||
          run.target.url !== binding.url ||
          (run.target.navigationEpoch ?? 0) < binding.navigationEpoch),
    );
    for (const run of runs) {
      const target = {
        ...run.target,
        tabId: binding.tabId,
        frameId: binding.frameId,
        documentId: binding.documentId,
        ...(binding.chromeDocumentId === undefined
          ? {}
          : { chromeDocumentId: binding.chromeDocumentId }),
        url: binding.url,
        navigationEpoch: binding.navigationEpoch,
      };
      try {
        await this.supervisor.transitionWith(
          run.id,
          "document_rebound",
          { target, source: "content-registration" },
          (next) => AgentRunSchema.parse({ ...next, target }),
        );
        await this.remote?.resumeNavigation(run.id, binding);
      } catch (error) {
        if (error instanceof RunTransitionError) continue;
        throw error;
      }
    }
  }

  async rebindHistoryDocument(
    registration: HistoryDocumentRegistration,
    recoverDocument: () => Promise<DocumentBinding | undefined>,
  ): Promise<{ binding: DocumentBinding; waitingRuns: AgentRun[] } | undefined> {
    let binding = registerHistoryDocument(this.documents, registration);
    if (
      binding === undefined &&
      this.documents.get(registration.tabId, registration.frameId) === undefined
    ) {
      await recoverDocument();
      binding = registerHistoryDocument(this.documents, registration);
    }
    if (binding === undefined) return undefined;
    const waitingRuns = await this.rebindWaitingDocument(binding);
    await this.rebindActiveDocument(binding);
    return { binding, waitingRuns };
  }

  async rebindWaitingDocument(binding: DocumentBinding): Promise<AgentRun[]> {
    const runs = [
      ...selectCanonicalRunsByConversation(await this.supervisor.listRuns()).values(),
    ].filter(
      (run) =>
        run.status === "waiting_document" &&
        run.target?.tabId === binding.tabId &&
        run.target.frameId === binding.frameId &&
        (run.target.navigationEpoch ?? 0) < binding.navigationEpoch,
    );
    const rebound = await Promise.all(runs.map((run) => this.rebindRunTarget(run.id, binding)));
    return rebound.filter((run): run is AgentRun => run !== undefined);
  }

  private async requireRun(runId: RunId): Promise<AgentRun> {
    const run = await this.supervisor.getRun(runId);
    if (!run) throw new Error(`Run not found: ${runId}`);
    return run;
  }
}
