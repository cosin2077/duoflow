import { createId, ToolCallSchema } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";

import { ToolRegistry } from "../tools/registry";
import { registerBrowserControlTools } from "./tools";

function call(name: string, args: Record<string, unknown>) {
  const definition = registry().get(name)?.definition;
  if (!definition) throw new Error(`Missing tool ${name}`);
  return ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name,
    arguments: args,
    capability: definition.capability,
    definitionDigest: "0".repeat(64),
    status: "dispatched",
    idempotencyKey: `key-${name}`,
    createdAt: 1,
    updatedAt: 1,
  });
}

function controller() {
  return {
    list: vi.fn(async () => [
      {
        id: 9,
        windowId: 1,
        index: 0,
        active: true,
        pinned: false,
        muted: false,
        discarded: false,
        groupId: -1,
        url: "chrome://extensions/",
        title: "Extensions",
        targetClass: "protected" as const,
      },
    ]),
    open: vi.fn(async () => ({ id: 10 })),
    activate: vi.fn(async () => ({ id: 9 })),
    update: vi.fn(async () => ({ id: 9 })),
    reload: vi.fn(async () => undefined),
    duplicate: vi.fn(async () => ({ id: 10 })),
    move: vi.fn(async () => [{ id: 9 }]),
    group: vi.fn(async () => 3),
    ungroup: vi.fn(async () => undefined),
    discard: vi.fn(async () => ({ id: 9 })),
    close: vi.fn(async () => ({ closed: [9], vanished: [] })),
    captureVisible: vi.fn(async () => ({ dataUrl: "data:image/png;base64,AAAA" })),
  };
}

function registry(input = controller()) {
  return registerBrowserControlTools(new ToolRegistry(), input);
}

describe("browser control tools", () => {
  it("assigns read, reversible and destructive risks to the native operations", () => {
    const tools = registry();

    expect(tools.get("browser_tabs_list")?.definition.capability).toMatchObject({
      effect: "read",
      risk: "low",
    });
    expect(tools.get("browser_tab_update")?.definition.capability).toMatchObject({
      effect: "reversible-write",
      risk: "medium",
    });
    expect(tools.get("browser_tabs_close")?.definition.capability).toMatchObject({
      effect: "external-write",
      risk: "high",
    });
  });

  it("lists protected pages as browser-only targets", async () => {
    const tools = registry();
    const result = await tools.get("browser_tabs_list")?.execute(call("browser_tabs_list", {}), {
      site: "https://example.com",
    });

    expect(JSON.parse(result?.observation ?? "{}")).toMatchObject({
      tabs: [expect.objectContaining({ id: 9, targetClass: "protected" })],
    });
  });

  it("dispatches exact update and close actions to the controller", async () => {
    const native = controller();
    const tools = registry(native);

    await tools
      .get("browser_tab_update")
      ?.execute(call("browser_tab_update", { action: "pin", tab_id: 9, value: true }), {
        site: "https://example.com",
      });
    await tools
      .get("browser_tabs_close")
      ?.execute(call("browser_tabs_close", { tab_ids: [9] }), { site: "https://example.com" });

    expect(native.update).toHaveBeenCalledWith(9, { pinned: true });
    expect(native.close).toHaveBeenCalledWith([9]);
  });

  it("rejects non-http(s) open targets before any native tab creation", async () => {
    const native = controller();
    const tools = registry(native);

    for (const url of [
      "data:text/html,<h1>owned</h1>",
      "chrome://settings/",
      "chrome-extension://abcdefghijklmnop/options.html",
    ]) {
      await expect(
        tools.get("browser_tab_open")?.execute(call("browser_tab_open", { url }), {
          site: "https://example.com",
        }),
      ).rejects.toThrow(/http/iu);
    }
    expect(native.open).not.toHaveBeenCalled();
    expect(tools.get("browser_tab_open")?.definition.description).toContain("HTTP(S)");
    expect(tools.get("browser_tab_open")?.definition.description).toContain("不支持受保护");

    await tools
      .get("browser_tab_open")
      ?.execute(call("browser_tab_open", { url: "https://example.com/x" }), {
        site: "https://example.com",
      });
    expect(native.open).toHaveBeenCalledWith({ url: "https://example.com/x", active: false });

    await tools
      .get("browser_tab_open")
      ?.execute(call("browser_tab_open", { url: "https://example.com/fg", active: true }), {
        site: "https://example.com",
      });
    expect(native.open).toHaveBeenLastCalledWith({ url: "https://example.com/fg", active: true });
  });

  it("groups and ungroups tabs via browser_tab_group and tolerates cross-action optional fields", async () => {
    const native = controller();
    const tools = registry(native);

    const grouped = await tools.get("browser_tab_group")?.execute(
      call("browser_tab_group", {
        action: "group",
        tab_ids: [9, 10],
        title: "Research",
        color: "blue",
      }),
      { site: "https://example.com" },
    );
    expect(native.group).toHaveBeenCalledWith([9, 10], { title: "Research", color: "blue" });
    expect(JSON.parse(grouped?.observation ?? "{}")).toEqual({ groupId: 3, tabIds: [9, 10] });

    // Flat JSON Schema advertises title/color at top level; passing them on ungroup must not fail.
    const ungrouped = await tools.get("browser_tab_group")?.execute(
      call("browser_tab_group", {
        action: "ungroup",
        tab_ids: [9],
        title: "Research",
        color: "blue",
      }),
      { site: "https://example.com" },
    );
    expect(native.ungroup).toHaveBeenCalledWith([9]);
    expect(JSON.parse(ungrouped?.observation ?? "{}")).toEqual({ ungrouped: [9] });

    // Truly unknown keys are still rejected.
    await expect(
      tools.get("browser_tab_group")?.execute(
        call("browser_tab_group", {
          action: "ungroup",
          tab_ids: [9],
          unknownExtra: true,
        }),
        { site: "https://example.com" },
      ),
    ).rejects.toThrow(/Unrecognized key/iu);
  });
});
