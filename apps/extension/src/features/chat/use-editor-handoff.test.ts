import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { AgentRunSchema, createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryArtifactSource } from "../artifacts/source";
import { ConversationDraftController } from "./draft-controller";
import { createMemoryConversationDraftSource } from "./draft-source";
import type { EditorOwner, EditorSurface } from "./editor-handoff";
import type { EditorClientCallbacks, EditorHandoffClient } from "./editor-handoff-client";
import { useEditorHandoff } from "./use-editor-handoff";

afterEach(cleanup);

function setup(surface: EditorSurface = "page") {
  const conversationId = createId("conversation");
  const run = AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId,
    mode: "guarded",
    status: "created",
    target: { tabId: 3, windowId: 1, frameId: 0, documentId: "document-3" },
    revision: 1,
    eventSequence: 0,
    createdAt: 1,
    updatedAt: 1,
  });
  const conversation = { runId: run.id, conversationId, tabId: 3, windowId: 1 };
  let owner: EditorOwner = {
    surface: "page",
    windowId: 1,
    tabId: 3,
    conversationId,
    transferId: "original",
  };
  let callbacks: EditorClientCallbacks | undefined;
  const bridge: EditorHandoffClient = {
    select: vi.fn(async () => owner),
    clear: vi.fn(),
    transfer: vi.fn(async () => owner),
    reconnect: vi.fn(),
    close: vi.fn(),
  };
  const drafts = new ConversationDraftController(
    createMemoryConversationDraftSource(),
    createMemoryArtifactSource(),
  );
  const restore = vi.fn();
  const away = vi.fn();
  const onError = vi.fn();
  const options = {
    surface,
    run,
    editing: true,
    drafts,
    transferredAway: away,
    onError,
    prepareIncoming: async () => ({ revision: 0, restore }),
    connect: (next: EditorClientCallbacks) => {
      callbacks = next;
      return bridge;
    },
  };
  const hook = renderHook(() => useEditorHandoff(options));
  const events = () => {
    if (!callbacks) throw new Error("Bridge not connected");
    return callbacks;
  };
  return {
    ...hook,
    conversation,
    drafts,
    bridge,
    restore,
    away,
    onError,
    events,
    changeOwner: (next: EditorOwner) => {
      owner = next;
    },
    moved: (transferId: string): EditorOwner => ({ ...owner, surface: "sidepanel", transferId }),
  };
}

describe("editor handoff view state", () => {
  it("does not close the original view on an ownership notification without a prepared transfer", async () => {
    const h = setup();
    act(() => h.events().connected({ windowId: 1, tabId: 3 }));
    await waitFor(() => expect(h.result.current.readOnly).toBe(false));
    act(() => h.events().ownerChanged(h.moved("initial-selection")));
    expect(h.away).not.toHaveBeenCalled();
    expect(h.result.current.busy).toBe(false);
  });

  it("keeps the original view pending after failed recovery and permits an explicit retry", async () => {
    const h = setup();
    act(() => h.events().connected({ windowId: 1, tabId: 3 }));
    await waitFor(() => expect(h.result.current.readOnly).toBe(false));
    await act(async () =>
      h
        .events()
        .prepare(
          "recovery-failed",
          "outgoing",
          h.conversation,
          undefined,
          new AbortController().signal,
        ),
    );
    vi.mocked(h.bridge.select).mockRejectedValueOnce(new Error("recovery storage unavailable"));
    await act(async () => h.events().cancel("recovery-failed"));
    expect(h.result.current.busy).toBe(true);
    expect(h.result.current.needsRecovery).toBe(true);
    expect(h.away).not.toHaveBeenCalled();
    await act(async () => h.result.current.retryConfirmation());
    expect(h.result.current.needsRecovery).toBe(false);
    expect(h.result.current.busy).toBe(false);
    expect(h.result.current.readOnly).toBe(false);
    expect(h.away).not.toHaveBeenCalled();
  });

  it("locks the source while preparing and releases it only after a committed receiver acknowledgement", async () => {
    const h = setup();
    act(() => h.events().connected({ windowId: 1, tabId: 3 }));
    await waitFor(() => expect(h.result.current.readOnly).toBe(false));
    await act(async () =>
      h
        .events()
        .prepare("move-1", "outgoing", h.conversation, undefined, new AbortController().signal),
    );
    expect(h.result.current.busy).toBe(true);
    expect(h.away).not.toHaveBeenCalled();
    act(() => h.events().ownerChanged(h.moved("move-1")));
    expect(h.result.current.busy).toBe(false);
    expect(h.result.current.readOnly).toBe(true);
    expect(h.away).toHaveBeenCalledOnce();
  });

  it("reconciles a committed transfer after the connection dropped before its acknowledgement", async () => {
    const h = setup();
    act(() => h.events().connected({ windowId: 1, tabId: 3 }));
    await waitFor(() => expect(h.result.current.readOnly).toBe(false));
    await act(async () =>
      h
        .events()
        .prepare("lost-reply", "outgoing", h.conversation, undefined, new AbortController().signal),
    );
    act(() => h.events().disconnected());
    expect(h.result.current.readOnly).toBe(true);
    h.changeOwner(h.moved("lost-reply"));
    act(() => h.events().connected({ windowId: 1, tabId: 3 }));
    await waitFor(() => expect(h.away).toHaveBeenCalledOnce());
    expect(h.result.current.readOnly).toBe(true);
    expect(h.result.current.busy).toBe(false);
  });

  it("restores the original editor after reconnecting when no commit happened", async () => {
    const h = setup();
    act(() => h.events().connected({ windowId: 1, tabId: 3 }));
    await waitFor(() => expect(h.result.current.readOnly).toBe(false));
    await act(async () =>
      h
        .events()
        .prepare("aborted", "outgoing", h.conversation, undefined, new AbortController().signal),
    );
    act(() => h.events().disconnected());
    act(() => h.events().connected({ windowId: 1, tabId: 3 }));
    await waitFor(() => expect(h.result.current.busy).toBe(false));
    expect(h.result.current.readOnly).toBe(false);
    expect(h.away).not.toHaveBeenCalled();
  });

  it("becomes recoverable after the port stays down, instead of locking the surface forever", async () => {
    const h = setup();
    act(() => h.events().connected({ windowId: 1, tabId: 3 }));
    await waitFor(() => expect(h.result.current.readOnly).toBe(false));
    expect(h.result.current.connectionLost).toBe(false);

    act(() => h.events().disconnected());
    // A transient drop only locks the surface while a reconnect is still expected.
    expect(h.result.current.readOnly).toBe(true);
    expect(h.result.current.connectionLost).toBe(false);
    expect(h.result.current.reconnect).toBeTypeOf("function");

    act(() => h.events().reconnecting?.());
    await waitFor(() => expect(h.result.current.connectionLost).toBe(true));
    act(() => h.result.current.reconnect());
    expect(h.bridge.reconnect).toHaveBeenCalledOnce();

    act(() => h.events().connected({ windowId: 1, tabId: 3 }));
    await waitFor(() => expect(h.result.current.connectionLost).toBe(false));
  });

  it("rolls a prepared receiver back if the handoff is cancelled", async () => {
    const h = setup("sidepanel");
    act(() => h.events().connected({ windowId: 1 }));
    await waitFor(() => expect(h.result.current.readOnly).toBe(true));
    await act(async () =>
      h.events().prepare("cancelled", "incoming", h.conversation, 0, new AbortController().signal),
    );
    expect(h.result.current.busy).toBe(true);
    await act(async () => h.events().cancel("cancelled"));
    expect(h.restore).toHaveBeenCalledOnce();
    expect(h.result.current.busy).toBe(false);
    expect(h.result.current.readOnly).toBe(true);
  });
});
