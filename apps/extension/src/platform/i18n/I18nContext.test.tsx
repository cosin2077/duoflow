// @vitest-environment jsdom

import { createId, type RunId, type ToolCallId, ToolCallSchema } from "@duoflow/contracts";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityBar } from "../../features/chat/ActivityBar";
import { ApprovalPrompt } from "../../features/chat/ApprovalPrompt";
import { ConversationPermission } from "../../features/chat/ConversationPermission";
import { StopConfirmBar } from "../../features/chat/StopConfirmBar";
import { PageAgentFab } from "../../features/notifications/PageAgentFab";
import { ChromeI18nProvider, I18nProvider, useI18n } from "./I18nContext";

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

  it("renders StopConfirmBar, ConversationPermission, ActivityBar, and PageAgentFab in en", () => {
    const inputRef = createRef<HTMLTextAreaElement>();
    render(
      <I18nProvider preference="en">
        <StopConfirmBar inputRef={inputRef} onCancel={vi.fn()} onConfirm={vi.fn()} />
        <ConversationPermission mode="guarded" onChange={vi.fn(async () => {})} />
        <ActivityBar status="running" />
        <PageAgentFab
          position={{ x: 24, y: 32 }}
          status={{
            state: "paused",
            phase: "attention",
            label: "Approval needed",
            outcome: undefined,
            approvals: 2,
            busy: false,
          }}
          expanded={false}
          hiddenTab={false}
          holdReady={false}
          onToggle={vi.fn()}
          onTools={vi.fn()}
          onPositionChange={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("Stop current task?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep running" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop task" })).toBeTruthy();
    expect(screen.getByText("Ask when needed")).toBeTruthy();
    expect(screen.getByText("Generating reply")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Open DuoFlow, Approval needed/u })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open custom tools settings" })).toBeTruthy();
  });

  it("syncs document.documentElement.lang only when syncDocumentLang is enabled", () => {
    document.documentElement.lang = "zh-CN";
    const { rerender } = render(
      <I18nProvider preference="en">
        <span>content</span>
      </I18nProvider>,
    );
    expect(document.documentElement.lang).toBe("zh-CN");

    rerender(
      <I18nProvider preference="en" syncDocumentLang>
        <span>extension page</span>
      </I18nProvider>,
    );
    expect(document.documentElement.lang).toBe("en");
  });

  it("updates ChromeI18nProvider immediately on duoflow.uiLocale.changed runtime broadcast", () => {
    let messageListener: ((message: unknown) => void) | undefined;
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: "test-ext",
        sendMessage: vi.fn(async () => ({})),
        onMessage: {
          addListener: vi.fn((fn: (message: unknown) => void) => {
            messageListener = fn;
          }),
          removeListener: vi.fn(),
        },
      },
      storage: {
        onChanged: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
    };
    function Probe() {
      const { t } = useI18n();
      return <span>{t("chat.newConversation")}</span>;
    }
    try {
      render(
        <ChromeI18nProvider initialPreference="zh-CN">
          <Probe />
        </ChromeI18nProvider>,
      );
      expect(screen.getByText("新建会话")).toBeTruthy();
      act(() => {
        messageListener?.({ type: "duoflow.uiLocale.changed", uiLocale: "en" });
      });
      expect(screen.getByText("New chat")).toBeTruthy();
    } finally {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });

  it("syncs data-wa-theme across extension document and isolated themeTargets on duoflow.uiTheme.changed", () => {
    let messageListener: ((message: unknown) => void) | undefined;
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: "test-ext",
        sendMessage: vi.fn(async () => ({})),
        onMessage: {
          addListener: vi.fn((fn: (message: unknown) => void) => {
            messageListener = fn;
          }),
          removeListener: vi.fn(),
        },
      },
      storage: {
        onChanged: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
    };
    const hostTarget = document.createElement("div");
    try {
      const { unmount } = render(
        <ChromeI18nProvider themeTargets={[hostTarget]}>
          <span>overlay</span>
        </ChromeI18nProvider>,
      );
      expect(hostTarget.getAttribute("data-wa-theme")).toBeNull();
      expect(document.documentElement.getAttribute("data-wa-theme")).toBeNull();

      act(() => {
        messageListener?.({ type: "duoflow.uiTheme.changed", uiTheme: "dark" });
      });
      expect(hostTarget.getAttribute("data-wa-theme")).toBe("dark");
      expect(document.documentElement.getAttribute("data-wa-theme")).toBeNull();

      act(() => {
        messageListener?.({ type: "duoflow.uiTheme.changed", uiTheme: "system" });
      });
      expect(hostTarget.getAttribute("data-wa-theme")).toBeNull();
      unmount();
    } finally {
      document.documentElement.removeAttribute("data-wa-theme");
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });
});
