import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown, {
  type Components,
  defaultUrlTransform,
  type ExtraProps,
  type UrlTransform,
} from "react-markdown";

import remarkGfm from "remark-gfm";
import { prepareMarkdownTables } from "../chat/markdown-tables";

const safeUrlTransform: UrlTransform = (url, key, node) => {
  if ((node.tagName === "a" && key === "href") || (node.tagName === "img" && key === "src")) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
    } catch {
      return "";
    }
  }
  return defaultUrlTransform(url);
};

const markdownComponents: Components = {
  th({ node: _node, ...props }: ComponentProps<"th"> & ExtraProps) {
    return createElement("th", { ...props, scope: "col" });
  },
  table({ node: _node, children, ...props }: ComponentProps<"table"> & ExtraProps) {
    return createElement(
      "section",
      {
        className: "wa-table-scroll",
        tabIndex: 0,

        "aria-label": "表格，可横向滚动",
      },
      createElement("table", props, children),
    );
  },
  a({ node: _node, href, children }: ComponentProps<"a"> & ExtraProps) {
    if (!href) return createElement("span", null, children);
    return createElement("a", { href, target: "_blank", rel: "noopener noreferrer" }, children);
  },
  img({ node: _node, src, alt, title }: ComponentProps<"img"> & ExtraProps) {
    if (!src) return null;
    return createElement("img", {
      src,
      alt,
      ...(title === undefined ? {} : { title }),
      loading: "lazy",
      referrerPolicy: "no-referrer",
    });
  },
};

/** Render safe Markdown into the page-owned DOM; raw HTML remains escaped text. */
export function appendSafeMarkdown(parent: HTMLElement, markdown: string): void {
  const html = renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      {
        components: markdownComponents,
        urlTransform: safeUrlTransform,
        remarkPlugins: [remarkGfm],
      },
      prepareMarkdownTables(markdown),
    ),
  );
  const template = parent.ownerDocument.createElement("template");
  template.innerHTML = html;
  parent.append(template.content);
}
