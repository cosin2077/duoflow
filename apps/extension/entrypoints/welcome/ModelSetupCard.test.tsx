// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { chromeExtensionSource } from "../../src/features/shell/source";
import { ModelSetupCard } from "./ModelSetupCard";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("shows the loading state while reading model configuration", () => {
  render(<ModelSetupCard providerConfigured={undefined} />);
  expect(screen.getByText("正在读取模型配置…")).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

it.each([
  [false, "连接模型"],
  [true, "管理模型"],
] as const)("%s routes model setup to the model section", (configured, label) => {
  const open = vi.spyOn(chromeExtensionSource, "openSettings").mockResolvedValue(undefined);
  render(<ModelSetupCard providerConfigured={configured} />);
  fireEvent.click(screen.getByRole("button", { name: label }));
  expect(open).toHaveBeenCalledExactlyOnceWith({ focus: "model" });
});

it("shows an error when the model settings cannot open", async () => {
  vi.spyOn(chromeExtensionSource, "openSettings").mockRejectedValue(new Error());
  render(<ModelSetupCard providerConfigured={false} />);
  fireEvent.click(screen.getByRole("button", { name: "连接模型" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("无法打开模型设置，请重试。");
});
