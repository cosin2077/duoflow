import { createId } from "@duoflow/contracts";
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

    publishShellCommand({ type: "duoflow.shell.open" });
    publishShellCommand({ type: "duoflow.shell.toggle" });
    publishShellCommand({ type: "duoflow.shell.notify", message: "通知", kind: "error" });
    publishShellCommand({ type: "duoflow.shell.ask-ui", question: "提问" });
    publishShellCommand({ type: "duoflow.shell.ask-selection", selectionText: "选区" });
    publishShellCommand({ type: "duoflow.shell.translate-selection", selectionText: "选区" });
    publishShellCommand({ type: "duoflow.shell.highlight-selection", selectionText: "选区" });
    publishShellCommand({ type: "duoflow.shell.reveal-text", text: "原文片段" });
    unsubscribe();

    expect(listener.mock.calls.map(([detail]) => detail.type)).toEqual([
      "duoflow.shell.open",
      "duoflow.shell.toggle",
      "duoflow.shell.notify",
      "duoflow.shell.ask-ui",
      "duoflow.shell.ask-selection",
      "duoflow.shell.translate-selection",
      "duoflow.shell.highlight-selection",
      "duoflow.shell.reveal-text",
    ]);
  });

  it("stops delivering after unsubscribe", () => {
    const listener = vi.fn();
    subscribeShellCommands(listener)();

    publishShellCommand({ type: "duoflow.shell.open" });

    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps dispatching to later subscribers when one unsubscribes mid-dispatch", () => {
    const later = vi.fn();
    const unsubscribeFirst = subscribeShellCommands(() => unsubscribeFirst());
    const unsubscribeLater = subscribeShellCommands(later);

    publishShellCommand({ type: "duoflow.shell.open" });
    unsubscribeLater();

    expect(later).toHaveBeenCalledOnce();
  });
});

describe("parseShellCommandDetail", () => {
  const askUi = {
    type: "duoflow.shell.ask-ui",
    question: "  页面提问  ",
  };

  it("accepts each shell command shape and trims text fields", () => {
    expect(parseShellCommandDetail({ type: "duoflow.shell.open" })).toEqual({
      type: "duoflow.shell.open",
    });
    expect(parseShellCommandDetail(askUi)).toEqual({
      type: "duoflow.shell.ask-ui",
      question: "页面提问",
    });
    expect(parseShellCommandDetail({ type: "duoflow.shell.notify", message: "通知" })).toEqual({
      type: "duoflow.shell.notify",
      message: "通知",
      kind: "info",
    });
    expect(
      parseShellCommandDetail({ type: "duoflow.shell.notify", message: "通知", kind: "error" }),
    ).toEqual({ type: "duoflow.shell.notify", message: "通知", kind: "error" });
    expect(
      parseShellCommandDetail({
        type: "duoflow.shell.notify",
        message: "通知",
        kind: "warning",
      }),
    ).toEqual({ type: "duoflow.shell.notify", message: "通知", kind: "warning" });
    expect(
      parseShellCommandDetail({ type: "duoflow.shell.ask-selection", selectionText: "选区" }),
    ).toEqual({ type: "duoflow.shell.ask-selection", selectionText: "选区" });
    expect(
      parseShellCommandDetail({
        type: "duoflow.shell.reveal-text",
        text: "  定位文本  ",
        prefix: " 前文 ",
        suffix: " 后文 ",
      }),
    ).toEqual({
      type: "duoflow.shell.reveal-text",
      text: "定位文本",
      prefix: "前文",
      suffix: "后文",
    });
    expect(
      parseShellCommandDetail({ type: "duoflow.shell.reveal-text", text: "   " }),
    ).toBeUndefined();
  });

  it("retains only a valid conversation id on page UI follow-up commands", () => {
    const conversationId = createId("conversation");
    const ownerRunId = createId("run");
    expect(
      parseShellCommandDetail({
        type: "duoflow.shell.ask-ui",
        question: "提问",
        conversationId,
        ownerRunId,
      }),
    ).toEqual({ type: "duoflow.shell.ask-ui", question: "提问", conversationId, ownerRunId });
    expect(
      parseShellCommandDetail({
        type: "duoflow.shell.ask-ui",
        question: "提问",
        conversationId: "not-a-conversation-id",
      }),
    ).toBeUndefined();
    expect(
      parseShellCommandDetail({
        type: "duoflow.shell.ask-ui",
        question: "提问",
        ownerRunId,
      }),
    ).toBeUndefined();
    expect(
      parseShellCommandDetail({
        type: "duoflow.shell.ask-ui",
        question: "提问",
        conversationId,
        ownerRunId: "not-a-run-id",
      }),
    ).toBeUndefined();
  });

  it("rejects unknown, malformed, and empty commands instead of defaulting them", () => {
    expect(parseShellCommandDetail(null)).toBeUndefined();
    expect(parseShellCommandDetail("duoflow.shell.open")).toBeUndefined();
    expect(parseShellCommandDetail({})).toBeUndefined();
    expect(parseShellCommandDetail({ type: "duoflow.shell.unknown" })).toBeUndefined();
    expect(
      parseShellCommandDetail({ type: "duoflow.shell.ask-ui", question: "   " }),
    ).toBeUndefined();
    expect(parseShellCommandDetail({ type: "duoflow.shell.ask-ui", question: 1 })).toBeUndefined();
    expect(parseShellCommandDetail({ type: "duoflow.shell.notify", message: "" })).toBeUndefined();
  });

  it("never returns a forged prototype value as a command", () => {
    expect(parseShellCommandDetail(Object.create({ type: "duoflow.shell.open" }))).toBeUndefined();
  });
});
