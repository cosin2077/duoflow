import { fireEvent } from "@testing-library/react";
import type userEvent from "@testing-library/user-event";

export async function selectOption(
  user: ReturnType<typeof userEvent.setup>,
  control: HTMLElement,
  value: string,
) {
  await user.click(control);
  const root = control.getRootNode() as Document | ShadowRoot;
  const popup = root.querySelector(`#${CSS.escape(control.getAttribute("aria-controls") ?? "")}`);
  const option = [...(popup?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].find(
    (node) => node.dataset.value === value,
  );
  if (!option) throw new Error(`Missing select option: ${value}`);
  await user.click(option);
}

export function changeSelect(control: HTMLElement, value: string) {
  fireEvent.click(control);
  const option = [...control.ownerDocument.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (node) => node.dataset.value === value,
  );
  if (!option) throw new Error(`Missing select option: ${value}`);
  fireEvent.click(option);
}
