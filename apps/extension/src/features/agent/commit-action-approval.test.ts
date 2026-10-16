import { createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { evaluateCommitActionApproval } from "./coordinate-click-approval";

const target = { tabId: 1, frameId: 0, documentId: "doc-1", url: "https://httpbin.org/forms/post" };
function call(name: string, args: Record<string, unknown>) {
  return { id: createId("call"), name, arguments: args } as never;
}
const guarded = { mode: "guarded", site: "httpbin.org", target, source: "user" } as never;

describe("commit action approval (round 4 P0)", () => {
  it("requires approval for a submit click in guarded mode", async () => {
    const send = vi.fn(async () => ({ risk: "page-commit", hit: "button" }));
    await expect(
      evaluateCommitActionApproval(send, call("click_element", { idx: 3 }), guarded),
    ).resolves.toBe(true);
    expect(send).toHaveBeenCalledWith(target, expect.objectContaining({ type: "classifyTarget", index: 3 }));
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
    ).resolves.toBe(true);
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
