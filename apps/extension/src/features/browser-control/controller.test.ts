import { describe, expect, it, vi } from "vitest";

import { BrowserController, classifyChromeTarget } from "./controller";

function tab(id: number, url = "https://example.com/", pendingUrl?: string) {
  return {
    id,
    windowId: id < 3 ? 1 : 2,
    index: id - 1,
    active: id === 1,
    pinned: false,
    mutedInfo: { muted: false },
    discarded: false,
    groupId: -1,
    url,
    ...(pendingUrl === undefined ? {} : { pendingUrl }),
    title: `Tab ${id}`,
  };
}

function setup() {
  const tabs = new Map([1, 2, 3].map((id) => [id, tab(id)]));
  const api = {
    query: vi.fn(async () => [...tabs.values()]),
    get: vi.fn(async (id: number) => {
      const value = tabs.get(id);
      if (!value) throw new Error(`No tab with id: ${id}`);
      return value;
    }),
    create: vi.fn(async (input: { url?: string; active?: boolean }) => ({
      ...tab(4, input.url),
      active: input.active ?? true,
    })),
    update: vi.fn(async (id: number, input: Record<string, unknown>) => {
      const current = tabs.get(id);
      if (!current) throw new Error(`No tab with id: ${id}`);
      return { ...current, ...input };
    }),
    focusWindow: vi.fn(async (_windowId: number) => undefined),
    reload: vi.fn(async () => undefined),
    duplicate: vi.fn(async (id: number) => {
      const current = tabs.get(id);
      if (!current) throw new Error(`No tab with id: ${id}`);
      return { ...current, id: 5 };
    }),
    move: vi.fn(async (ids: number[], input: { windowId?: number; index: number }) =>
      ids.map((id, index) => {
        const current = tabs.get(id);
        if (!current) throw new Error(`No tab with id: ${id}`);
        return { ...current, windowId: input.windowId ?? 1, index };
      }),
    ),
    group: vi.fn(async () => 8),
    updateGroup: vi.fn(async () => undefined),
    ungroup: vi.fn(async () => undefined),
    discard: vi.fn(async (id: number) => {
      const current = tabs.get(id);
      if (!current) throw new Error(`No tab with id: ${id}`);
      return { ...current, discarded: true };
    }),
    remove: vi.fn(async (ids: number[]) => {
      for (const id of ids) tabs.delete(id);
    }),
    captureVisibleTab: vi.fn(async () => "data:image/png;base64,AAAA"),
  };
  return { controller: new BrowserController(api), api, tabs };
}

describe("BrowserController", () => {
  it("classifies protected and injectable Chrome targets without entering injection paths", () => {
    expect(classifyChromeTarget("https://example.com/")).toBe("injectable");
    expect(classifyChromeTarget("chrome://extensions/")).toBe("protected");
    expect(classifyChromeTarget("https://chromewebstore.google.com/detail/example/id")).toBe(
      "protected",
    );
    expect(classifyChromeTarget("chrome-extension://id/options.html")).toBe("extension");
    expect(classifyChromeTarget("file:///tmp/report.html")).toBe("file");
  });

  it("lists a selected window and returns normalized stable tab fields", async () => {
    const { controller } = setup();

    await expect(controller.list({ windowId: 2 })).resolves.toEqual([
      expect.objectContaining({ id: 3, windowId: 2, targetClass: "injectable" }),
    ]);
  });

  it("focuses the activated tab's actual window before reporting success", async () => {
    const { controller, api } = setup();
    await expect(controller.activate(3)).resolves.toMatchObject({
      id: 3,
      windowId: 2,
      active: true,
    });
    expect(api.focusWindow).toHaveBeenCalledWith(2);
    expect(api.update.mock.invocationCallOrder[0]).toBeLessThan(
      api.focusWindow.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("reports a window focus failure without retrying activation", async () => {
    const { controller, api } = setup();
    api.focusWindow.mockRejectedValueOnce(new Error("No window with id: 2"));
    await expect(controller.activate(3)).rejects.toThrow("No window with id: 2");
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(api.focusWindow).toHaveBeenCalledTimes(1);
  });

  it("does not focus a window when the target tab has vanished", async () => {
    const { controller, api, tabs } = setup();
    tabs.delete(3);
    await expect(controller.activate(3)).rejects.toThrow("No tab with id: 3");
    expect(api.focusWindow).not.toHaveBeenCalled();
  });

  it("updates, groups, ungroups, discards, moves and captures through native APIs", async () => {
    const { controller, api } = setup();

    await controller.activate(2);
    await controller.update(2, { pinned: true, muted: true });
    await controller.reload(2, true);
    await controller.duplicate(2);
    await controller.move([2, 3], { windowId: 2, index: 0 });
    await expect(controller.group([2, 3], { title: "Research", color: "blue" })).resolves.toBe(8);
    await controller.ungroup([2, 3]);
    await controller.discard(2);
    await expect(controller.captureVisible(1)).resolves.toMatchObject({
      dataUrl: "data:image/png;base64,AAAA",
    });

    expect(api.update).toHaveBeenCalledWith(2, { active: true });
    expect(api.update).toHaveBeenCalledWith(2, { pinned: true, muted: true });
    expect(api.group).toHaveBeenCalledWith({ tabIds: [2, 3] });
    expect(api.updateGroup).toHaveBeenCalledWith(8, { title: "Research", color: "blue" });
    expect(api.ungroup).toHaveBeenCalledWith([2, 3]);
  });

  it("rejects an invalid group color before calling chrome.tabGroups", async () => {
    const { controller, api } = setup();

    // Direct controller callers bypass the tool schema, and chrome.tabGroups.update reports an
    // unknown color as an opaque runtime error only after the group already exists.
    await expect(controller.group([2, 3], { color: "chartreuse" as never })).rejects.toMatchObject({
      name: "ZodError",
    });
    expect(api.updateGroup).not.toHaveBeenCalled();
  });

  it("freezes exact batch-close targets before removal and tolerates a vanished tab", async () => {
    const { controller, api, tabs } = setup();
    api.get.mockImplementation(async (id: number) => {
      if (id === 2) {
        tabs.delete(2);
        throw new Error("No tab with id: 2");
      }
      const value = tabs.get(id);
      if (!value) throw new Error(`No tab with id: ${id}`);
      return value;
    });

    await expect(controller.close([1, 2, 3])).resolves.toMatchObject({
      closed: [1, 3],
      vanished: [2],
    });
    expect(api.remove).toHaveBeenCalledWith([1, 3]);
  });

  it("refuses to create a tab for non-http(s) targets before touching the native API", async () => {
    const { controller, api } = setup();

    for (const url of [
      "data:text/html,<h1>owned</h1>",
      "chrome://settings/",
      "chrome-extension://abcdefghijklmnop/options.html",
      "javascript:alert(1)",
      "view-source:https://example.com/",
    ]) {
      await expect(controller.open({ url })).rejects.toMatchObject({ code: "PROTECTED_TARGET" });
    }
    expect(api.create).not.toHaveBeenCalled();

    await expect(controller.open({ url: "https://example.com/report" })).resolves.toMatchObject({
      url: "https://example.com/report",
    });
    await expect(controller.open({ url: "http://example.com/" })).resolves.toMatchObject({
      url: "http://example.com/",
    });
    await expect(controller.open({ url: "file:///tmp/report.html" })).resolves.toMatchObject({
      url: "file:///tmp/report.html",
      targetClass: "file",
    });
    expect(api.create).toHaveBeenCalledTimes(3);
  });

  it("still allows a blank tab when no URL is supplied", async () => {
    const { controller, api } = setup();
    await expect(controller.open({})).resolves.toMatchObject({ id: 4 });
    expect(api.create).toHaveBeenCalledWith({});
  });

  it("uses pendingUrl or requested url when Chrome returns an empty url immediately after tabs.create", async () => {
    const { controller, api } = setup();
    api.create.mockResolvedValueOnce({
      ...tab(5, "", "https://nanomail.teleapp.top/"),
    });
    await expect(
      controller.open({ url: "https://nanomail.teleapp.top/" }),
    ).resolves.toMatchObject({
      id: 5,
      url: "https://nanomail.teleapp.top/",
      targetClass: "injectable",
    });

    api.create.mockResolvedValueOnce({
      ...tab(6, ""),
    });
    await expect(
      controller.open({ url: "https://example.com/inbox" }),
    ).resolves.toMatchObject({
      id: 6,
      url: "https://example.com/inbox",
      targetClass: "injectable",
    });
  });
});
