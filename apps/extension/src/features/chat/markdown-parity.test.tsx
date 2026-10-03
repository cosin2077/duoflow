import "@testing-library/jest-dom/vitest";
import { createRequire } from "node:module";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it } from "vitest";
import { readUpstreamFile } from "../../../../../scripts/upstream-snapshot.mjs";
import { appendSafeMarkdown } from "../research/safe-markdown";
import { SafeMarkdown } from "./SafeMarkdown";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html: string,
    options: { runScripts: string; url: string },
  ) => { window: Window & { eval(source: string): void; close(): void } };
};
const source = (await readUpstreamFile()).toString("utf8");
const marker = source.indexOf("\n  // ---------- I. UI / DOM / CSS ----------");
if (marker < 0) throw new Error("Upstream Markdown boundary is missing");
const upstream = new JSDOM("<!doctype html><body></body>", {
  runScripts: "outside-only",
  url: "https://example.test/",
});
Object.assign(upstream.window, {
  unsafeWindow: upstream.window,
  GM_getValue: (_key: string, fallback: unknown) => fallback,
  GM_listValues: () => [],
  GM_setValue: () => {},
  GM_xmlhttpRequest: () => ({ abort() {} }),
});
upstream.window.eval(`${source.slice(0, marker)}\nGLOBAL.__render = renderMarkdown;\n})();`);
const renderUpstream = (upstream.window as unknown as { __render(text: string): string }).__render;
afterAll(() => upstream.window.close());

const cases = [
  [
    "table",
    "| 名称 | 内容 | 成本 |\n| :--- | :---: | ---: |\n| A\\|B | `x|y` | 12 |\n| C | **清晰** | 24 |",
  ],
  ["nested list", "3. 一级\n   - 二级\n     - 三级\n4. 后续"],
  ["quotation", "> ## 引用\n>\n> - 一个\n> - 两个"],
  ["code fence", "```ts\nconst value = 'a|b';\n  keepIndent();\n```"],
  ["safe links", "[链接](https://example.test/path) **粗体** `code`"],
] as const;
function structure(html: string) {
  const node = document.createElement("div");
  node.innerHTML = html;
  return {
    headings: [...node.querySelectorAll("h1,h2,h3")].map((item) => [
      item.tagName,
      item.textContent,
    ]),
    cells: [...node.querySelectorAll("th,td")].map((item) => [
      item.tagName,
      item.textContent,
      (item as HTMLElement).style.textAlign,
    ]),
    lists: [...node.querySelectorAll("ol,ul")].map((item) => [
      item.tagName,
      item.getAttribute("start"),
      [...item.children].map((child) => child.textContent?.replace(/\s+/gu, "")),
    ]),
    quotes: [...node.querySelectorAll("blockquote")].map((item) =>
      item.textContent?.replace(/\s+/gu, ""),
    ),
    code: [...node.querySelectorAll("code")].map((item) => item.textContent?.trimEnd()),
    links: [...node.querySelectorAll("a")].map((item) => [
      item.textContent,
      item.getAttribute("href"),
    ]),
  };
}
describe("committed upstream Markdown behavior", () => {
  it.each(cases)("matches %s across Main, Inline and reading cards", (_name, text) => {
    const expected = structure(renderUpstream(text));
    const chat = renderToStaticMarkup(<SafeMarkdown>{text}</SafeMarkdown>);
    const reading = document.createElement("div");
    appendSafeMarkdown(reading, text);
    expect(structure(chat)).toEqual(expected);
    expect(structure(reading.innerHTML)).toEqual(expected);
    if (expected.cells.length) {
      const node = document.createElement("div");
      node.innerHTML = chat;
      expect(node.querySelector(".wa-table-scroll")).toHaveAttribute("tabindex", "0");
      expect(node.querySelectorAll('th[scope="col"]')).toHaveLength(3);
    }
  });
  it("keeps HTML, script URLs and event attributes inert", () => {
    const text =
      "<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n| 名称 |\n| --- |\n| <img src=x onerror=alert(1)> |";
    const node = document.createElement("div");
    node.innerHTML = renderToStaticMarkup(<SafeMarkdown>{text}</SafeMarkdown>);
    expect(node.querySelector("script,[onerror],[onclick]")).toBeNull();
    expect(node.querySelector('a[href^="javascript:"]')).toBeNull();
    const reading = document.createElement("div");
    appendSafeMarkdown(reading, text);
    expect(reading.querySelector("script,[onerror],[onclick]")).toBeNull();
    expect(reading.querySelector('a[href^="javascript:"]')).toBeNull();
  });
});
