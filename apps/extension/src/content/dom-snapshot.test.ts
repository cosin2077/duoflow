import { afterEach, describe, expect, it } from "vitest";
import { createDomSnapshot, MAX_PAGE_SNAPSHOT_NODES } from "./dom-snapshot";

describe("createDomSnapshot (P0-B recall & density)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    document.title = "";
  });

  it("prioritizes bottom portal dialog controls and form/file inputs on dense pages (>250 links)", () => {
    const links = Array.from(
      { length: 320 },
      (_, i) => `<a href="https://example.com/item/${i + 1}">Catalog Link #${i + 1}</a>`,
    ).join("\n");
    document.title = "Dense Catalog";
    document.body.innerHTML = `
      <nav>${links}</nav>
      <form>
        <label for="receipt-file">Attach Receipt</label>
        <input id="receipt-file" name="receipt" type="file" accept=".pdf,.txt" style="display:none" />
        <select name="country">
          <option value="cn">China</option>
          <option value="us">United States</option>
        </select>
      </form>
      <div role="dialog" aria-label="Checkout Confirm">
        <button id="portal-confirm">Confirm Portal Order</button>
      </div>
    `;

    const { snapshot, elements } = createDomSnapshot(document, "doc_dense_1", 1);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.nodes).toHaveLength(MAX_PAGE_SNAPSHOT_NODES);

    // Active dialog button should be prioritized right at the top
    const confirmNode = snapshot.nodes.find((n) => n.name.includes("Confirm Portal Order"));
    expect(confirmNode).toBeDefined();
    expect(confirmNode?.index).toBe(1);
    expect(confirmNode ? elements.get(confirmNode.index)?.id : undefined).toBe("portal-confirm");

    // Hidden <input type="file"> with visible label must be recalled even after 320 links
    const fileNode = snapshot.nodes.find((n) => n.tag === "input" && n.type === "file");
    expect(fileNode).toBeDefined();
    expect(fileNode?.name).toContain("Attach Receipt");
    expect(fileNode ? elements.get(fileNode.index)?.id : undefined).toBe("receipt-file");

    // Form <select> after 320 links must also survive truncation
    expect(snapshot.nodes.some((n) => n.tag === "select")).toBe(true);
  });

  it("recalls visually hidden <input type=file> with visible parent/label but excludes closed-modal, disabled, or DuoFlow-owned file inputs", () => {
    document.body.innerHTML = `
      <div class="upload-box">
        <input id="visible-parent-file" type="file" style="display:none" />
      </div>
      <div style="display:none">
        <input id="closed-modal-file" type="file" />
      </div>
      <div class="disabled-box">
        <input id="disabled-file" type="file" style="display:none" disabled />
      </div>
      <div data-duoflow-root="true">
        <input id="duoflow-owned-file" type="file" style="display:none" />
      </div>
    `;

    const { snapshot, elements } = createDomSnapshot(document, "doc_file_1", 1);
    const fileNodes = snapshot.nodes.filter((n) => n.tag === "input" && n.type === "file");
    expect(fileNodes).toHaveLength(1);
    const firstFile = fileNodes[0];
    expect(firstFile ? elements.get(firstFile.index)?.id : undefined).toBe("visible-parent-file");
  });

  it("preserves natural DOM order on non-truncated pages (<= 250 elements)", () => {
    document.body.innerHTML = `
      <a href="/home">Home</a>
      <div role="dialog" aria-label="Notice">
        <button>OK</button>
      </div>
    `;

    const { snapshot } = createDomSnapshot(document, "doc_small_1", 1);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.nodes.map((n) => n.name)).toEqual(["Home", "OK"]);
  });
});
