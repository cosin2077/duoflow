import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createId } from "@web-assist/contracts";
import { afterEach, expect, it } from "vitest";
import { ConversationMenu } from "./ConversationMenu";

afterEach(cleanup);
it("renders the full cleaned history title while preserving stored title", () => {
  const stored = "## **这是超过九个字的完整历史会话名称";
  render(
    <ConversationMenu
      conversations={[{ runId: createId("run"), title: stored, status: "completed", updatedAt: 1 }]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "工作台" }));
  const title = screen.getByText("这是超过九个字的完整历史会话名称");
  expect(title).toHaveAttribute("title", "这是超过九个字的完整历史会话名称");
  expect(screen.getByRole("menuitem", { name: `切换到 ${stored}` })).toContainElement(title);
});
