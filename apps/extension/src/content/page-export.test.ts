// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { extractReadablePageContent } from "./page-export";

describe("extractReadablePageContent", () => {
  it("extracts main article, strips scripts/handlers/nav/DuoFlow UI, resolves lazy images, and builds clean Markdown & TXT", () => {
    document.head.innerHTML = `
      <title>DuoFlow Architecture Deep Dive</title>
      <meta name="author" content="Alice" />
      <meta property="og:site_name" content="DuoFlow Blog" />
    `;
    document.body.innerHTML = `
      <nav><a href="/home">Home</a><a href="/pricing">Pricing</a></nav>
      <div id="duoflow-page-shell-host" data-duoflow-owned="true">DuoFlow Overlay UI</div>
      <main>
        <article id="post-1">
          <h1>DuoFlow Architecture</h1>
          <p>This is a detailed guide explaining how <strong>DuoFlow</strong> saves pages offline cleanly without trackers or scripts.</p>
          <p>It preserves <a href="/docs/guide" onclick="alert(1)">documentation links</a>, inline <code>save_page()</code> calls, and figures.</p>
          <img data-src="https://cdn.example.com/diagram.png" src="data:image/svg+xml,placeholder" alt="Architecture Diagram" />
          <pre><code class="language-ts">const ok = true;\nconsole.log(ok);</code></pre>
          <table>
            <thead><tr><th>Format</th><th>Offline</th></tr></thead>
            <tbody><tr><td>HTML</td><td>Yes</td></tr><tr><td>MD</td><td>Yes</td></tr></tbody>
          </table>
          <ul>
            <li><input type="checkbox" checked />Task done</li>
            <li><input type="checkbox" />Task pending</li>
          </ul>
          <blockquote>Zero LLM copy cost!</blockquote>
          <script>window.__xss = true;</script>
          <a href="javascript:alert(2)">Bad JS Link</a>
        </article>
      </main>
      <footer>Copyright 2026</footer>
    `;

    const extracted = extractReadablePageContent(document, {
      scope: "article",
      embedImages: true,
    });

    expect(extracted.title).toBe("DuoFlow Architecture Deep Dive");
    expect(extracted.author).toBe("Alice");
    expect(extracted.siteName).toBe("DuoFlow Blog");
    expect(extracted.resolvedScope).toBe("article:article#post-1");

    // Sanitized HTML checks
    expect(extracted.contentHtml).not.toContain("<script");
    expect(extracted.contentHtml).not.toContain("onclick");
    expect(extracted.contentHtml).not.toContain("javascript:");
    expect(extracted.contentHtml).not.toContain("DuoFlow Overlay UI");
    expect(extracted.contentHtml).not.toContain("Copyright 2026");
    expect(extracted.contentHtml).toContain('data-duoflow-img-id="img_1"');
    expect(extracted.pendingImages).toEqual([
      { id: "img_1", url: "https://cdn.example.com/diagram.png" },
    ]);

    // Markdown checks
    expect(extracted.markdownBody).toContain("# DuoFlow Architecture");
    expect(extracted.markdownBody).toContain("**DuoFlow**");
    expect(extracted.markdownBody).toContain("`save_page()`");
    expect(extracted.markdownBody).toContain("```ts\nconst ok = true;\nconsole.log(ok);\n```");
    expect(extracted.markdownBody).toContain("| Format | Offline |\n| --- | --- |\n| HTML | Yes |");
    expect(extracted.markdownBody).toContain("- [x] Task done");
    expect(extracted.markdownBody).toContain("- [ ] Task pending");
    expect(extracted.markdownBody).toContain("> Zero LLM copy cost!");
    expect(extracted.markdownBody).toContain(
      "![Architecture Diagram](https://cdn.example.com/diagram.png)",
    );

    // Plain text checks
    expect(extracted.plainTextBody).toContain("DuoFlow Architecture");
    expect(extracted.plainTextBody).toContain("HTML\t|\tYes");
    expect(extracted.plainTextBody).not.toContain("window.__xss");
  });

  it("extracts a specific CSS selector or element and rejects empty selections cleanly", () => {
    document.body.innerHTML = `
      <div id="header">Ignore Header</div>
      <section id="target-box"><h2>Pricing</h2><p>Free and Open Source.</p></section>
    `;
    const bySelector = extractReadablePageContent(document, {
      scope: "selector",
      selector: "#target-box",
    });
    expect(bySelector.resolvedScope).toBe("selector:#target-box");
    expect(bySelector.markdownBody).toContain("## Pricing");
    expect(bySelector.markdownBody).not.toContain("Ignore Header");

    const el = document.getElementById("target-box")!;
    const byElement = extractReadablePageContent(document, {
      scope: "element",
      targetElement: el,
    });
    expect(byElement.resolvedScope).toBe("element:section");
    expect(byElement.plainTextBody).toContain("Free and Open Source.");

    expect(() => extractReadablePageContent(document, { scope: "selection" })).toThrow(
      /没有选中任何文本/,
    );
  });
});
