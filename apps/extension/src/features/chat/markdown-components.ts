import { Children, type ComponentProps, createElement, type ReactNode } from "react";
import type { ExtraProps } from "react-markdown";

const BREAK_TAG = /<br\s*\/?\s*>/giu;

/** A model-written break tag inside a table cell becomes a line break. Other HTML stays text. */
export function tableCellChildren(children: ReactNode): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child !== "string" || !BREAK_TAG.test(child)) return child;
    BREAK_TAG.lastIndex = 0;
    const parts = child.split(BREAK_TAG);
    return parts.flatMap((part, index) =>
      index === 0 ? [part] : [createElement("br", { key: `br-${index}` }), part],
    );
  });
}

export function MarkdownTable({
  node: _node,
  children,
  ...props
}: ComponentProps<"table"> & ExtraProps) {
  const isZh =
    typeof document !== "undefined" &&
    (document.documentElement.lang || navigator.language || "").toLowerCase().startsWith("zh");
  return createElement(
    "section",
    {
      className: "wa-table-scroll",
      tabIndex: 0,
      "aria-label": isZh ? "表格，可横向滚动" : "Scrollable table",
    },
    createElement("table", props, children),
  );
}
export function MarkdownTableHeader({
  node: _node,
  children,
  style,
  ...props
}: ComponentProps<"th"> & ExtraProps) {
  return createElement(
    "th",
    {
      ...props,
      scope: "col",
      style: { ...style, textAlign: style?.textAlign ?? "left" },
    },
    tableCellChildren(children),
  );
}
export function MarkdownTableCell({
  node: _node,
  children,
  ...props
}: ComponentProps<"td"> & ExtraProps) {
  return createElement("td", props, tableCellChildren(children));
}
