import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UiRootProvider } from "../../platform/ui/ui-root";
import {
  ConversationModelControl,
  resolveModelReasoningCapability,
} from "./ConversationModelControl";

describe("ConversationModelControl", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("loads remote models, closes popover on selection, pins recent models on reopen, and switches reasoning effort", async () => {
    const user = userEvent.setup();
    const onChangeModel = vi.fn(async () => undefined);
    const onChangeReasoningEffort = vi.fn(async () => undefined);
    const onLoadModels = vi.fn(async () => ({
      defaultModel: "gpt-5",
      models: ["gpt-5", "claude-sonnet-4", "gemini-2.5-pro", "o3-mini"],
      source: "remote" as const,
    }));
    const portalHost = document.createElement("div");
    portalHost.className = "wa-root";
    document.body.appendChild(portalHost);

    try {
      render(
        <UiRootProvider container={portalHost}>
          <ConversationModelControl
            defaultModel="gpt-5"
            availableModels={["gpt-5"]}
            onLoadModels={onLoadModels}
            onChangeModel={onChangeModel}
            onChangeReasoningEffort={onChangeReasoningEffort}
          />
        </UiRootProvider>,
      );

      const trigger = screen.getByRole("button", { name: /选择模型与思考强度：gpt-5/u });
      expect(trigger.textContent).toContain("gpt-5");
      await user.click(trigger);

      await waitFor(() => expect(onLoadModels).toHaveBeenCalledWith({ refresh: false }));
      await screen.findByRole("option", { name: "gemini-2.5-pro" });

      // Search filters the list.
      const search = screen.getByPlaceholderText("搜索模型或输入自定义 ID...");
      await user.type(search, "claude");
      expect(screen.getByRole("option", { name: "claude-sonnet-4" })).toBeTruthy();
      expect(screen.queryByRole("option", { name: "gemini-2.5-pro" })).toBeNull();

      // Selecting a model closes the popover cleanly and persists to recent.
      await user.click(screen.getByRole("option", { name: "claude-sonnet-4" }));
      expect(onChangeModel).toHaveBeenCalledWith("claude-sonnet-4");
      expect(screen.queryByRole("dialog")).toBeNull();

      // Reopen popover -> recent section now appears, while "可用模型" still retains the model.
      await user.click(trigger);
      expect(screen.getByText("最近使用")).toBeTruthy();
      expect(screen.getByText("可用模型")).toBeTruthy();
      expect(screen.getAllByRole("option", { name: "claude-sonnet-4" })).toHaveLength(2);

      // Type a custom model ID not in the list and press Enter -> selects and closes.
      const reopenedSearch = screen.getByPlaceholderText("搜索模型或输入自定义 ID...");
      await user.type(reopenedSearch, "deepseek-reasoner{Enter}");
      expect(onChangeModel).toHaveBeenCalledWith("deepseek-reasoner");
      expect(screen.queryByRole("dialog")).toBeNull();

      // Reopen to test refresh & reasoning effort toggles.
      await user.click(trigger);
      await user.click(screen.getByRole("button", { name: "刷新模型列表" }));
      await waitFor(() => expect(onLoadModels).toHaveBeenCalledWith({ refresh: true }));

      // Switch reasoning effort to high and back to default (stays open).
      await user.click(screen.getByRole("button", { name: "高" }));
      expect(onChangeReasoningEffort).toHaveBeenCalledWith("high");

      await user.click(screen.getByRole("button", { name: "默认" }));
      expect(onChangeReasoningEffort).toHaveBeenCalledWith(undefined);
    } finally {
      portalHost.remove();
    }
  });

  it("adapts reasoning effort options per model capability and resets incompatible effort on model switch", async () => {
    expect(resolveModelReasoningCapability("claude-opus-5-5-high")).toEqual({
      mode: "fixed",
      supported: [],
    });
    expect(resolveModelReasoningCapability("gpt-4o")).toEqual({
      mode: "unsupported",
      supported: [],
    });
    expect(resolveModelReasoningCapability("deepgram/flux-tts:free")).toEqual({
      mode: "unsupported",
      supported: [],
    });
    expect(resolveModelReasoningCapability("o3-mini")).toEqual({
      mode: "configurable",
      supported: ["low", "medium", "high"],
    });
    expect(resolveModelReasoningCapability("claude-opus-4-6-thinking")).toEqual({
      mode: "configurable",
      supported: ["low", "medium", "high"],
    });
    expect(resolveModelReasoningCapability("gateway::dsv4")).toEqual({
      mode: "configurable",
      supported: ["off", "low", "medium", "high"],
    });

    const user = userEvent.setup();
    const onChangeModel = vi.fn(async () => undefined);
    const onChangeReasoningEffort = vi.fn(async () => undefined);
    const portalHost = document.createElement("div");
    portalHost.className = "wa-root";
    document.body.appendChild(portalHost);

    try {
      const { rerender } = render(
        <UiRootProvider container={portalHost}>
          <ConversationModelControl
            defaultModel="gpt-5"
            modelOverride="gpt-5"
            reasoningEffort="off"
            availableModels={["gpt-5", "o3-mini", "claude-opus-5-5-high"]}
            onChangeModel={onChangeModel}
            onChangeReasoningEffort={onChangeReasoningEffort}
          />
        </UiRootProvider>,
      );

      await user.click(screen.getByRole("button", { name: /选择模型与思考强度/u }));
      // Switching from gpt-5 (effort="off") to o3-mini (no "off") resets effort to undefined.
      await user.click(screen.getByRole("option", { name: "o3-mini" }));
      expect(onChangeModel).toHaveBeenCalledWith("o3-mini");
      expect(onChangeReasoningEffort).toHaveBeenCalledWith(undefined);

      // Re-render with o3-mini active -> "关闭" is hidden, only 默认/低/中/高 shown.
      rerender(
        <UiRootProvider container={portalHost}>
          <ConversationModelControl
            defaultModel="gpt-5"
            modelOverride="o3-mini"
            availableModels={["gpt-5", "o3-mini", "claude-opus-5-5-high"]}
            onChangeModel={onChangeModel}
            onChangeReasoningEffort={onChangeReasoningEffort}
          />
        </UiRootProvider>,
      );
      await user.click(screen.getByRole("button", { name: /选择模型与思考强度/u }));
      expect(screen.queryByRole("button", { name: "关闭" })).toBeNull();
      expect(screen.getByRole("button", { name: "高" })).toBeTruthy();

      // Re-render with fixed-effort model -> shows fixed hint instead of radiogroup.
      rerender(
        <UiRootProvider container={portalHost}>
          <ConversationModelControl
            defaultModel="gpt-5"
            modelOverride="claude-opus-5-5-high"
            availableModels={["gpt-5", "o3-mini", "claude-opus-5-5-high"]}
            onChangeModel={onChangeModel}
            onChangeReasoningEffort={onChangeReasoningEffort}
          />
        </UiRootProvider>,
      );
      expect(screen.queryByRole("radiogroup")).toBeNull();
      expect(screen.getByText("该模型已内置固定思考强度")).toBeTruthy();
    } finally {
      portalHost.remove();
    }
  });
});
