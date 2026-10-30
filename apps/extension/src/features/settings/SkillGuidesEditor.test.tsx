import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SkillGuidesEditor } from "./SkillGuidesEditor";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("guide editor loading", () => {
  it("disables editing before initialization and ignores a previous site response", async () => {
    let oldResolve: (value: unknown) => void = () => undefined;
    const old = new Promise<unknown>((resolve) => {
      oldResolve = resolve;
    });
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: async (request: { id: string; params: { site?: string; scope: string } }) => ({
          version: 1,
          id: request.id,
          ok: true,
          value:
            request.params.scope === "site" && request.params.site === "old.test"
              ? await old
              : {
                  raw: request.params.scope === "global" ? "" : "new-site",
                  revision: "sha256:new",
                },
        }),
      },
    });
    const { rerender } = render(<SkillGuidesEditor siteKey="old.test" />);
    expect(
      screen.getByText("Skills · 流程指南").closest(".wa-extension-block-title"),
    ).not.toBeNull();
    expect(screen.getByText("草稿与发布")).not.toBeNull();
    expect(screen.getByRole("textbox", { name: "全局Skills JSON" })).toHaveProperty(
      "disabled",
      true,
    );
    rerender(<SkillGuidesEditor siteKey="new.test" />);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "本站Skills JSON" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(screen.getByRole("textbox", { name: "本站Skills JSON" })).toHaveProperty(
      "value",
      "new-site",
    );
    fireEvent.change(screen.getByRole("textbox", { name: "本站Skills JSON" }), {
      target: { value: "local draft" },
    });
    await act(async () => {
      oldResolve({ raw: "old-site", revision: "sha256:old" });
      await old;
    });
    expect(screen.getByRole("textbox", { name: "本站Skills JSON" })).toHaveProperty(
      "value",
      "local draft",
    );
  });
});
