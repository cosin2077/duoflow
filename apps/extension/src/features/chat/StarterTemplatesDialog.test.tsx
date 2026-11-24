import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_STARTER_TEMPLATES, type StarterTemplate } from "@web-assist/contracts";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageList } from "./MessageList";

afterEach(cleanup);

describe("starter templates", () => {
  it("saves, renders and sends an edited template; an empty list remains empty", async () => {
    const user = userEvent.setup();
    const send = vi.fn();
    const save = vi.fn(async (_templates: StarterTemplate[]) => undefined);
    function Harness() {
      const [templates, setTemplates] = useState<StarterTemplate[]>(
        DEFAULT_STARTER_TEMPLATES.map((item) => ({ ...item })),
      );
      return (
        <MessageList
          messages={[]}
          starterTemplates={templates}
          onEmptyPrompt={send}
          onSaveStarterTemplates={async (next) => {
            await save(next);
            setTemplates(next);
          }}
        />
      );
    }
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "管理首屏预设模板" }));
    const dialog = screen.getByRole("dialog", { name: "首屏预设模板" });
    await user.click(within(dialog).getByRole("button", { name: "教我做一遍" }));
    const firstName = within(dialog).getAllByLabelText(/名称/u)[0];
    const firstPrompt = within(dialog).getAllByLabelText(/提示词/u)[0];
    if (!firstName || !firstPrompt) throw new Error("template fields missing");
    await user.clear(firstName);
    await user.type(firstName, "检查文档");
    await user.clear(firstPrompt);
    await user.type(firstPrompt, "找出文档的问题");
    await user.click(within(dialog).getByRole("button", { name: "完成" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "首屏预设模板" })).toBeNull());
    expect(save).toHaveBeenCalledWith(
      expect.arrayContaining([{ label: "检查文档", prompt: "找出文档的问题" }]),
    );
    await user.click(screen.getByRole("button", { name: "检查文档" }));
    expect(send).toHaveBeenCalledWith("找出文档的问题");
    await user.click(screen.getByRole("button", { name: "管理首屏预设模板" }));
    const nextDialog = screen.getByRole("dialog", { name: "首屏预设模板" });
    await user.click(within(nextDialog).getByRole("button", { name: "检查文档" }));
    await user.click(within(nextDialog).getByRole("button", { name: /删除模板/u }));
    await user.click(within(nextDialog).getByRole("button", { name: "改造当前页面" }));
    await user.click(within(nextDialog).getByRole("button", { name: /删除模板/u }));
    await user.click(within(nextDialog).getByRole("button", { name: "跨页生成对比看板" }));
    await user.click(within(nextDialog).getByRole("button", { name: /删除模板/u }));
    await user.click(within(nextDialog).getByRole("button", { name: "自动翻页导出 CSV" }));
    await user.click(within(nextDialog).getByRole("button", { name: /删除模板/u }));
    await user.click(within(nextDialog).getByRole("button", { name: "深度可溯源调研" }));
    await user.click(within(nextDialog).getByRole("button", { name: /删除模板/u }));
    await user.click(within(nextDialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "检查文档" })).toBeNull());
    expect(save).toHaveBeenLastCalledWith([]);
  });
  it("keeps the remaining fields mounted when removing an earlier template", async () => {
    const user = userEvent.setup();
    const save = vi.fn(async (_templates: StarterTemplate[]) => undefined);
    render(<MessageList messages={[]} onSaveStarterTemplates={save} />);
    await user.click(screen.getByRole("button", { name: "管理首屏预设模板" }));
    const dialog = screen.getByRole("dialog", { name: "首屏预设模板" });
    await user.click(within(dialog).getByRole("button", { name: "教我做一遍" }));
    await user.click(within(dialog).getByRole("button", { name: /删除模板/u }));
    await user.click(within(dialog).getByRole("button", { name: "改造当前页面" }));
    expect(within(dialog).getAllByLabelText(/名称/u)[0]).toHaveValue("改造当前页面");
    await user.click(within(dialog).getByRole("button", { name: "完成" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]?.[0]).toEqual(DEFAULT_STARTER_TEMPLATES.slice(1));
  });
  it("retains edits and shows an error when saving fails", async () => {
    const user = userEvent.setup();
    render(
      <MessageList
        messages={[]}
        onSaveStarterTemplates={async () => {
          throw new Error("failed");
        }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "管理首屏预设模板" }));
    const dialog = screen.getByRole("dialog", { name: "首屏预设模板" });
    await user.click(within(dialog).getByRole("button", { name: "教我做一遍" }));
    await user.click(within(dialog).getByRole("button", { name: "完成" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("保存失败");
    await user.click(within(dialog).getByRole("button", { name: "教我做一遍" }));
    expect(within(dialog).getAllByLabelText(/名称/u)[0]).toHaveValue("教我做一遍");
  });
});
