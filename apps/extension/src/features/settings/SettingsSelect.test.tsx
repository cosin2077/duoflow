import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { SettingsSelect } from "./SettingsSelect";

afterEach(cleanup);
const options = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" },
];

it("starts at the first option when Home opens a closed list", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(<SettingsSelect ariaLabel="模式" value="b" options={options} onChange={onChange} />);
  screen.getByRole("combobox").focus();
  await user.keyboard("{Home}{Enter}");
  expect(onChange).toHaveBeenCalledWith("a");
});

it("opens one custom control, selects by keyboard and returns focus", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const { container } = render(
    <SettingsSelect ariaLabel="模式" value="a" options={options} onChange={onChange} />,
  );
  expect(container.querySelector("select")).toBeNull();
  const trigger = screen.getByRole("combobox", { name: "模式" });
  trigger.focus();
  await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(onChange).toHaveBeenCalledWith("b");
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});

it("dismisses on Escape, outside click and Tab without committing", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(
    <>
      <SettingsSelect ariaLabel="模式" value="a" options={options} onChange={onChange} />
      <button type="button">其他</button>
    </>,
  );
  const trigger = screen.getByRole("combobox", { name: "模式" });
  await user.click(trigger);
  await user.keyboard("{End}{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  await user.click(trigger);
  await user.click(screen.getByText("其他"));
  expect(screen.queryByRole("listbox")).toBeNull();
  await user.click(trigger);
  await user.tab();
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByText("其他")).toHaveFocus();
  expect(onChange).not.toHaveBeenCalled();
});

it("supports typeahead and closes when disabled", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const { rerender } = render(
    <SettingsSelect ariaLabel="模式" value="a" options={options} onChange={onChange} />,
  );
  await user.click(screen.getByRole("combobox"));
  await user.keyboard("b{Enter}");
  expect(onChange).toHaveBeenCalledWith("b");
  await user.click(screen.getByRole("combobox"));
  rerender(
    <SettingsSelect ariaLabel="模式" value="a" options={options} onChange={onChange} disabled />,
  );
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(screen.getByRole("combobox")).toBeDisabled();
});

it("skips disabled options and preserves an unknown saved value", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  render(
    <SettingsSelect
      ariaLabel="模式"
      value="retired"
      options={[...options, { value: "c", label: "Disabled", disabled: true }]}
      onChange={onChange}
    />,
  );
  const trigger = screen.getByRole("combobox");
  expect(trigger).toHaveTextContent("retired");
  await user.click(trigger);
  await user.keyboard("{End}{Enter}");
  expect(onChange).toHaveBeenCalledWith("b");
});
