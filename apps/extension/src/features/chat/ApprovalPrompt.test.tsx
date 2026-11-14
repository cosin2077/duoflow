import "@testing-library/jest-dom/vitest";
import { cleanup, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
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
  if (!technical) throw new Error("Missing technical approval details");
  expect(within(technical).getByText("技术信息")).toBeInTheDocument();
  expect(within(technical).getByText(/click_element/u)).toBeInTheDocument();
  expect(within(technical).getByText("custname")).toBeInTheDocument();

  expect(screen.getByRole("button", { name: "拒绝" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "批准并继续" })).toBeInTheDocument();
});

it("presents a custom tool approval in plain language and keeps enums and JSON in technical details", () => {
  const onResolve = vi.fn();
  render(
    <ApprovalPrompt
      call={
        {
          id: "call-2",
          name: "review_constant",
          arguments: { value: 731 },
          capability: { risk: "critical", effect: "external-write", scope: "page" },
        } as never
      }
      onResolve={onResolve}
    />,
  );

  const approval = screen.getByRole("region", { name: "Agent 请求权限" });
  const primaryCopy = approval.cloneNode(true) as HTMLElement;
  primaryCopy.querySelector(".wa-approval-technical")?.remove();
  expect(within(approval).getByText("运行工具 review_constant")).toBeVisible();
  expect(within(approval).getByText("当前网页 · 极高风险")).toBeVisible();
  expect(within(approval).getByText(/可能对页面、文件或外部服务造成影响/u)).toBeVisible();
  expect(primaryCopy).not.toHaveTextContent("critical");
  expect(primaryCopy).not.toHaveTextContent("external-write");

  const technical = within(approval).getByText("技术信息").closest("details");
  if (!technical) throw new Error("Missing technical approval details");
  const technicalContent = within(technical);
  expect(
    technicalContent.getByText(/review_constant.*critical.*external-write/u),
  ).toBeInTheDocument();
  expect(technicalContent.getByText(/731/u)).toBeInTheDocument();

  fireEvent.click(within(approval).getByRole("button", { name: "拒绝" }));
  expect(onResolve).toHaveBeenCalledWith("reject");
  fireEvent.click(within(approval).getByRole("button", { name: "批准并继续" }));
  expect(onResolve).not.toHaveBeenCalledWith("approve", "once");
});

it("prevents repeated and IME approval keys from activating either approval button", () => {
  const onResolve = vi.fn();
  render(
    <ApprovalPrompt
      call={
        {
          id: "call-key-protection",
          name: "manage_scripts",
          arguments: { action: "create" },
          capability: { risk: "high", effect: "external-write", scope: "local" },
        } as never
      }
      allowConversation
      onResolve={onResolve}
    />,
  );

  const targets = [
    screen.getByRole("button", { name: "批准并继续" }),
    screen.getByRole("button", { name: "本会话允许" }),
  ];
  for (const target of targets) {
    for (const init of [
      { key: "Enter", repeat: true },
      { key: " ", repeat: true },
      { key: "Enter", isComposing: true },
      { key: "Enter", keyCode: 229 },
    ]) {
      const event = createEvent.keyDown(target, init);
      fireEvent(target, event);
      expect(event.defaultPrevented).toBe(true);
    }
  }
  expect(onResolve).not.toHaveBeenCalled();
});

it("labels a callable script as saved code and identifies it without exposing technical context up front", () => {
  render(
    <ApprovalPrompt
      call={
        {
          id: "call-3",
          name: "call_script",
          arguments: { id: "script-17", expectedRevision: 4, args: {} },
          capability: { risk: "critical", effect: "external-write", scope: "page" },
          approvalContext: {
            kind: "callable_script",
            scriptId: "script-17",
            revision: 4,
            sourceHash: `sha256:${"a".repeat(64)}`,
            documentId: "document-1",
            url: "https://example.test/",
          },
        } as never
      }
      onResolve={vi.fn()}
    />,
  );

  const approval = screen.getByRole("region", { name: "Agent 请求权限" });
  const primaryCopy = approval.cloneNode(true) as HTMLElement;
  primaryCopy.querySelector(".wa-approval-technical")?.remove();
  expect(within(approval).getByText("运行已保存的脚本")).toBeVisible();
  expect(within(approval).getByText("脚本标识：script-17 · 已保存版本 4")).toBeVisible();
  expect(primaryCopy).not.toHaveTextContent("sha256:");
  const technical = within(approval).getByText("技术信息").closest("details");
  if (!technical) throw new Error("Missing technical approval details");
  const technicalContent = within(technical);
  expect(technicalContent.getByText(/sha256:/u)).toBeInTheDocument();
  expect(technicalContent.getByText(/document-1/u)).toBeInTheDocument();
});

it("does not repeat the site when the action sentence already names it", () => {
  render(
    <ApprovalPrompt
      call={
        {
          id: "call-root-host",
          name: "click_element",
          arguments: { idx: 2 },
          capability: { risk: "page-commit", effect: "提交页面数据" },
          approvalContext: {
            kind: "page_commit",
            action: "点击「查询」，提交查询到 127.0.0.1:4173",
            target: "button",
            formAction: "http://127.0.0.1:4173/",
            method: "GET",
            fields: [],
          },
        } as never
      }
      onResolve={vi.fn()}
    />,
  );

  const approval = screen.getByRole("region", { name: "Agent 请求权限" });
  const target = approval.querySelector(".wa-approval-target");
  if (!target) throw new Error("Missing page_commit target copy");
  expect(target.textContent).toBe("点击「查询」，提交查询到 127.0.0.1:4173");
  expect(approval.querySelector(".wa-approval-site")).toBeNull();
});
