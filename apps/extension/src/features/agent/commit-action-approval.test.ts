import { describe, expect, it, vi } from "vitest";
import { evaluateCommitActionApproval } from "./coordinate-click-approval";

const target = { tabId: 1, frameId: 0, documentId: "doc-1", url: "https://httpbin.org/forms/post" };
function call(name: string, args: Record<string, unknown>) {
  return { id: "call-1", name, arguments: args } as never;
}
const guarded = { mode: "guarded", site: "httpbin.org", target, source: "user" } as never;

describe("commit action approval (round 4 P0)", () => {
  it("requires approval for a submit click in guarded mode", async () => {
    const send = vi.fn(async () => ({
      risk: "page-commit",
      hit: "button",
      label: "Submit order",
      formAction: "https://httpbin.org/post",
      method: "POST",
      fields: [{ name: "custname", value: "Ada" }],
    }));
    await expect(
      evaluateCommitActionApproval(send, call("click_element", { idx: 3 }), guarded),
    ).resolves.toEqual({
      context: expect.objectContaining({
        kind: "page_commit",
        action: "点击「Submit order」，提交表单到 httpbin.org/post",
        fields: [{ name: "custname", value: "Ada" }],
      }),
    });
    expect(send).toHaveBeenCalledWith(
      target,
      expect.objectContaining({ type: "classifyTarget", index: 3 }),
    );
  });

  it("fails closed when the page cannot classify the target", async () => {
    const send = vi.fn(async () => {
      throw new Error("页面 RPC 调用失败");
    });
    await expect(
      evaluateCommitActionApproval(send, call("click_element", { idx: 3 }), guarded),
    ).resolves.toBe(true);
  });

  it("gates Enter but not other keys", async () => {
    const send = vi.fn(async () => ({ risk: "page-commit", hit: "input" }));
    await expect(
      evaluateCommitActionApproval(send, call("press_key", { idx: 2, key: "Enter" }), guarded),
    ).resolves.toMatchObject({ context: { kind: "page_commit" } });
    await expect(
      evaluateCommitActionApproval(send, call("press_key", { idx: 2, key: "ArrowDown" }), guarded),
    ).resolves.toBe(false);
  });

  it("allows reversible clicks and leaves autonomous / full access alone", async () => {
    const send = vi.fn(async () => ({ risk: "page-reversible", hit: "div" }));
    await expect(
      evaluateCommitActionApproval(send, call("click_element", { idx: 1 }), guarded),
    ).resolves.toBe(false);
    const commit = vi.fn(async () => ({ risk: "page-commit", hit: "button" }));
    await expect(
      evaluateCommitActionApproval(commit, call("click_element", { idx: 1 }), {
        ...(guarded as object),
        mode: "autonomous",
      } as never),
    ).resolves.toBe(false);
    await expect(
      evaluateCommitActionApproval(commit, call("click_element", { idx: 1 }), {
        ...(guarded as object),
        fullAccessEnabled: true,
      } as never),
    ).resolves.toBe(false);
  });
});

describe("page commit approval card", () => {
  it("summarises the action, target and form data for the user", async () => {
    const { toolApprovalDetails } = await import("../chat/tool-presentation");
    const text = toolApprovalDetails({
      name: "click_element",
      arguments: { idx: 3 },
      approvalContext: {
        kind: "page_commit",
        action: "点击「Submit order」，提交表单到 httpbin.org/post",
        target: "button",
        formAction: "https://httpbin.org/post",
        method: "POST",
        fields: [
          { name: "custname", value: "Ada" },
          { name: "password", value: "••••" },
        ],
      },
    } as never);
    expect(text).toContain("操作：点击「Submit order」");
    expect(text).toContain("提交地址：POST https://httpbin.org/post");
    expect(text).toContain("custname：Ada");
    expect(text).not.toContain("hunter2");
  });
});
