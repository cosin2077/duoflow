import { createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { EditorHandoffService, type EditorOwner, type EditorPeer } from "./editor-handoff";

function setup() {
  const conversation = {
    runId: createId("run"),
    conversationId: createId("conversation"),
    tabId: 3,
    windowId: 1,
  };
  const stored = new Map<typeof conversation.conversationId, EditorOwner>();
  let revision = 4;
  let failCommit = false;
  const dependencies = {
    owners: {
      get: async (id: typeof conversation.conversationId) => stored.get(id),
      set: async (owner: EditorOwner) => {
        if (failCommit) throw new Error("保存交接状态失败");
        stored.set(owner.conversationId, owner);
      },
      delete: async (id: typeof conversation.conversationId) => {
        stored.delete(id);
      },
    },
    conversation: async () => conversation,
    draftRevision: async () => revision,
    timeoutMs: 500,
  };
  const makePeer = (surface: EditorPeer["surface"], windowId = 1, tabId = 3): EditorPeer => ({
    id: crypto.randomUUID(),
    surface,
    windowId,
    ...(surface === "page" ? { tabId } : {}),
    prepare: vi.fn(async () => revision),
    ownerChanged: vi.fn(),
    presence: vi.fn(),
    released: vi.fn(),
    cancel: vi.fn(),
  });
  const service = new EditorHandoffService(dependencies);
  const page = makePeer("page");
  const panel = makePeer("sidepanel");
  service.connect(page);
  service.connect(panel);
  return {
    service,
    page,
    panel,
    conversation,
    dependencies,
    stored,
    makePeer,
    changeDraft: () => {
      revision += 1;
    },
    failStorage: () => {
      failCommit = true;
    },
  };
}

describe("conversation editor handoff", () => {
  it("flushes the requester when an old owner is no longer connected", async () => {
    const { service, page, panel, conversation, stored } = setup();
    stored.set(conversation.conversationId, {
      surface: "page",
      windowId: 9,
      tabId: 99,
      conversationId: conversation.conversationId,
      transferId: "stale-owner",
    });
    await service.transfer(page.id, conversation.runId, "sidepanel");
    expect(page.prepare).toHaveBeenCalledWith(expect.any(String), "outgoing", conversation);
    expect(panel.prepare).toHaveBeenCalledWith(
      expect.any(String),
      "incoming",
      conversation,
      expect.any(Number),
    );
  });
  it("opening another editor preserves the existing owner without preparing a transfer", async () => {
    const { service, page, panel, conversation } = setup();
    const owner = await service.select(page.id, conversation.runId, true);
    await expect(service.select(panel.id, conversation.runId, true)).resolves.toEqual(owner);
    expect(page.prepare).not.toHaveBeenCalled();
    expect(panel.prepare).not.toHaveBeenCalled();
    expect(page.ownerChanged).not.toHaveBeenCalledWith(
      expect.objectContaining({ surface: "sidepanel" }),
    );
  });

  it.each([true, false])(
    "keeps a failed compensation unresolved until retry restores the previous owner (%s)",
    async (hasOwner) => {
      const { service, page, panel, conversation, dependencies } = setup();
      const original = hasOwner
        ? await service.select(page.id, conversation.runId, true)
        : undefined;
      const disconnect = service.connect(panel);
      let finish: (() => void) | undefined;
      let unavailable = true;
      const persist = dependencies.owners.set;
      const remove = dependencies.owners.delete;
      vi.spyOn(dependencies.owners, "set").mockImplementation(async (owner) => {
        if (owner.surface === "sidepanel")
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
        else if (unavailable) throw new Error("recovery storage unavailable");
        await persist(owner);
      });
      vi.spyOn(dependencies.owners, "delete").mockImplementation(async (id) => {
        if (unavailable) throw new Error("recovery storage unavailable");
        await remove(id);
      });
      const transfer = service.transfer(page.id, conversation.runId, "sidepanel");
      const failed = expect(transfer).rejects.toThrow("recovery storage");
      await vi.waitFor(() => expect(finish).toBeDefined());
      disconnect();
      finish?.();
      await failed;
      await expect(service.select(page.id, conversation.runId, false)).rejects.toThrow(
        "recovery storage",
      );
      await expect(service.transfer(page.id, conversation.runId, "page")).rejects.toThrow(
        "recovery storage",
      );
      unavailable = false;
      await expect(service.select(page.id, conversation.runId, false)).resolves.toEqual(original);
      expect(page.ownerChanged).not.toHaveBeenCalledWith(
        expect.objectContaining({ surface: "sidepanel" }),
      );
      await expect(service.select(page.id, conversation.runId, true)).resolves.toMatchObject({
        surface: "page",
      });
    },
  );

  it("removes an unacknowledged first transfer so the source can reclaim its editor", async () => {
    const { service, page, panel, conversation, dependencies, stored } = setup();
    const disconnect = service.connect(panel);
    let finish: (() => void) | undefined;
    const persist = dependencies.owners.set;
    vi.spyOn(dependencies.owners, "set").mockImplementationOnce(async (owner) => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      await persist(owner);
    });
    const transfer = service.transfer(page.id, conversation.runId, "sidepanel");
    const rejected = expect(transfer).rejects.toThrow("断开");
    await vi.waitFor(() => expect(finish).toBeDefined());
    disconnect();
    finish?.();
    await rejected;
    expect(stored.has(conversation.conversationId)).toBe(false);
    await expect(service.select(page.id, conversation.runId, true)).resolves.toMatchObject({
      surface: "page",
    });
  });

  it.each(["requester", "receiver"] as const)(
    "restores the original persisted owner when the %s disconnects during commit",
    async (disconnected) => {
      const { service, page, panel, conversation, dependencies, stored } = setup();
      const original = await service.select(page.id, conversation.runId, true);
      const peer = disconnected === "requester" ? page : panel;
      const disconnect = service.connect(peer);
      let finish: (() => void) | undefined;
      const persist = dependencies.owners.set;
      vi.spyOn(dependencies.owners, "set").mockImplementationOnce(async (owner) => {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        await persist(owner);
      });
      const pending = service.transfer(page.id, conversation.runId, "sidepanel");
      const rejected = expect(pending).rejects.toThrow("断开");
      await vi.waitFor(() => expect(finish).toBeDefined());
      disconnect();
      finish?.();
      await rejected;
      expect(stored.get(conversation.conversationId)).toEqual(original);
      expect(page.ownerChanged).not.toHaveBeenCalledWith(
        expect.objectContaining({ surface: "sidepanel" }),
      );
      expect(panel.cancel).toHaveBeenCalledOnce();
      expect(page.cancel).toHaveBeenCalledOnce();
      service.connect(peer);
      await expect(service.select(page.id, conversation.runId, false)).resolves.toEqual(original);
    },
  );

  it.each([
    ["disconnect", "get"],
    ["clear", "get"],
    ["disconnect", "set"],
    ["clear", "set"],
  ] as const)(
    "does not register an initial owner after %s while storage %s is pending",
    async (action, operation) => {
      const { service, page, conversation, dependencies, stored } = setup();
      const disconnect = service.connect(page);
      let finish: (() => void) | undefined;
      const wait = () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        });
      if (operation === "get") {
        vi.spyOn(dependencies.owners, "get").mockImplementationOnce(async () => {
          await wait();
          return undefined;
        });
      } else {
        const persist = dependencies.owners.set;
        vi.spyOn(dependencies.owners, "set").mockImplementationOnce(async (owner) => {
          await wait();
          await persist(owner);
        });
      }
      const selecting = service.select(page.id, conversation.runId, true);
      const rejected = expect(selecting).rejects.toThrow(/断开|选择/u);
      await vi.waitFor(() => expect(finish).toBeDefined());
      if (action === "disconnect") disconnect();
      else service.deselect(page.id);
      finish?.();
      await rejected;
      expect(stored.has(conversation.conversationId)).toBe(false);
      expect(page.ownerChanged).not.toHaveBeenCalled();
    },
  );

  it("keeps the original editor until the receiver confirms the saved draft", async () => {
    const { service, page, panel, conversation } = setup();
    await service.select(page.id, conversation.runId, true);
    await service.select(panel.id, conversation.runId, false);
    let receive: (revision: number) => void = () => undefined;
    panel.prepare = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          receive = resolve;
        }),
    );
    const transfer = service.transfer(page.id, conversation.runId, "sidepanel");
    await vi.waitFor(() => expect(panel.prepare).toHaveBeenCalled());
    expect(page.ownerChanged).toHaveBeenLastCalledWith(
      expect.objectContaining({ surface: "page" }),
    );
    receive(4);
    await expect(transfer).resolves.toMatchObject({ surface: "sidepanel", tabId: 3, windowId: 1 });
    expect(page.ownerChanged).toHaveBeenLastCalledWith(
      expect.objectContaining({ surface: "sidepanel" }),
    );
  });

  it("keeps ownership and cancels preparation if the receiver cannot load an attachment", async () => {
    const { service, page, panel, conversation } = setup();
    await service.select(page.id, conversation.runId, true);
    panel.prepare = vi.fn(async () => {
      throw new Error("附件读取失败");
    });
    await expect(service.transfer(page.id, conversation.runId, "sidepanel")).rejects.toThrow(
      "附件读取失败",
    );
    await expect(service.select(page.id, conversation.runId, false)).resolves.toMatchObject({
      surface: "page",
    });
    expect(page.cancel).toHaveBeenCalledOnce();
    expect(panel.cancel).toHaveBeenCalledOnce();
  });

  it("flushes the old owner's saved draft even after that view selects another conversation", async () => {
    const { service, page, panel, conversation } = setup();
    await service.select(page.id, conversation.runId, true);
    service.deselect(page.id);
    await service.transfer(panel.id, conversation.runId, "sidepanel");
    expect(page.prepare).toHaveBeenCalledWith(expect.any(String), "outgoing", conversation);
    expect(page.ownerChanged).toHaveBeenLastCalledWith(
      expect.objectContaining({ surface: "sidepanel" }),
    );
  });

  it("rejects a different page asking to take over another tab's conversation", async () => {
    const { service, conversation, makePeer } = setup();
    const other = makePeer("page", 1, 9);
    service.connect(other);
    await expect(service.transfer(other.id, conversation.runId, "sidepanel")).rejects.toThrow(
      "当前网页",
    );
  });

  it("does not use another window's panel when the requested window has none", async () => {
    const { page, conversation, dependencies, makePeer } = setup();
    const service = new EditorHandoffService(dependencies);
    service.connect(page);
    service.connect(makePeer("sidepanel", 2));
    await service.select(page.id, conversation.runId, true);
    await expect(service.transfer(page.id, conversation.runId, "sidepanel")).rejects.toThrow(
      "目标界面尚未准备好",
    );
    await expect(service.select(page.id, conversation.runId, false)).resolves.toMatchObject({
      surface: "page",
    });
  });

  it("reconciles committed ownership after a worker restart or a lost response", async () => {
    const { service, page, panel, conversation, dependencies, makePeer } = setup();
    await service.select(page.id, conversation.runId, true);
    await service.transfer(page.id, conversation.runId, "sidepanel");
    const restarted = new EditorHandoffService(dependencies);
    const reconnected = makePeer("page");
    restarted.connect(reconnected);
    await expect(restarted.select(reconnected.id, conversation.runId, true)).resolves.toMatchObject(
      { surface: "sidepanel" },
    );
    const panelAgain = makePeer("sidepanel");
    restarted.connect(panelAgain);
    await expect(
      restarted.transfer(panelAgain.id, conversation.runId, "page"),
    ).resolves.toMatchObject({ surface: "page" });
    expect(panel.prepare).toHaveBeenCalled();
  });

  it("does not commit a draft that changed after the receiver loaded it", async () => {
    const { service, page, panel, conversation, changeDraft } = setup();
    await service.select(page.id, conversation.runId, true);
    panel.prepare = vi.fn(async () => {
      changeDraft();
      return 4;
    });
    await expect(service.transfer(page.id, conversation.runId, "sidepanel")).rejects.toThrow(
      "草稿在交接时发生变化",
    );
    await expect(service.select(page.id, conversation.runId, false)).resolves.toMatchObject({
      surface: "page",
    });
  });

  it("restores both prepared views if saving ownership fails", async () => {
    const { service, page, panel, conversation, failStorage } = setup();
    await service.select(page.id, conversation.runId, true);
    failStorage();
    await expect(service.transfer(page.id, conversation.runId, "sidepanel")).rejects.toThrow(
      "保存交接状态失败",
    );
    await expect(service.select(page.id, conversation.runId, false)).resolves.toMatchObject({
      surface: "page",
    });
    expect(page.cancel).toHaveBeenCalledOnce();
    expect(panel.cancel).toHaveBeenCalledOnce();
  });
});

describe("editor release on disconnect (R7/P3)", () => {
  it("releases the owner when the surface holding it disconnects", async () => {
    const { service, page, panel, conversation, dependencies, stored } = setup();
    const released: string[] = [];
    panel.released = vi.fn((id: string) => {
      released.push(id);
    });
    const disconnectPage = service.connect(page);
    service.connect(panel);
    await service.select(page.id, conversation.runId, true);
    await service.select(panel.id, conversation.runId, false);
    disconnectPage();
    await vi.waitFor(() => expect(stored.has(conversation.conversationId)).toBe(false));
    expect(released).toEqual([conversation.conversationId]);
    await expect(dependencies.owners.get(conversation.conversationId)).resolves.toBeUndefined();
  });

  it("keeps a released conversation editable for the surface that stays open", async () => {
    const { service, page, panel, conversation } = setup();
    const disconnectPage = service.connect(page);
    service.connect(panel);
    await service.select(page.id, conversation.runId, true);
    await service.select(panel.id, conversation.runId, false);
    disconnectPage();
    await expect(service.select(panel.id, conversation.runId, true)).resolves.toMatchObject({
      surface: "sidepanel",
    });
  });

  it("publishes the surfaces that are actually showing a conversation", async () => {
    const { service, page, panel, conversation } = setup();
    service.connect(page);
    service.connect(panel);
    await service.select(page.id, conversation.runId, true);
    await service.select(panel.id, conversation.runId, false);
    expect(page.presence).toHaveBeenLastCalledWith(conversation.conversationId, ["page"]);
    expect(panel.presence).toHaveBeenLastCalledWith(conversation.conversationId, ["page"]);
    // The owner hiding its surface (page panel closed) is no longer a viewer.
    await service.select(page.id, conversation.runId, false);
    expect(page.presence).toHaveBeenLastCalledWith(conversation.conversationId, []);
  });

  it("releases a page owner when its tab is closed", async () => {
    const { service, page, panel, conversation, stored } = setup();
    const released: string[] = [];
    panel.released = vi.fn((id: string) => {
      released.push(id);
    });
    service.connect(page);
    service.connect(panel);
    await service.select(page.id, conversation.runId, true);
    await service.select(panel.id, conversation.runId, false);
    service.releaseTab(conversation.tabId);
    await vi.waitFor(() => expect(stored.has(conversation.conversationId)).toBe(false));
    expect(released).toEqual([conversation.conversationId]);
  });

  it("still releases the owner on a later disconnect after an unrelated transfer failure", async () => {
    const { service, page, panel, conversation, dependencies, stored } = setup();
    const released: string[] = [];
    panel.released = vi.fn((id: string) => {
      released.push(id);
    });
    const disconnectPage = service.connect(page);
    service.connect(panel);
    await service.select(page.id, conversation.runId, true);
    // The destination never loads the draft, so this transfer fails and compensates. No
    // disconnect was queued during it, so no release may be consumed as "already reconciled".
    panel.prepare = vi.fn(async () => {
      throw new Error("附件读取失败");
    });
    await expect(service.transfer(page.id, conversation.runId, "sidepanel")).rejects.toThrow(
      "附件读取失败",
    );
    await expect(service.select(panel.id, conversation.runId, false)).resolves.toMatchObject({
      surface: "page",
    });
    expect(stored.has(conversation.conversationId)).toBe(true);
    expect(released).toEqual([]);
    // The page panel now closes for real: the owner must be released, not left sticky.
    disconnectPage();
    await vi.waitFor(() => expect(stored.has(conversation.conversationId)).toBe(false));
    expect(released).toEqual([conversation.conversationId]);
    await expect(dependencies.owners.get(conversation.conversationId)).resolves.toBeUndefined();
  });
});
