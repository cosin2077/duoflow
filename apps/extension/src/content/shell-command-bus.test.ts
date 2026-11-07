import { createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  parseShellCommandDetail,
  publishShellCommand,
  subscribeShellCommands,
} from "./shell-command-bus";

describe("shell command bus", () => {
  it("delivers every shell command to subscribers", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeShellCommands(listener);

    publishShellCommand({ type: "web-assist.shell.open" });
    publishShellCommand({ type: "web-assist.shell.toggle" });
    publishShellCommand({ type: "web-assist.shell.notify", message: "通知", kind: "error" });
    publishShellCommand({ type: "web-assist.shell.ask-ui", question: "提问" });
    publishShellCommand({ type: "web-assist.shell.ask-selection", selectionText: "选区" });
    publishShellCommand({ type: "web-assist.shell.translate-selection", selectionText: "选区" });
    publishShellCommand({ type: "web-assist.shell.highlight-selection", selectionText: "选区" });
    unsubscribe();

    expect(listener.mock.calls.map(([detail]) => detail.type)).toEqual([
      "web-assist.shell.open",
      "web-assist.shell.toggle",
      "web-assist.shell.notify",
      "web-assist.shell.ask-ui",
      "web-assist.shell.ask-selection",
      "web-assist.shell.translate-selection",
      "web-assist.shell.highlight-selection",
    ]);
  });

  it("stops delivering after unsubscribe", () => {
    const listener = vi.fn();
    subscribeShellCommands(listener)();

    publishShellCommand({ type: "web-assist.shell.open" });

    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps dispatching to later subscribers when one unsubscribes mid-dispatch", () => {
    const later = vi.fn();
    const unsubscribeFirst = subscribeShellCommands(() => unsubscribeFirst());
    const unsubscribeLater = subscribeShellCommands(later);

    publishShellCommand({ type: "web-assist.shell.open" });
    unsubscribeLater();

    expect(later).toHaveBeenCalledOnce();
  });
});

describe("parseShellCommandDetail", () => {
  const askUi = {
    type: "web-assist.shell.ask-ui",
    question: "  页面提问  ",
  };

  it("accepts each shell command shape and trims text fields", () => {
    expect(parseShellCommandDetail({ type: "web-assist.shell.open" })).toEqual({
      type: "web-assist.shell.open",
    });
    expect(parseShellCommandDetail(askUi)).toEqual({
      type: "web-assist.shell.ask-ui",
      question: "页面提问",
    });
    expect(parseShellCommandDetail({ type: "web-assist.shell.notify", message: "通知" })).toEqual({
      type: "web-assist.shell.notify",
      message: "通知",
      kind: "info",
    });
    expect(
      parseShellCommandDetail({ type: "web-assist.shell.notify", message: "通知", kind: "error" }),
    ).toEqual({ type: "web-assist.shell.notify", message: "通知", kind: "error" });
    expect(
      parseShellCommandDetail({
        type: "web-assist.shell.notify",
        message: "通知",
        kind: "warning",
      }),
    ).toEqual({ type: "web-assist.shell.notify", message: "通知", kind: "warning" });
    expect(
      parseShellCommandDetail({ type: "web-assist.shell.ask-selection", selectionText: "选区" }),
    ).toEqual({ type: "web-assist.shell.ask-selection", selectionText: "选区" });
  });

  it("retains only a valid conversation id on page UI follow-up commands", () => {
    const conversationId = createId("conversation");
    const ownerRunId = createId("run");
    expect(
      parseShellCommandDetail({
        type: "web-assist.shell.ask-ui",
        question: "提问",
        conversationId,
        ownerRunId,
      }),
    ).toEqual({ type: "web-assist.shell.ask-ui", question: "提问", conversationId, ownerRunId });
    expect(
      parseShellCommandDetail({
        type: "web-assist.shell.ask-ui",
        question: "提问",
        conversationId: "not-a-conversation-id",
      }),
    ).toBeUndefined();
    expect(
      parseShellCommandDetail({
        type: "web-assist.shell.ask-ui",
        question: "提问",
        ownerRunId,
      }),
    ).toBeUndefined();
    expect(
      parseShellCommandDetail({
        type: "web-assist.shell.ask-ui",
        question: "提问",
        conversationId,
        ownerRunId: "not-a-run-id",
      }),
    ).toBeUndefined();
  });

  it("rejects unknown, malformed, and empty commands instead of defaulting them", () => {
    expect(parseShellCommandDetail(null)).toBeUndefined();
    expect(parseShellCommandDetail("web-assist.shell.open")).toBeUndefined();
    expect(parseShellCommandDetail({})).toBeUndefined();
    expect(parseShellCommandDetail({ type: "web-assist.shell.unknown" })).toBeUndefined();
    expect(
      parseShellCommandDetail({ type: "web-assist.shell.ask-ui", question: "   " }),
    ).toBeUndefined();
    expect(
      parseShellCommandDetail({ type: "web-assist.shell.ask-ui", question: 1 }),
    ).toBeUndefined();
    expect(
      parseShellCommandDetail({ type: "web-assist.shell.notify", message: "" }),
    ).toBeUndefined();
  });

  it("never returns a forged prototype value as a command", () => {
    expect(
      parseShellCommandDetail(Object.create({ type: "web-assist.shell.open" })),
    ).toBeUndefined();
  });
});
