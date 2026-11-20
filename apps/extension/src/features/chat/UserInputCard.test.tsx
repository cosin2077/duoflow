import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CanonicalMessageSchema, createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UserInputCard } from "./UserInputCard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function message(kind: "form" | "card" = "form", password = false, targetUrl = location.href) {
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
      target: { tabId: 1, frameId: 0, documentId: "doc", url: targetUrl },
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
                required: true,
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
/**
 * jsdom marks every dispatched event untrusted (`dispatchEvent` clears the flag), and the card
 * deliberately ignores untrusted input, so a regression test has to reach the internal impl and
 * flip the flag before dispatching. Both objects are reached by symbol because jsdom keeps them
 * private on purpose.
 */
function implMatching(value: object, matches: (candidate: object) => boolean): object | undefined {
  for (const symbol of Object.getOwnPropertySymbols(value)) {
    const candidate = Reflect.get(value, symbol);
    if (typeof candidate === "object" && candidate !== null && matches(candidate)) return candidate;
  }
  return undefined;
}
function dispatchTrusted(target: Element, event: Event): void {
  const eventImpl = implMatching(event, (c) => typeof Reflect.get(c, "isTrusted") === "boolean");
  const targetImpl = implMatching(target, (c) => typeof Reflect.get(c, "_dispatch") === "function");
  if (!eventImpl || !targetImpl) throw new Error("jsdom internals are not reachable");
  Reflect.set(eventImpl, "isTrusted", true);
  Reflect.get(targetImpl, "_dispatch").call(targetImpl, eventImpl);
}
/** Answers the RPC round trip so assertions count real submissions, not the error-refresh call. */
function rpcResponder() {
  return vi.fn(async (request: { id: string }) => ({
    version: 1,
    id: request.id,
    ok: true,
    value: { messages: [] },
  }));
}
function pressTrustedEnter(target: Element, init: KeyboardEventInit & { keyCode?: number }): void {
  dispatchTrusted(
    target,
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
  );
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
  it("falls back to execCommand when copying a card action is denied", async () => {
    const source = message("card");
    const request = source.userInput;
    if (!request) throw new Error("missing user input request");
    const cardMessage = CanonicalMessageSchema.parse({
      ...source,
      userInput: {
        ...request,
        spec: {
          ...request.spec,
          actions: [{ id: "copy", label: "复制正文", type: "copy", text: "copied locally" }],
        },
      },
    });
    const writeText = vi.fn(async () => {
      throw new Error("clipboard permission denied");
    });
    const execCommand = vi.fn(() => true);
    const oldExecCommand = Object.getOwnPropertyDescriptor(document, "execCommand");
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: execCommand,
    });

    try {
      render(<UserInputCard message={cardMessage} onChange={() => undefined} />);
      await act(async () => {
        dispatchTrusted(
          screen.getByRole("button", { name: "复制正文" }),
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      });
      expect(writeText).toHaveBeenCalledWith("copied locally");
      expect(execCommand).toHaveBeenCalledWith("copy");
      expect(document.querySelector("textarea")).toBeNull();
      expect(screen.queryByText("复制失败")).toBeNull();
    } finally {
      if (oldExecCommand === undefined) Reflect.deleteProperty(document, "execCommand");
      else Object.defineProperty(document, "execCommand", oldExecCommand);
    }
  });
  it("keeps password delivery retryable without persisting the password after the page changes", async () => {
    const source = message("form", true);
    const original = source.userInput;
    if (!original) throw new Error("missing password request");
    const pagePassword = document.createElement("input");
    pagePassword.type = "password";
    pagePassword.id = "password";
    Object.defineProperty(pagePassword, "getClientRects", {
      configurable: true,
      value: () => [{ width: 120, height: 32 }],
    });
    document.body.append(pagePassword);

    let request = original;
    const rpc = vi.fn(
      async (call: { id: string; method: string; params: { command?: { type: string } } }) => {
        if (call.method === "agent.user-input.respond" && call.params.command?.type === "submit") {
          request = {
            ...request,
            status: "filling",
            revision: request.revision + 1,
            passwordStatus: { secret: { provided: true, filled: false } },
          };
          pagePassword.remove();
        }
        return {
          version: 1,
          id: call.id,
          ok: true,
          value: { messages: [{ ...source, userInput: request }] },
        };
      },
    );
    vi.stubGlobal("chrome", { runtime: { sendMessage: rpc } });

    const roots: ShadowRoot[] = [];
    const nativeAttachShadow = HTMLElement.prototype.attachShadow;
    const attachShadow = vi
      .spyOn(HTMLElement.prototype, "attachShadow")
      .mockImplementation(function (this: HTMLElement, init: ShadowRootInit) {
        const root = Reflect.apply(nativeAttachShadow, this, [init]) as ShadowRoot;
        roots.push(root);
        return root;
      });

    try {
      render(<UserInputCard message={source} onChange={() => undefined} />);
      const password = roots[0]?.querySelector<HTMLInputElement>("input[type=password]");
      if (!password) throw new Error("protected password control was not created");
      const canary = "synthetic-password-canary";
      password.value = canary;

      await act(async () => {
        dispatchTrusted(
          screen.getByRole("button", { name: "提交并继续" }),
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
        await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
      });

      await screen.findByRole("button", { name: "重新填写并继续" });
      expect(screen.getByRole("button", { name: "重新填写并继续" })).toHaveProperty(
        "disabled",
        false,
      );
      expect(screen.getByRole("alert").textContent).toContain("密码目标需唯一匹配");
      expect(password.value).toBe("");
      expect(JSON.stringify(rpc.mock.calls)).not.toContain(canary);
      expect(request.status).toBe("filling");
      expect(request.passwordStatus.secret).toEqual({ provided: true, filled: false });
    } finally {
      attachShadow.mockRestore();
    }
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
describe("IME composition", () => {
  it("does not submit the Enter that confirms an IME candidate", async () => {
    const send = rpcResponder();
    vi.stubGlobal("chrome", { runtime: { sendMessage: send } });
    render(<UserInputCard message={message()} onChange={() => undefined} />);
    const input = screen.getByLabelText("姓名");
    await act(async () => {
      fireEvent.compositionStart(input);
      // A real browser marks the confirming keydown as composing...
      pressTrustedEnter(input, { isComposing: true });
      // ...while some engines leave isComposing false and only report keyCode 229.
      pressTrustedEnter(input, { keyCode: 229 });
    });
    await act(async () => {});
    expect(send).not.toHaveBeenCalled();
    // Once composition ends the same key must submit again, so the guard cannot swallow Enter.
    await act(async () => {
      fireEvent.compositionEnd(input);
      pressTrustedEnter(input, {});
    });
    await act(async () => {});
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("still submits a trusted Enter outside composition", async () => {
    const send = rpcResponder();
    vi.stubGlobal("chrome", { runtime: { sendMessage: send } });
    render(<UserInputCard message={message()} onChange={() => undefined} />);
    const input = screen.getByLabelText("姓名");
    await act(async () => {
      pressTrustedEnter(input, {});
    });
    await act(async () => {});
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "agent.user-input.respond",
        params: expect.objectContaining({
          command: expect.objectContaining({ type: "submit", values: { name: "fixture" } }),
        }),
      }),
    );
  });
});
describe("card draft persistence", () => {
  it("debounces one draft RPC per burst instead of one per keystroke", async () => {
    const send = rpcResponder();
    vi.stubGlobal("chrome", { runtime: { sendMessage: send } });
    render(<UserInputCard message={message("card")} onChange={() => undefined} />);
    const input = screen.getByLabelText("姓名") as HTMLInputElement;
    const type = (value: string) => {
      // jsdom clears isTrusted on dispatch, and the card rejects untrusted input by design.
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, value);
      dispatchTrusted(input, new Event("input", { bubbles: true }));
      dispatchTrusted(input, new Event("change", { bubbles: true }));
    };
    await act(async () => {
      type("张三");
      type("张三丰");
      type("张三丰a");
    });
    // Nothing is sent inside the debounce window: the respond RPC returns a whole snapshot.
    expect(send).not.toHaveBeenCalled();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "agent.user-input.respond",
        params: expect.objectContaining({
          command: expect.objectContaining({ type: "draft", values: { name: "张三丰a" } }),
        }),
      }),
    );
  });
});

describe("password fields hosted outside the target page", () => {
  const sidePanel = () =>
    vi.stubGlobal("location", {
      protocol: "chrome-extension:",
      href: "chrome-extension://extension-id/sidepanel.html",
      origin: "chrome-extension://extension-id",
    });
  it("never renders a password control when direct page messaging is unavailable", () => {
    sidePanel();
    const view = render(
      <UserInputCard
        message={message("form", true, "https://example.com/account")}
        onChange={() => undefined}
      />,
    );
    expect(view.container.querySelector('[data-password-field="secret"]')).toBeNull();
    expect(screen.getByText(/当前无法直接连接目标网页完成密码填写/u)).toBeTruthy();
  });
  it("blames the unavailable link instead of claiming the target page changed", async () => {
    sidePanel();
    const send = rpcResponder();
    vi.stubGlobal("chrome", { runtime: { sendMessage: send } });
    render(
      <UserInputCard
        message={message("form", true, "https://example.com/account")}
        onChange={() => undefined}
      />,
    );
    await act(async () => {
      dispatchTrusted(
        screen.getByRole("button", { name: "提交并继续" }),
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    await act(async () => {});
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("当前无法直接连接目标网页完成密码填写");
    expect(alert.textContent).not.toContain("密码目标页面已变化");
  });
  it("fills protected password fields directly from Side Panel via documentId without sending plaintext to RPC", async () => {
    sidePanel();
    const original = message("form", true, "https://example.com/account");
    const request = original.userInput;
    if (!request) throw new Error("Expected userInput in test fixture");
    const rpcCalls: unknown[] = [];
    const runtimeSend = vi.fn(
      async (rpc: { id: string; method: string; params: Record<string, unknown> }) => {
        rpcCalls.push(rpc);
        const command = rpc.params.command as {
          type: string;
          provided?: string[];
          filled?: string[];
        };
        if (command.type === "submit") {
          return {
            version: 1,
            id: rpc.id,
            ok: true,
            value: {
              messages: [
                {
                  ...original,
                  userInput: {
                    ...request,
                    status: "filling",
                    revision: 1,
                    passwordStatus: { secret: { provided: true, filled: false } },
                  },
                },
              ],
            },
          };
        }
        return {
          version: 1,
          id: rpc.id,
          ok: true,
          value: {
            messages: [
              {
                ...original,
                userInput: {
                  ...request,
                  status: "submitted",
                  revision: 2,
                  passwordStatus: { secret: { provided: true, filled: true } },
                },
              },
            ],
          },
        };
      },
    );
    const tabSend = vi.fn(async () => ({ ok: true, filled: ["secret"] }));
    vi.stubGlobal("chrome", {
      runtime: { sendMessage: runtimeSend },
      tabs: { sendMessage: tabSend, update: vi.fn(async () => undefined) },
      windows: { update: vi.fn(async () => undefined) },
    });
    const roots: ShadowRoot[] = [];
    const originalAttach = Element.prototype.attachShadow;
    vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (this: Element, init) {
      const root = originalAttach.call(this, init);
      roots.push(root);
      return root;
    });

    render(<UserInputCard message={original} onChange={() => undefined} />);
    const password = roots[0]?.querySelector<HTMLInputElement>("input[type=password]");
    if (!password) throw new Error("Side Panel protected password input did not mount");
    const canary = "sidepanel-direct-secret-999";
    password.value = canary;

    await act(async () => {
      dispatchTrusted(
        screen.getByRole("button", { name: "提交并继续" }),
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    await act(async () => {});

    expect(tabSend).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        type: "wa.protected-field.fill",
        expectedUrl: "https://example.com/account",
      }),
      { frameId: 0 },
    );
    expect(JSON.stringify(rpcCalls)).not.toContain(canary);
    expect(password.value).toBe("");
    expect(screen.getByRole("status").textContent).toContain("已提交");
  });
});
