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
