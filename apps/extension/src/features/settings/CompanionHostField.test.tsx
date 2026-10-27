import "@testing-library/jest-dom/vitest";

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { CompanionHostField } from "./CompanionHostField";

describe("CompanionHostField", () => {
  it("keeps an invalid host as a draft and explains why it was not saved", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(
      <CompanionHostField settings={{ hostName: "com.web_assist.companion" }} onSave={onSave} />,
    );
    const input = screen.getByLabelText("Native Messaging Host");
    await user.clear(input);
    await user.tab();
    expect(input).toHaveValue("");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Host 不能为空");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(onSave).not.toHaveBeenCalled();
    await user.type(input, "com.web_assist.review");
    await user.tab();
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ hostName: "com.web_assist.review" }));
  });
});
