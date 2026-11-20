import "@testing-library/jest-dom/vitest";
import { createRequire } from "node:module";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it } from "vitest";
import { tryReadUpstreamFile } from "../../../../../scripts/upstream-snapshot.mjs";
import { appendSafeMarkdown } from "../research/safe-markdown";
import { SafeMarkdown } from "./SafeMarkdown";

const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html: string,
    options: { runScripts: string; url: string },
  ) => { window: Window & { eval(source: string): void; close(): void } };
};
const source = (await tryReadUpstreamFile())?.toString("utf8");
let upstream: { window: Window & { eval(source: string): void; close(): void } } | undefined;
let renderUpstream: (text: string) => string = () => "";
if (source) {
  const marker = source.indexOf("\n  // ---------- I. UI / DOM / CSS ----------");
  if (marker < 0) throw new Error("Upstream Markdown boundary is missing");
  upstream = new JSDOM("<!doctype html><body></body>", {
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
  renderUpstream = (upstream.window as unknown as { __render(text: string): string }).__render;
}
afterAll(() => upstream?.window.close());

const cases = [
  [
    "table",
    "| 名称 | 内容 | 成本 |\n| :--- | :---: | ---: |\n| A\\|B | `x|y` | 12 |\n| C | **清晰** | 24 |",
  ],
  ["quoted table", "> | 内容 |\n> | --- |\n> | `a|b` |"],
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
      (item as HTMLElement).style.textAlign || "left",
    ]),
    lists: [...node.querySelectorAll("ol,ul")].map((item) => [
      item.tagName,
      item.getAttribute("start"),
      [...item.children].map((child) => child.textContent?.replace(/\s+/gu, "")),
    ]),
    quotes: [...node.querySelectorAll("blockquote")].map((item) =>
      item.textContent?.replace(/\s+/gu, ""),
    ),
    code: [...node.querySelectorAll("pre code, :not(pre) > code")].map((item) =>
      item.textContent?.trimEnd(),
    ),
    links: [...node.querySelectorAll("a")].map((item) => [
      item.textContent,
      item.getAttribute("href"),
    ]),
  };
}
describe.skipIf(!source)("committed upstream Markdown behavior", () => {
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
      expect(node.querySelectorAll('th[scope="col"]')).toHaveLength(
        expected.cells.filter(([tag]) => tag === "TH").length,
      );
    }
  });
  it("keeps fence-like code lines and their table content unchanged", () => {
    const text = "```txt\n```not-a-close\n| h |\n| --- |\n| `a|b` |\n```";
    const node = document.createElement("div");
    node.innerHTML = renderToStaticMarkup(<SafeMarkdown>{text}</SafeMarkdown>);
    expect(node.querySelector("code")?.textContent).toContain("`a|b`");
    expect(node.querySelector("code")?.textContent).not.toContain("a\\|b");
  });
  it.each([
    "- ```md\n  | h |\n  | --- |\n  | `a|b` |\n  ```",
    "> ```md\n> code\n\n| h |\n| --- |\n| `a|b` |",
    "| 内容 |\n| --- |\n| ``a`b|c`` |",
  ])("respects CommonMark containers and multi-backtick code spans", (text) => {
    const node = document.createElement("div");
    node.innerHTML = renderToStaticMarkup(<SafeMarkdown>{text}</SafeMarkdown>);
    const code = node.querySelectorAll("code");
    expect(code.length).toBeGreaterThan(0);
    expect(
      [...code].some((item) => item.textContent?.includes("a|b") || item.textContent === "a`b|c"),
    ).toBe(true);
    expect([...code].some((item) => item.textContent?.includes("a\\|b"))).toBe(false);
  });
  it("keeps prose code before a table unchanged within the same paragraph", () => {
    const text = "Intro `a|b`\n| h |\n| --- |\n| `c|d` |";
    const node = document.createElement("div");
    node.innerHTML = renderToStaticMarkup(<SafeMarkdown>{text}</SafeMarkdown>);
    expect(node.querySelector("p code")?.textContent).toBe("a|b");
    expect(node.querySelector("td code")?.textContent).toBe("c|d");
  });
  it("leaves code untouched when header and delimiter column counts do not form a table", () => {
    const text = "| Intro `a|b` | extra |\n| --- |";
    const node = document.createElement("div");
    node.innerHTML = renderToStaticMarkup(<SafeMarkdown>{text}</SafeMarkdown>);
    expect(node.querySelector("table")).toBeNull();
    expect(node.querySelector("code")?.textContent).toBe("a|b");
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
  it("keeps inline SVG out of the image allowlist", () => {
    // Bitmaps only: an SVG data URL rendered inside <img> is inert, but the same string becomes a
    // script-executing document if a future "open image in a new tab" path reuses this allowlist.
    const bitmap = "data:image/png;base64,iVBORw0KGgo=";
    const vector = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";
    const node = document.createElement("div");
    node.innerHTML = renderToStaticMarkup(
      <SafeMarkdown>{`![位图](${bitmap}) ![矢量](${vector})`}</SafeMarkdown>,
    );
    const sources = [...node.querySelectorAll("img")].map((item) => item.getAttribute("src"));
    expect(sources).toContain(bitmap);
    expect(sources).not.toContain(vector);
  });
  it("turns a literal table break tag into a line break and leaves other HTML as text", () => {
    const text =
      "| 策略 |\n| --- |\n| ① 强缓存<br>Caching Headers |\n| <script>alert(1)</script> |";
    const node = document.createElement("div");
    node.innerHTML = renderToStaticMarkup(<SafeMarkdown>{text}</SafeMarkdown>);
    expect(node.querySelector("td br")).not.toBeNull();
    expect(node.textContent).toContain("Caching Headers");
    expect(node.textContent).not.toContain("<br>");
    expect(node.querySelector("script")).toBeNull();
    expect(node.textContent).toContain("<script>");
  });
  it("gives each fenced code block its own copy control", () => {
    const text = "说明\n\n```ts\nconst value = 1;\n```";
    const node = document.createElement("div");
    node.innerHTML = renderToStaticMarkup(<SafeMarkdown>{text}</SafeMarkdown>);
    expect(node.querySelector(".wa-code-block-lang")?.textContent).toBe("ts");
    expect(node.querySelector("button")?.getAttribute("aria-label")).toBe("复制代码");
    expect(node.querySelector("code")?.textContent).toContain("const value = 1;");
  });
  it("does not auto-link raw email addresses (WA-027)", () => {
    const text = "联系方式：alice@example.com 或访问 https://example.com";
    const node = document.createElement("div");
    node.innerHTML = renderToStaticMarkup(<SafeMarkdown>{text}</SafeMarkdown>);
    expect(node.querySelector('a[href^="mailto:"]')).toBeNull();
    expect(node.querySelector('a[href="https://example.com"]')).not.toBeNull();
    expect(node.textContent).toContain("alice@example.com");
  });
});
