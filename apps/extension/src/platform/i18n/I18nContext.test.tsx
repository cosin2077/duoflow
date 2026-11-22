// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { createId, type RunId, type ToolCallId, ToolCallSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalPrompt } from "../../features/chat/ApprovalPrompt";
import { I18nProvider } from "./I18nContext";

afterEach(cleanup);

function makeCall() {
  return ToolCallSchema.parse({
    id: createId("tool") as ToolCallId,
    runId: createId("run") as RunId,
    idempotencyKey: "idem_1",
    name: "save_memory",
    arguments: { content: "hello" },
    definitionDigest: "a".repeat(64),
    capability: {
      effect: "reversible-write",
      scope: "local",
      risk: "medium",
      executor: "background",
      replay: "never",
      permissions: [],
    },
    status: "planned",
    artifactIds: [],
    createdAt: 1_000,
    updatedAt: 1_000,
  });
}

describe("I18nProvider runtime locale switching", () => {
  it("renders ApprovalPrompt in zh-CN and switches cleanly to en", () => {
    const call = makeCall();
    const { rerender } = render(
      <I18nProvider preference="zh-CN">
        <ApprovalPrompt call={call} onResolve={vi.fn()} compact />
      </I18nProvider>,
    );
    expect(screen.getByText("Agent 请求权限")).toBeTruthy();
    expect(screen.getByText("待确认")).toBeTruthy();
    expect(screen.getByText("本机数据 · 中风险")).toBeTruthy();
    expect(screen.getByRole("button", { name: "拒绝" })).toBeTruthy();
    expect(screen.getByText("允许")).toBeTruthy();

    rerender(
      <I18nProvider preference="en">
        <ApprovalPrompt call={call} onResolve={vi.fn()} compact />
      </I18nProvider>,
    );
    expect(screen.getByText("Agent permission request")).toBeTruthy();
    expect(screen.getByText("Pending")).toBeTruthy();
    expect(screen.getByText("Local data · Medium risk")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deny" })).toBeTruthy();
    expect(screen.getByText("Allow")).toBeTruthy();
  });
});
