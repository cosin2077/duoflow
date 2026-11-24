import { PRODUCT_NAME } from "@web-assist/brand";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageAgentFab } from "./PageAgentFab";
import { derivePageAgentLauncherState } from "./page-agent-launcher";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("native agent FAB expanded state", () => {
  it("marks the anchor as expanded so the page CSS can retire the FAB while the panel is open", () => {
    const view = render(
      <PageAgentFab
        position={{ x: 24, y: 32 }}
        status={derivePageAgentLauncherState([])}
        expanded
        hiddenTab={false}
        holdReady={false}
        onPositionChange={vi.fn()}
        onToggle={vi.fn()}
        onTools={vi.fn()}
      />,
    );
    const anchor = view.container.querySelector(".wa-fab-anchor");
    expect(anchor).not.toBeNull();
    expect(anchor).toHaveAttribute("data-expanded");
  });

  it("keeps the FAB interactive when the panel is closed", () => {
    const view = render(
      <PageAgentFab
        position={{ x: 24, y: 32 }}
        status={derivePageAgentLauncherState([])}
        expanded={false}
        hiddenTab={false}
        holdReady={false}
        onPositionChange={vi.fn()}
        onToggle={vi.fn()}
        onTools={vi.fn()}
      />,
    );
    const anchor = view.container.querySelector(".wa-fab-anchor");
    expect(anchor).not.toHaveAttribute("data-expanded");
    expect(screen.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeInTheDocument();
  });
});
