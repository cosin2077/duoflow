import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CanonicalMessageSchema, createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UserInputCard } from "./UserInputCard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function message(kind: "form" | "card" = "form", password = false) {
  const conversationId = createId("conversation");
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId,
    role: "system",
    kind: "notice",
    noticeLevel: "info",
    content: "等待",
    createdAt: 1,
    updatedAt: 1,
    userInput: {
      id: createId("tool"),
      kind,
      conversationId,
      runId: createId("run"),
      taskCycleId: createId("message"),
      target: { tabId: 1, frameId: 0, documentId: "doc", url: location.href },
      status: "pending",
      revision: 0,
      spec: {
        title: "测试交互",
        fields: password
          ? [
              {
                id: "secret",
                type: "password",
                label: "本地密码",
                target: { selector: "#password" },
              },
            ]
          : [{ id: "name", type: "text", label: "姓名", default: "fixture" }],
        ...(kind === "card"
          ? {
              tabs: [
                { id: "first", label: "第一项", content: "A" },
                { id: "second", label: "第二项", content: "B" },
              ],
              actions: [{ id: "change", label: "变更正文", type: "set_text", text: "changed" }],
            }
          : {}),
      },
      activeTab: kind === "card" ? "first" : "",
    },
  });
}
describe("trusted conversation interaction", () => {
  it("refuses synthetic submit, native requestSubmit and programmatic button activation", async () => {
    const send = vi.fn();
    vi.stubGlobal("chrome", { runtime: { sendMessage: send } });
    const view = render(<UserInputCard message={message()} onChange={() => undefined} />);
    const form = view.container.querySelector("form");
    if (!form) throw new Error("no form");
    fireEvent.submit(form);
    act(() => form.requestSubmit());
    fireEvent.click(screen.getByRole("button", { name: "提交并继续" }));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await act(async () => {});
    expect(send).not.toHaveBeenCalled();
  });
  it("refuses synthetic tab, card action and input changes", async () => {
    const send = vi.fn();
    vi.stubGlobal("chrome", { runtime: { sendMessage: send } });
    render(<UserInputCard message={message("card")} onChange={() => undefined} />);
    fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "synthetic" } });
    fireEvent.blur(screen.getByLabelText("姓名"));
    fireEvent.click(screen.getByRole("tab", { name: "第二项" }));
    fireEvent.keyDown(screen.getByRole("tab", { name: "第一项" }), { key: "End" });
    fireEvent.click(screen.getByRole("button", { name: "变更正文" }));
    await act(async () => {});
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: "第一项" }).getAttribute("aria-selected")).toBe("true");
  });
  it("keeps password controls outside the surrounding open DOM", () => {
    const view = render(
      <UserInputCard message={message("form", true)} onChange={() => undefined} />,
    );
    const host = view.container.querySelector('[data-password-field="secret"]');
    expect(host).toBeTruthy();
    expect(host?.shadowRoot).toBeNull();
    expect(view.container.querySelector('input[type="password"]')).toBeNull();
  });
});
