import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UiRootProvider } from "../../platform/ui/ui-root";
import { ConversationModelControl } from "./ConversationModelControl";

describe("ConversationModelControl", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("loads remote models, filters with search, pins recent models, and switches reasoning effort", async () => {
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

      // Select filtered model -> persists to recent without shifting the open list.
      await user.click(screen.getByRole("option", { name: "claude-sonnet-4" }));
      expect(onChangeModel).toHaveBeenCalledWith("claude-sonnet-4");
      expect(screen.queryByText("最近使用")).toBeNull();

      // Type a custom model ID not in the list and press Enter.
      await user.type(search, "deepseek-reasoner{Enter}");
      expect(onChangeModel).toHaveBeenCalledWith("deepseek-reasoner");

      // Refresh button triggers a forced refresh.
      await user.click(screen.getByRole("button", { name: "刷新模型列表" }));
      await waitFor(() => expect(onLoadModels).toHaveBeenCalledWith({ refresh: true }));

      // Switch reasoning effort to high and back to default.
      await user.click(screen.getByRole("radio", { name: "高" }));
      expect(onChangeReasoningEffort).toHaveBeenCalledWith("high");

      await user.click(screen.getByRole("radio", { name: "默认" }));
      expect(onChangeReasoningEffort).toHaveBeenCalledWith(undefined);

      // Reopen popover -> recent section now appears, while "可用模型" still retains the model.
      await user.click(trigger);
      await user.click(trigger);
      expect(screen.getByText("最近使用")).toBeTruthy();
      expect(screen.getByText("可用模型")).toBeTruthy();
      expect(screen.getAllByRole("option", { name: "claude-sonnet-4" })).toHaveLength(2);
    } finally {
      portalHost.remove();
    }
  });
});
