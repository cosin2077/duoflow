import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { UiRootProvider } from "../../platform/ui/ui-root";
import { RequestPreview } from "./RequestPreview";

describe("RequestPreview", () => {
  it("portals into the top-level UI root with backdrop, header, sandboxed iframe, and close actions", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const portalHost = document.createElement("div");
    portalHost.className = "wa-root";
    document.body.appendChild(portalHost);

    try {
      const { container } = render(
        <UiRootProvider container={portalHost}>
          <div className="wa-conversation-menu">
            <RequestPreview
              value={{ messages: [{ role: "user", content: "hi" }] }}
              onClose={onClose}
            />
          </div>
        </UiRootProvider>,
      );

      // Must portal out of the header's .wa-conversation-menu into the top-level UI root.
      expect(container.querySelector(".wa-dialog-backdrop")).toBeNull();
      const backdrop = portalHost.querySelector(".wa-dialog-backdrop");
      expect(backdrop).not.toBeNull();

      const dialog = screen.getByRole("dialog");
      expect(portalHost.contains(dialog)).toBe(true);
      const iframe = dialog.querySelector("iframe");
      expect(iframe?.getAttribute("sandbox")).toBe("");
      expect(iframe?.getAttribute("srcdoc")).toContain("background:#ffffff");

      // Clicking the backdrop closes the dialog.
      await user.click(backdrop as Element);
      expect(onClose).toHaveBeenCalledTimes(1);

      // Clicking the close button also closes the dialog.
      await user.click(screen.getByRole("button", { name: "关闭" }));
      expect(onClose).toHaveBeenCalledTimes(2);
    } finally {
      portalHost.remove();
    }
  });
});
