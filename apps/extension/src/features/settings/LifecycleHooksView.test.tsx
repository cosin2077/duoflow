import { SettingsDesignContext } from "./SettingsDesign";
import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleHooksView, uniqueScriptName } from "./LifecycleHooksView";

const rpc = vi.hoisted(() => ({
  call: vi.fn(),
}));

vi.mock("../../platform/messaging/client", () => ({
  createChromeRpcClient: () => rpc,
}));

afterEach(() => {
  cleanup();
  rpc.call.mockReset();
});

function hook(id: string, name: string) {
  return {
    id,
    name,
    type: "lifecycle",
    triggers: ["dom_ready"],
    source: "async () => {}",
    executionWorld: "MAIN",
    connectOrigins: [],
    allowedToolNames: [],
    scope: "global",
    options: { debounceMs: 200, timeoutMs: 10_000, maxRunsPerDocument: 100 },
    enabled: true,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
  };
}

function renderView(hooks: ReturnType<typeof hook>[], sidepanel = true) {
  rpc.call.mockImplementation(async (method: string) => {
    if (method === "settings.lifecycle-hooks.load") return hooks;
    if (method === "settings.lifecycle-hooks.tools") return [];
    if (method === "settings.lifecycle-hooks.audit") return [];
    return undefined;
  });
  render(
    <SettingsDesignContext value={sidepanel}>
      <LifecycleHooksView />
    </SettingsDesignContext>,
  );
}

describe("uniqueScriptName", () => {
  it("keeps a free name", () => {
    expect(uniqueScriptName("新建页面脚本", ["别的脚本"])).toBe("新建页面脚本");
  });

  it("counts up past every taken suffix", () => {
    expect(
      uniqueScriptName("新建页面脚本", ["新建页面脚本", "新建页面脚本 2", "新建页面脚本 3"]),
    ).toBe("新建页面脚本 4");
  });
});

describe("LifecycleHooksView default script names", () => {
  it.each([false, true])(
    "disambiguates the default name for a new script (sidepanel=%s)",
    async (sidepanel) => {
      renderView([hook("hook_1", "新建页面脚本")], sidepanel);
      fireEvent.click(await screen.findByRole("button", { name: "新建脚本" }));
      expect(await screen.findByLabelText("脚本名称")).toHaveValue("新建页面脚本 2");
    },
  );

  it("uses the plain default when no script holds it", async () => {
    renderView([hook("hook_1", "已有脚本")]);
    fireEvent.click(await screen.findByRole("button", { name: "新建脚本" }));
    expect(await screen.findByLabelText("脚本名称")).toHaveValue("新建页面脚本");
  });

  it("renames a duplicate default again on save", async () => {
    renderView([hook("hook_1", "新建页面脚本")]);
    fireEvent.click(await screen.findByRole("button", { name: "新建脚本" }));
    const name = await screen.findByLabelText("脚本名称");
    // A user can type the shared default back; saving must still store a distinct name.
    fireEvent.change(name, { target: { value: "新建页面脚本" } });
    fireEvent.click(screen.getByRole("button", { name: "保存脚本" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认保存" }));
    await waitFor(() =>
      expect(rpc.call).toHaveBeenCalledWith(
        "settings.lifecycle-hooks.save",
        expect.objectContaining({
          hooks: expect.arrayContaining([expect.objectContaining({ name: "新建页面脚本 2" })]),
        }),
      ),
    );
  });
});
