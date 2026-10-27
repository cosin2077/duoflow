import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { ConversationPermission } from "./ConversationPermission";

afterEach(cleanup);
it("shows each permission mode and its consequences", async () => {
  const user = userEvent.setup();
  render(<ConversationPermission mode="guarded" onChange={async () => undefined} />);
  await user.click(screen.getByRole("button", { name: "会话运行权限：按需确认" }));
  expect(screen.getByRole("menuitemradio", { name: "只读" })).toHaveTextContent("仅允许读取");
  expect(screen.getByRole("menuitemradio", { name: "按需确认" })).toHaveTextContent(
    "提交、写入和代码需确认",
  );
  expect(screen.getAllByRole("menuitemradio")).toHaveLength(4);
  expect(screen.getByRole("menuitemradio", { name: "跟随全局设置" })).toHaveTextContent(
    "使用插件设置中的运行权限",
  );
  expect(screen.getByRole("menuitemradio", { name: "自动执行" })).toHaveTextContent(
    "部分原生能力仍需确认",
  );
});
