import { createId } from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getSidePanelActiveSession,
  hasSidePanelActiveSessionStorage,
  setSidePanelActiveSession,
} from "./active-session";

function createMemoryArea(store: Record<string, unknown>) {
  return {
    get: vi.fn(async (key: string) => ({ [key]: structuredClone(store[key]) })),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) {
        store[key] = structuredClone(value);
      }
    }),
    remove: vi.fn(async (key: string) => {
      delete store[key];
    }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sidepanel active session persistence", () => {
  it("persists unsent draft conversationId without runId and recovers from chrome.storage.local after session storage is cleared", async () => {
    const sessionStore: Record<string, unknown> = {};
    const localStore: Record<string, unknown> = {};
    let currentWindowId = 42;
    vi.stubGlobal("chrome", {
      windows: { getCurrent: vi.fn(async () => ({ id: currentWindowId })) },
      storage: {
        session: createMemoryArea(sessionStore),
        local: createMemoryArea(localStore),
      },
    });

    expect(hasSidePanelActiveSessionStorage()).toBe(true);
    const conversationId = createId("conversation");
    await setSidePanelActiveSession({ conversationId });
    expect(await getSidePanelActiveSession()).toEqual({ conversationId });

    // Simulate extension disable/re-enable or reload: chrome.storage.session is wiped.
    for (const key of Object.keys(sessionStore)) delete sessionStore[key];
    expect(await getSidePanelActiveSession()).toEqual({ conversationId });

    // Simulate browser restart where window ID changes: falls back to `last`.
    currentWindowId = 99;
    expect(await getSidePanelActiveSession()).toEqual({ conversationId });

    // Clearing removes both session and local pointers.
    await setSidePanelActiveSession(undefined);
    expect(await getSidePanelActiveSession()).toBeUndefined();
  });

  it("isolates per-window sessions while keeping local fallback bounded", async () => {
    const sessionStore: Record<string, unknown> = {};
    const localStore: Record<string, unknown> = {};
    let currentWindowId = 1;
    vi.stubGlobal("chrome", {
      windows: { getCurrent: vi.fn(async () => ({ id: currentWindowId })) },
      storage: {
        session: createMemoryArea(sessionStore),
        local: createMemoryArea(localStore),
      },
    });

    const firstConv = createId("conversation");
    const firstRun = createId("run");
    await setSidePanelActiveSession({ runId: firstRun, conversationId: firstConv });

    currentWindowId = 2;
    const secondConv = createId("conversation");
    await setSidePanelActiveSession({ conversationId: secondConv });

    // Window 1 and Window 2 remain isolated even after session storage is cleared.
    for (const key of Object.keys(sessionStore)) delete sessionStore[key];
    currentWindowId = 1;
    expect(await getSidePanelActiveSession()).toEqual({
      runId: firstRun,
      conversationId: firstConv,
    });
    currentWindowId = 2;
    expect(await getSidePanelActiveSession()).toEqual({ conversationId: secondConv });
  });
});
