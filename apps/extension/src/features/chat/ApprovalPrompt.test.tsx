import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ApprovalPrompt } from "./ApprovalPrompt";

afterEach(cleanup);

it("leads a page_commit approval with the site submission intent, keeping the risk code inside 技术信息", () => {
  render(
    <ApprovalPrompt
      call={
        {
          id: "call-1",
          name: "click_element",
          arguments: { idx: 3 },
          capability: { risk: "page-commit", effect: "提交页面数据" },
          approvalContext: {
            kind: "page_commit",
            action: "点击「Submit order」，提交表单到 httpbin.org/post",
            target: "button",
            formAction: "https://httpbin.org/post",
            method: "POST",
            fields: [{ name: "custname", value: "Ada" }],
          },
        } as never
      }
      onResolve={vi.fn()}
    />,
  );

  const lead = screen.getByText("将向此站提交");
  expect(lead).toBeVisible();
  expect(screen.getByText("点击「Submit order」，提交表单到 httpbin.org/post")).toBeVisible();
  expect(screen.getByText(/^站点 httpbin\.org/u)).toBeVisible();

  const technical = screen.getByText(/PAGE_COMMIT/u).closest("details");
  expect(technical).not.toBeNull();
  expect(within(technical!).getByText("技术信息")).toBeInTheDocument();
  expect(within(technical!).getByText(/click_element/u)).toBeInTheDocument();
  expect(within(technical!).getByText("custname")).toBeInTheDocument();

  expect(screen.getByRole("button", { name: "拒绝" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "批准并继续" })).toBeInTheDocument();
});

it("keeps the generic approval lead with the tool name and risk for non page_commit calls", () => {
  render(
    <ApprovalPrompt
      call={
        {
          id: "call-2",
          name: "run_js",
          arguments: { code: "return 1;" },
          capability: { risk: "high", effect: "在页面执行脚本" },
        } as never
      }
      onResolve={vi.fn()}
    />,
  );

  expect(screen.getByText("run_js")).toBeVisible();
  expect(screen.getByText(/high/u)).toBeVisible();
  expect(screen.getByRole("button", { name: "拒绝" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "批准并继续" })).toBeInTheDocument();
});
