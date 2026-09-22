import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPageAutomationManager, type PageAutomationRule } from "./page-automation";

function createStorage(initial: unknown[] = []) {
  let value = initial;
  const saves: Array<{ value: PageAutomationRule[]; deletedIds?: string[] }> = [];
  return {
    load: () => value,
    save: (next: PageAutomationRule[], options?: { deletedIds?: string[] }) => {
      value = next;
      saves.push({ value: next, ...options });
      return true;
    },
    saves: () => saves,
  };
}

function rule(overrides: Record<string, unknown> = {}) {
  return {
    name: "remove ads",
    scope: { origins: ["http://localhost:3000"], paths: ["/*"] },
    triggers: ["dom_ready"],
    match: { selectors: [".ad"] },
    action: { type: "remove" },
    ...overrides,
  };
}

describe("page automation manager", () => {
  beforeEach(() => {
    document.documentElement.innerHTML = "<head></head><body></body>";
    history.replaceState({}, "", "/fixture");
  });

  it("runs a confirmed remove rule on dom_ready", async () => {
    document.body.innerHTML = '<div class="ad">ad</div><main>keep</main>';
    const manager = createPageAutomationManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
    });
    await expect(manager.start()).resolves.toMatchObject({ ok: true });
    const created = await manager.manage({ action: "create", rule: rule() }, { confirmed: true });
    expect(created).toMatchObject({ ok: true, initialExecution: { changed: 1, matched: 1 } });
    const results = await manager.handleLifecycle({ type: "dom_ready", documentId: "doc-1" });
    expect(results[0]).toMatchObject({ changed: 0, matched: 0 });
    expect(document.querySelector(".ad")).toBeNull();
  });

  it("hides without clobbering inline style and protects Web Assist nodes", async () => {
    document.body.innerHTML =
      '<div class="ad" style="color:red">ad</div><div data-web-assist-root class="ad">ui</div>';
    const manager = createPageAutomationManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
    });
    await manager.start();
    const created = (await manager.manage(
      { action: "create", rule: rule({ action: { type: "hide" } }) },
      { confirmed: true },
    )) as { initialExecution: unknown };
    expect(created.initialExecution).toMatchObject({ changed: 1, skippedProtected: 1 });
    expect(document.querySelector(".ad")?.getAttribute("style")).toBe("color:red");
    expect(document.querySelector(".ad")?.classList.contains("wa-page-auto-hidden")).toBe(true);
  });

  it("processes asynchronously inserted nodes and enforces revision checks", async () => {
    const storage = createStorage();
    const manager = createPageAutomationManager({
      document,
      window,
      storage,
      documentId: "doc-1",
      observeMutations: false,
    });
    await manager.start();
    const created = (await manager.manage(
      { action: "create", rule: { ...rule(), triggers: ["elements_available"] } },
      { confirmed: true },
    )) as { rule: PageAutomationRule };
    document.body.innerHTML = '<div class="ad">ad</div>';
    const [result] = await manager.handleLifecycle({
      type: "elements_available",
      documentId: "doc-1",
      addedRoots: [document.body],
    });
    expect(result?.changed).toBe(1);
    await expect(
      manager.manage(
        { action: "disable", id: created.rule.id, expectedRevision: 1 },
        { confirmed: true },
      ),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      manager.manage(
        { action: "enable", id: created.rule.id, expectedRevision: 1 },
        { confirmed: true },
      ),
    ).resolves.toMatchObject({ code: "revision_conflict" });
  });

  it("propagates deletion identity and reloads rules written by another tab", async () => {
    const storage = createStorage();
    const manager = createPageAutomationManager({
      document,
      window,
      storage,
      documentId: "doc-1",
      observeMutations: false,
    });
    await manager.start();
    const created = (await manager.manage(
      { action: "create", rule: rule() },
      { confirmed: true },
    )) as { rule: PageAutomationRule };
    await manager.manage({ action: "delete", id: created.rule.id }, { confirmed: true });
    expect(storage.saves().at(-1)).toMatchObject({ deletedIds: [created.rule.id], value: [] });

    const external = { ...rule(), id: "rule_external" };
    storage.saves().length = 0;
    const writer = createPageAutomationManager({
      document,
      window,
      storage,
      documentId: "doc-writer",
      observeMutations: false,
    });
    await writer.start();
    await writer.manage({ action: "create", rule: external }, { confirmed: true });
    await expect(manager.reload()).resolves.toMatchObject({ ok: true, count: 1 });
    expect(manager.list()).toEqual([expect.objectContaining({ id: "rule_external" })]);
  });

  it("does not mutate on test and honors oncePerDocument", async () => {
    document.body.innerHTML = '<div class="ad">ad</div>';
    const manager = createPageAutomationManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
    });
    await manager.start();
    const created = (await manager.manage(
      { action: "create", rule: rule({ options: { oncePerDocument: true } }) },
      { confirmed: true },
    )) as { rule: PageAutomationRule };
    document.body.innerHTML = '<div class="ad">ad</div>';
    await expect(
      manager.manage({ action: "test", rule: rule({ options: { oncePerDocument: true } }) }),
    ).resolves.toMatchObject({
      result: {
        changed: 0,
        matched: 1,
        selectorPreviews: [{ selector: ".ad", matched: 1, samples: [{ tag: "div" }] }],
      },
    });
    expect(document.querySelector(".ad")).not.toBeNull();
    await manager.handleLifecycle({ type: "dom_ready", documentId: "doc-1" });
    await expect(manager.manage({ action: "run_now", id: created.rule.id })).resolves.toMatchObject(
      { result: { skipped: "once_per_document" } },
    );
  });

  it("updates a saved rule with a partial declaration and uses a bounded tree walk", async () => {
    document.body.innerHTML = '<div class="ad">ad</div><div class="ad">more</div>';
    const manager = createPageAutomationManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
    });
    await manager.start();
    const created = (await manager.manage(
      { action: "create", rule: rule() },
      { confirmed: true },
    )) as { rule: PageAutomationRule };
    document.body.innerHTML = '<div class="ad">ad</div><div class="ad">more</div>';
    const updated = await manager.manage(
      {
        action: "update",
        id: created.rule.id,
        rule: { name: "updated" },
        expectedRevision: created.rule.revision,
      },
      { confirmed: true },
    );
    const querySelectorAll = document.documentElement.querySelectorAll;
    document.documentElement.querySelectorAll = () => {
      throw new Error("bounded scan must not use querySelectorAll");
    };
    expect(updated).toMatchObject({ ok: true, rule: { name: "updated", revision: 2 } });
    const [result] = await manager.handleLifecycle({ type: "dom_ready", documentId: "doc-1" });
    document.documentElement.querySelectorAll = querySelectorAll;
    expect(result).toMatchObject({ matched: 2, changed: 2, truncated: false });
  });

  it("uses host timestamps for creation and preserves creation time on update", async () => {
    let clock = 100;
    const manager = createPageAutomationManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
      now: () => clock,
    });
    await manager.start();
    const created = (await manager.manage(
      { action: "create", rule: rule({ createdAt: 1, updatedAt: 2 }) },
      { confirmed: true },
    )) as { rule: PageAutomationRule };
    expect(created.rule.createdAt).toBe(100);
    expect(created.rule.updatedAt).toBe(100);
    clock = 200;
    const updated = (await manager.manage(
      {
        action: "update",
        id: created.rule.id,
        rule: rule({ name: "updated", createdAt: 1, updatedAt: 2 }),
        expectedRevision: created.rule.revision,
      },
      { confirmed: true },
    )) as { rule: PageAutomationRule };
    expect(updated.rule.createdAt).toBe(100);
    expect(updated.rule.updatedAt).toBe(200);
  });

  it("does not restore future persisted timestamps", async () => {
    const manager = createPageAutomationManager({
      document,
      window,
      storage: createStorage([
        {
          ...rule({ id: "future_rule", createdAt: 9_999, updatedAt: 9_999 }),
          revision: 4,
        },
      ]),
      documentId: "doc-1",
      now: () => 100,
    });
    await expect(manager.start()).resolves.toMatchObject({ ok: true });
    const [loaded] = manager.list();
    expect(loaded?.createdAt).toBe(100);
    expect(loaded?.updatedAt).toBe(100);
  });

  it("rejects an invalid lifecycle URL without advancing navigation state", async () => {
    const manager = createPageAutomationManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
    });
    await manager.start();
    await manager.manage({ action: "create", rule: rule() }, { confirmed: true });

    await expect(
      manager.handleLifecycle({
        type: "spa_navigation",
        url: "not a valid URL",
        documentId: "doc-1",
      }),
    ).resolves.toEqual([{ ok: false, code: "invalid_event", error: "生命周期 URL 无效" }]);
    expect(manager.identity().navigationId).toBe(0);
  });

  it("rejects control characters in pathname globs", async () => {
    const manager = createPageAutomationManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
    });
    await manager.start();
    await expect(
      manager.manage(
        {
          action: "create",
          rule: rule({ scope: { origins: ["http://localhost:3000"], paths: ["/bad\npath"] } }),
        },
        { confirmed: true },
      ),
    ).resolves.toMatchObject({ code: "invalid_rule" });
  });

  it("rejects document_start as the only DOM action trigger", async () => {
    const manager = createPageAutomationManager({
      document,
      window,
      storage: createStorage(),
      documentId: "doc-1",
    });
    await manager.start();
    await expect(
      manager.manage(
        { action: "create", rule: rule({ triggers: ["document_start"] }) },
        { confirmed: true },
      ),
    ).resolves.toMatchObject({ code: "invalid_rule" });
  });

  it("debounces mutation roots independently for each rule", async () => {
    vi.useFakeTimers();
    try {
      const manager = createPageAutomationManager({
        document,
        window,
        storage: createStorage(),
        documentId: "doc-1",
        observeMutations: true,
      });
      await manager.start();
      await manager.manage(
        {
          action: "create",
          rule: rule({
            name: "fast",
            triggers: ["elements_available"],
            match: { selectors: [".fast"] },
            options: { debounceMs: 50 },
          }),
        },
        { confirmed: true },
      );
      await manager.manage(
        {
          action: "create",
          rule: rule({
            name: "slow",
            triggers: ["elements_available"],
            match: { selectors: [".slow"] },
            action: { type: "hide" },
            options: { debounceMs: 200 },
          }),
        },
        { confirmed: true },
      );
      const fast = document.createElement("div");
      fast.className = "fast";
      const slow = document.createElement("div");
      slow.className = "slow";
      document.body.append(fast, slow);
      await Promise.resolve();
      vi.advanceTimersByTime(60);
      await Promise.resolve();
      expect(fast.isConnected).toBe(false);
      expect(slow.classList.contains("wa-page-auto-hidden")).toBe(false);
      vi.advanceTimersByTime(150);
      await Promise.resolve();
      expect(slow.classList.contains("wa-page-auto-hidden")).toBe(true);
      manager.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
