import { createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClientRuntimePort } from "../../platform/messaging/streams";
import { createMemoryArtifactSource } from "../artifacts/source";
import { ConversationDraftController } from "./draft-controller";
import { createMemoryConversationDraftSource } from "./draft-source";
import { EditorHandoffService, type EditorOwner } from "./editor-handoff";
import {
  connectEditorHandoff,
  type EditorClientCallbacks,
  type EditorHandoffClient,
} from "./editor-handoff-client";
import { type EditorRuntimePort, registerEditorHandoffPort } from "./editor-handoff-port";
import { EDITOR_HANDOFF_PORT } from "./editor-handoff-protocol";

const extensionId = "abcdefghijklmnopabcdefghijklmnop";
const clients: EditorHandoffClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

function link(sender: NonNullable<EditorRuntimePort["sender"]>) {
  const toServer = new Set<(value: unknown) => void>();
  const toClient = new Set<(value: unknown) => void>();
  const serverClosed = new Set<() => void>();
  const clientClosed = new Set<() => void>();
  let closed = false;
  const disconnect = () => {
    if (closed) return;
    closed = true;
    for (const listener of serverClosed) listener();
    for (const listener of clientClosed) listener();
  };
  const event = <T>(listeners: Set<(value: T) => void>) => ({
    addListener: (listener: (value: T) => void) => {
      listeners.add(listener);
    },
    removeListener: (listener: (value: T) => void) => {
      listeners.delete(listener);
    },
  });
  const disconnected = (listeners: Set<() => void>) => ({
    addListener: (listener: () => void) => {
      listeners.add(listener);
    },
    removeListener: (listener: () => void) => {
      listeners.delete(listener);
    },
  });
  const server: EditorRuntimePort = {
    name: EDITOR_HANDOFF_PORT,
    sender,
    postMessage(value) {
      if (closed) throw new Error("closed");
      queueMicrotask(() => {
        if (!closed) for (const listener of toClient) listener(value);
      });
    },
    onMessage: event(toServer),
    onDisconnect: disconnected(serverClosed),
    disconnect,
  };
  const client: ClientRuntimePort = {
    name: EDITOR_HANDOFF_PORT,
    postMessage(value) {
      if (closed) throw new Error("closed");
      queueMicrotask(() => {
        if (!closed) for (const listener of toServer) listener(value);
      });
    },
    onMessage: event(toClient),
    onDisconnect: disconnected(clientClosed),
    disconnect,
  };
  return { server, client, isClosed: () => closed };
}

function setup() {
  const conversation = {
    runId: createId("run"),
    conversationId: createId("conversation"),
    tabId: 3,
    windowId: 1,
  };
  const drafts = createMemoryConversationDraftSource();
  const artifacts = createMemoryArtifactSource();
  const pageDrafts = new ConversationDraftController(drafts, artifacts);
  const panelDrafts = new ConversationDraftController(drafts, artifacts);
  const owners = new Map<typeof conversation.conversationId, EditorOwner>();
  const service = new EditorHandoffService({
    owners: {
      get: async (id) => owners.get(id),
      set: async (owner) => {
        owners.set(owner.conversationId, owner);
      },
      delete: async (id) => {
        owners.delete(id);
      },
    },
    conversation: async () => conversation,
    draftRevision: async (id) => (await drafts.get(id)).revision,
    timeoutMs: 1_000,
  });
  const callbacksFor = (controller: ConversationDraftController): EditorClientCallbacks => ({
    connected: vi.fn(),
    disconnected: vi.fn(),
    ownerChanged: vi.fn(),
    cancel: vi.fn(),
    async prepare(_id, phase, selected) {
      const view =
        phase === "outgoing"
          ? await controller.flush(selected.conversationId)
          : await controller.load(selected.conversationId);
      return view.draft.revision;
    },
  });
  const pageCallbacks = callbacksFor(pageDrafts);
  const panelCallbacks = callbacksFor(panelDrafts);
  const page = connectEditorHandoff({
    surface: "page",
    callbacks: pageCallbacks,
    connect() {
      const pair = link({
        id: extensionId,
        documentId: "document-3",
        frameId: 0,
        url: "https://example.test/",
        tab: { id: 3, windowId: 1 },
      });
      registerEditorHandoffPort(pair.server, service, extensionId);
      return pair.client;
    },
  });
  const panel = connectEditorHandoff({
    surface: "sidepanel",
    callbacks: panelCallbacks,
    windowId: async () => 1,
    connect() {
      const pair = link({
        id: extensionId,
        documentId: "side-panel",
        frameId: 0,
        url: `chrome-extension://${extensionId}/sidepanel.html`,
      });
      registerEditorHandoffPort(pair.server, service, extensionId);
      return pair.client;
    },
  });
  clients.push(page, panel);
  return { page, panel, pageDrafts, panelDrafts, conversation, pageCallbacks, panelCallbacks };
}

describe("editor handoff transport", () => {
  it("releases a completed preparation before the client is later closed", async () => {
    const { page, panel, conversation, panelCallbacks } = setup();
    const prepare = panelCallbacks.prepare;
    let signal: AbortSignal | undefined;
    vi.spyOn(panelCallbacks, "prepare").mockImplementation(async (...args) => {
      signal = args[4];
      return prepare(...args);
    });
    await page.select(conversation.runId, true);
    await page.transfer(conversation.runId, "sidepanel");
    expect(signal).toBeDefined();
    expect(signal?.aborted).toBe(false);
    panel.close();
    expect(signal?.aborted).toBe(false);
  });

  it("moves a saved instruction and attachment to the panel and returns its edited draft to the page", async () => {
    const { page, panel, pageDrafts, panelDrafts, conversation, pageCallbacks } = setup();
    await pageDrafts.setText(conversation.conversationId, "请结合附件检查这一页");
    await pageDrafts.addFiles(conversation.conversationId, [new File(["notes"], "notes.txt")]);
    await page.select(conversation.runId, true);
    await panel.select(conversation.runId, false);
    await expect(page.transfer(conversation.runId, "sidepanel")).resolves.toMatchObject({
      surface: "sidepanel",
      windowId: 1,
      tabId: 3,
    });
    const received = await panelDrafts.load(conversation.conversationId);
    expect(received.draft.text).toBe("请结合附件检查这一页");
    expect(received.attachments.map((item) => item.name)).toEqual(["notes.txt"]);
    await panelDrafts.setText(conversation.conversationId, "继续在页面检查");
    await expect(panel.transfer(conversation.runId, "page")).resolves.toMatchObject({
      surface: "page",
    });
    const returned = await pageDrafts.load(conversation.conversationId);
    expect(returned.draft.text).toBe("继续在页面检查");
    expect(returned.attachments.map((item) => item.name)).toEqual(["notes.txt"]);
    expect(pageCallbacks.ownerChanged).toHaveBeenLastCalledWith(
      expect.objectContaining({ surface: "page" }),
    );
  });

  it.each([
    {
      id: "foreign",
      documentId: "d",
      frameId: 0,
      url: "https://example.test/",
      tab: { id: 3, windowId: 1 },
    },
    {
      id: extensionId,
      documentId: "d",
      frameId: 2,
      url: "https://example.test/",
      tab: { id: 3, windowId: 1 },
    },
    {
      id: extensionId,
      documentId: "d",
      frameId: 0,
      url: `chrome-extension://${extensionId}/sidepanel.html`,
      tab: { id: 3, windowId: 1 },
    },
  ])("refuses a foreign, child-frame or regular-tab panel connection", (sender) => {
    const pair = link(sender);
    const service = new EditorHandoffService({
      owners: {
        get: async () => undefined,
        set: async () => undefined,
        delete: async () => undefined,
      },
      conversation: async () => {
        throw new Error("Must not resolve a conversation");
      },
      draftRevision: async () => 0,
    });
    registerEditorHandoffPort(pair.server, service, extensionId);
    expect(pair.isClosed()).toBe(true);
  });
});
