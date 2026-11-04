import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsDesignContext } from "./SettingsDesign";
import { StarterTemplatesSettings } from "./StarterTemplatesSettings";

afterEach(cleanup);

describe("StarterTemplatesSettings", () => {
  it("edits, saves, adds and deletes starter template data", async () => {
    const user = userEvent.setup();
    const save = vi.fn(async () => undefined);
    const templates = [{ label: "总结当前页", prompt: "总结当前页面" }];
    render(
      <SettingsDesignContext value>
        <StarterTemplatesSettings templates={templates} onSave={save} />
      </SettingsDesignContext>,
    );

    await user.click(screen.getByRole("button", { name: "总结当前页" }));
    const name = screen.getByRole("textbox", { name: "模板名称" });
    await user.clear(name);
    await user.type(name, "检查页面");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(save).toHaveBeenLastCalledWith([{ label: "检查页面", prompt: "总结当前页面" }]);
    expect(screen.getByRole("button", { name: "检查页面" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "检查页面" }));
    await user.click(screen.getByRole("button", { name: "删除模板 1" }));
    expect(save).toHaveBeenLastCalledWith([]);
    expect(screen.queryByRole("button", { name: "检查页面" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "添加模板" }));
    await user.type(screen.getByRole("textbox", { name: "模板名称" }), "新模板");
    await user.type(screen.getByRole("textbox", { name: "模板提示词" }), "执行动作");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(save).toHaveBeenLastCalledWith([{ label: "新模板", prompt: "执行动作" }]);
  });
});
