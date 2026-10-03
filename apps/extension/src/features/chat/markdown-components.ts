import { type ComponentProps, createElement } from "react";
import type { ExtraProps } from "react-markdown";

export function MarkdownTable({
  node: _node,
  children,
  ...props
}: ComponentProps<"table"> & ExtraProps) {
  return createElement(
    "section",
    { className: "wa-table-scroll", tabIndex: 0, "aria-label": "表格，可横向滚动" },
    createElement("table", props, children),
  );
}
export function MarkdownTableHeader({
  node: _node,
  style,
  ...props
}: ComponentProps<"th"> & ExtraProps) {
  return createElement("th", {
    ...props,
    scope: "col",
    style: { ...style, textAlign: style?.textAlign ?? "left" },
  });
}
