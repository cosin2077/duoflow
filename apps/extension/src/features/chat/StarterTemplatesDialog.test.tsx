import "@testing-library/jest-dom/vitest";
import { DEFAULT_STARTER_TEMPLATES, type StarterTemplate } from "@duoflow/contracts";
import { createTranslator } from "@duoflow/i18n";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageList } from "./MessageList";
import { starterTemplateVisual } from "./starter-template-visual";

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
    await user.click(within(dialog).getByRole("button", { name: "认知脚手架精学" }));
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
    await user.click(within(nextDialog).getByRole("button", { name: "精炼总结当前页面" }));
    await user.click(within(nextDialog).getByRole("button", { name: /删除模板/u }));
    await user.click(within(nextDialog).getByRole("button", { name: "深度调研当前主题" }));
    await user.click(within(nextDialog).getByRole("button", { name: /删除模板/u }));
    await user.click(within(nextDialog).getByRole("button", { name: "提取关键信息与要点" }));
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
    await user.click(within(dialog).getByRole("button", { name: "认知脚手架精学" }));
    await user.click(within(dialog).getByRole("button", { name: /删除模板/u }));
    await user.click(within(dialog).getByRole("button", { name: "精炼总结当前页面" }));
    expect(within(dialog).getAllByLabelText(/名称/u)[0]).toHaveValue("精炼总结当前页面");
    await user.click(within(dialog).getByRole("button", { name: "完成" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]?.[0]).toEqual(
      DEFAULT_STARTER_TEMPLATES.filter((item) => item.label !== "认知脚手架精学"),
    );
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
    await user.click(within(dialog).getByRole("button", { name: "认知脚手架精学" }));
    await user.click(within(dialog).getByRole("button", { name: "完成" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("保存失败");
    await user.click(within(dialog).getByRole("button", { name: "认知脚手架精学" }));
    expect(within(dialog).getAllByLabelText(/名称/u)[0]).toHaveValue("认知脚手架精学");
  });

  it("asks for confirmation before resetting customized starter templates to defaults", async () => {
    const user = userEvent.setup();
    const save = vi.fn(async (_templates: StarterTemplate[]) => undefined);
    render(<MessageList messages={[]} onSaveStarterTemplates={save} />);

    await user.click(screen.getByRole("button", { name: "管理首屏预设模板" }));
    const dialog = screen.getByRole("dialog", { name: "首屏预设模板" });

    // Customize first template
    await user.click(within(dialog).getByRole("button", { name: "认知脚手架精学" }));
    const firstName = within(dialog).getAllByLabelText(/名称/u)[0];
    if (!firstName) throw new Error("template name input missing");
    await user.clear(firstName);
    await user.type(firstName, "自定义模板");
    await user.click(within(dialog).getByRole("button", { name: "完成" }));

    // Clicking reset opens confirmation dialog
    await user.click(within(dialog).getByRole("button", { name: "恢复默认" }));
    const alertDialog = screen.getByRole("alertdialog", { name: "恢复默认预设模板？" });
    await user.click(within(alertDialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "自定义模板" })).toBeInTheDocument();

    // Confirming reset restores defaults
    await user.click(within(dialog).getByRole("button", { name: "恢复默认" }));
    const confirmDialog = screen.getByRole("alertdialog", { name: "恢复默认预设模板？" });
    await user.click(within(confirmDialog).getByRole("button", { name: "恢复默认" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "自定义模板" })).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "认知脚手架精学" })).toBeInTheDocument();
  });

  it("localizes every built-in starter template cleanly in English regardless of order", () => {
    const tEn = createTranslator("en");
    for (const [index, tpl] of DEFAULT_STARTER_TEMPLATES.entries()) {
      const visual = starterTemplateVisual(tpl.label, tpl.prompt, index, tEn);
      expect(visual.displayLabel).not.toMatch(/[\u4e00-\u9fff]/u);
      expect(visual.desc ?? "").not.toMatch(/[\u4e00-\u9fff]/u);
      expect(visual.displayPrompt).not.toMatch(/[\u4e00-\u9fff]/u);
    }
    expect(
      starterTemplateVisual(
        DEFAULT_STARTER_TEMPLATES[0].label,
        DEFAULT_STARTER_TEMPLATES[0].prompt,
        0,
        tEn,
      ).displayLabel,
    ).toBe("Summarize this page");
  });
});
