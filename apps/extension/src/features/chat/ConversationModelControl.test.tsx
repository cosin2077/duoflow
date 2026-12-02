import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { UiRootProvider } from "../../platform/ui/ui-root";
import { ConversationModelControl } from "./ConversationModelControl";

describe("ConversationModelControl", () => {
  it("opens a compact popover to switch models, apply a custom model, and select reasoning effort", async () => {
    const user = userEvent.setup();
    const onChangeModel = vi.fn(async () => undefined);
    const onChangeReasoningEffort = vi.fn(async () => undefined);
    const portalHost = document.createElement("div");
    portalHost.className = "wa-root";
    document.body.appendChild(portalHost);

    try {
      render(
        <UiRootProvider container={portalHost}>
          <ConversationModelControl
            defaultModel="gpt-5"
            availableModels={["gpt-5", "claude-sonnet-4"]}
            onChangeModel={onChangeModel}
            onChangeReasoningEffort={onChangeReasoningEffort}
          />
        </UiRootProvider>,
      );

      const trigger = screen.getByRole("button", { name: /选择模型与思考强度：gpt-5/u });
      expect(trigger.textContent).toContain("gpt-5");
      await user.click(trigger);

      // Select another configured model.
      await user.click(screen.getByRole("option", { name: "claude-sonnet-4" }));
      expect(onChangeModel).toHaveBeenCalledWith("claude-sonnet-4");

      // Enter a custom model ID and apply.
      const input = screen.getByPlaceholderText("输入自定义模型 ID，回车确认");
      await user.type(input, "deepseek-reasoner{Enter}");
      expect(onChangeModel).toHaveBeenCalledWith("deepseek-reasoner");

      // Switch reasoning effort to high.
      await user.click(screen.getByRole("radio", { name: "高" }));
      expect(onChangeReasoningEffort).toHaveBeenCalledWith("high");

      // Switch reasoning effort back to default (undefined).
      await user.click(screen.getByRole("radio", { name: "默认" }));
      expect(onChangeReasoningEffort).toHaveBeenCalledWith(undefined);
    } finally {
      portalHost.remove();
    }
  });
});
