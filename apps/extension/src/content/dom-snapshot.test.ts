import { afterEach, describe, expect, it, vi } from "vitest";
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

  it("prioritizes top-layer aria-modal/dialog[open] ahead of an earlier 60-button non-modal dialog", () => {
    const filterButtons = Array.from(
      { length: 60 },
      (_, i) => `<button>Filter ${i + 1}</button>`,
    ).join("\n");
    const links = Array.from(
      { length: 260 },
      (_, i) => `<a href="https://example.com/p/${i + 1}">Item ${i + 1}</a>`,
    ).join("\n");
    document.body.innerHTML = `
      <div role="dialog" aria-label="Filters">${filterButtons}</div>
      <div role="dialog" aria-modal="true" aria-label="Checkout">
        <button id="modal-confirm">Confirm Modal Order</button>
      </div>
      <nav>${links}</nav>
    `;

    const { snapshot, elements } = createDomSnapshot(document, "doc_modal_priority", 1);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.nodes).toHaveLength(MAX_PAGE_SNAPSHOT_NODES);
    const confirmNode = snapshot.nodes.find((n) => n.name === "Confirm Modal Order");
    expect(confirmNode?.index).toBe(1);
    expect(confirmNode ? elements.get(confirmNode.index)?.id : undefined).toBe("modal-confirm");
  });

  it("preserves overflow controls (#101 button) in original DOM order ahead of subsequent links", () => {
    const buttons = Array.from({ length: 100 }, (_, i) => `<button>Action ${i + 1}</button>`).join(
      "\n",
    );
    const links = Array.from(
      { length: 200 },
      (_, i) => `<a href="https://example.com/l/${i + 1}">Link ${i + 1}</a>`,
    ).join("\n");
    document.body.innerHTML = `
      <section>
        ${buttons}
        <button id="apply-btn">Apply changes</button>
      </section>
      <nav>${links}</nav>
    `;

    const { snapshot, elements } = createDomSnapshot(document, "doc_overflow_btn", 1);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.nodes).toHaveLength(MAX_PAGE_SNAPSHOT_NODES);
    const applyNode = snapshot.nodes.find((n) => n.name === "Apply changes");
    expect(applyNode).toBeDefined();
    expect(applyNode ? elements.get(applyNode.index)?.id : undefined).toBe("apply-btn");
  });

  it("does not recall a file input inside a display:none container even when an external visible label points to it", () => {
    document.body.innerHTML = `
      <label for="closed-modal-upload">Open Hidden Upload</label>
      <div style="display:none">
        <input id="closed-modal-upload" type="file" />
      </div>
    `;

    const { snapshot } = createDomSnapshot(document, "doc_closed_label", 1);
    expect(snapshot.nodes.some((n) => n.tag === "input" && n.type === "file")).toBe(false);
  });

  it("avoids getComputedStyle storms on 5,000-link pages after fallback slots are full", () => {
    const links = Array.from(
      { length: 5000 },
      (_, i) => `<a href="https://example.com/r/${i + 1}">Row ${i + 1}</a>`,
    ).join("\n");
    document.body.innerHTML = `<main>${links}</main>`;

    const styleSpy = vi.spyOn(window, "getComputedStyle");
    try {
      const { snapshot } = createDomSnapshot(document, "doc_5k_links", 1);
      expect(snapshot.truncated).toBe(true);
      expect(snapshot.nodes).toHaveLength(MAX_PAGE_SNAPSHOT_NODES);
      // Should stay near ~253 style checks instead of 5,000+
      expect(styleSpy.mock.calls.length).toBeLessThan(400);
    } finally {
      styleSpy.mockRestore();
    }
  });

  it("collects all matching elements for multi-match selectors and exposes data-placeholder on contenteditable", () => {
    document.body.innerHTML = `
      <nav><ul><li><a href="/home">首页</a></li></ul></nav>
      <section class="search-result">
        <a href="/user/1">一柯南</a>
        <button type="button" style="display:none">隐藏按钮</button>
        <button type="button">关注</button>
        <button type="button">私信</button>
      </section>
      <div class="imContainer">
        <div contenteditable="true" role="textbox" data-placeholder="发送消息"></div>
      </div>
    `;

    const { snapshot: btnSnap } = createDomSnapshot(document, "doc_sel_btns", 1, {
      selector: "button",
    });
    expect(btnSnap.nodes.map((n) => n.name)).toEqual(["关注", "私信"]);

    const { snapshot: multiSnap } = createDomSnapshot(document, "doc_sel_multi", 2, {
      selector: "ul, .search-result",
    });
    expect(multiSnap.nodes.map((n) => n.name)).toEqual(["首页", "一柯南", "关注", "私信"]);

    const { snapshot: imSnap } = createDomSnapshot(document, "doc_im", 3, {
      selector: ".imContainer",
    });
    expect(imSnap.nodes).toContainEqual(
      expect.objectContaining({
        tag: "div",
        role: "textbox",
        name: "发送消息",
        placeholder: "发送消息",
      }),
    );
  });

  it("exposes non-sensitive contenteditable text as value and redacts sensitive editors", () => {
    document.body.innerHTML = `
      <div contenteditable="true" role="textbox" aria-label="帖子文本"><span>已输入的草稿</span></div>
      <div contenteditable="true" role="textbox" aria-label="Password"><span>s3cr3t</span></div>
      <div contenteditable="true" role="textbox" aria-label="空白框"></div>
    `;
    const { snapshot } = createDomSnapshot(document, "doc_ce_val", 1);
    const draft = snapshot.nodes.find((n) => n.name === "帖子文本");
    const secret = snapshot.nodes.find((n) => n.name === "Password");
    const empty = snapshot.nodes.find((n) => n.name === "空白框");
    expect(draft?.value).toBe("已输入的草稿");
    expect(secret?.value).toBe("[redacted]");
    expect(empty?.value).toBeUndefined();
  });

  it("surfaces visible ARIA alerts/status notices and invalid form control error messages", () => {
    document.body.innerHTML = `
      <div role="alert">Invalid email. Please try again.</div>
      <div role="alert" style="display:none">Hidden error that must not appear</div>
      <div data-duoflow-root="true"><div role="status">Internal DuoFlow status</div></div>
      <form>
        <label for="email">Email Address</label>
        <input id="email" type="email" aria-invalid="true" aria-describedby="email-err" />
        <span id="email-err">Please enter a valid email address</span>
        <input id="ok-name" type="text" aria-describedby="name-help" />
        <span id="name-help">Optional nickname</span>
      </form>
    `;
    const { snapshot } = createDomSnapshot(document, "doc_alerts", 1);
    expect(snapshot.alerts).toEqual(["Invalid email. Please try again."]);
    const emailNode = snapshot.nodes.find((n) => n.name === "Email Address" && n.tag === "input");
    const nameNode = snapshot.nodes.find((n) => n.tag === "input" && n.type === "text");
    expect(emailNode).toMatchObject({
      invalid: true,
      error: "Please enter a valid email address",
    });
    expect(nameNode?.invalid).toBeUndefined();
    expect(nameNode?.error).toBeUndefined();
  });

  it("prioritizes blocking aria-modal/alertdialog controls to the front even on non-truncated pages", () => {
    document.body.innerHTML = `
      <a href="/home">Home</a>
      <button>Background Action</button>
      <div role="alertdialog" aria-modal="true" aria-label="Cookie Consent">
        <button id="accept-cookies">Accept All Cookies</button>
      </div>
    `;
    const { snapshot } = createDomSnapshot(document, "doc_modal_front", 1);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.nodes[0]?.name).toBe("Accept All Cookies");
  });

  it("recalls visible custom dropdown options ([data-selectable], [data-choice-selectable], [aria-selected], listbox [data-value]) and ignores hidden ones", () => {
    document.body.innerHTML = `
      <div class="custom-dropdown-open">
        <div class="option" data-selectable="" data-value="US">United States</div>
        <div class="option" data-selectable="" data-value="CA">Canada</div>
      </div>
      <div class="custom-dropdown-closed" style="display:none">
        <div class="option" data-selectable="" data-value="HIDDEN">Hidden Option</div>
      </div>
      <div class="choices-list">
        <div data-choice-selectable="" data-value="opt1">Choice One</div>
      </div>
      <div role="listbox">
        <div data-value="lb1">Listbox Item</div>
      </div>
      <div class="calendar">
        <div aria-selected="false">Dec 19</div>
      </div>
    `;
    const { snapshot } = createDomSnapshot(document, "doc_custom_options", 1);
    expect(snapshot.nodes.map((n) => ({ name: n.name, role: n.role }))).toEqual([
      { name: "United States", role: "option" },
      { name: "Canada", role: "option" },
      { name: "Choice One", role: "option" },
      { name: "Listbox Item", role: "option" },
      { name: "Dec 19", role: "option" },
    ]);
  });

  it("recalls closed custom-select trigger wrapping hidden native <select> without duplicating semantic widgets or matching unrelated siblings", () => {
    document.body.innerHTML = `
      <div class="field">
        <label for="country">Country of residence</label>
        <select id="country" name="Country" style="display:none" tabindex="-1">
          <option value="DE" selected>Germany</option>
          <option value="CA">Canada</option>
          <option value="US">United States</option>
        </select>
        <div class="selectize-control single">
          <div class="selectize-input items full">
            <div class="item" data-value="DE">Germany</div>
            <input type="text" style="opacity:0; position:absolute; left:-10000px">
          </div>
          <div class="selectize-dropdown" style="display:none">
            <div class="option" data-selectable="" data-value="CA">Canada</div>
          </div>
        </div>
      </div>
      <div class="semantic-widget">
        <select id="semantic" style="display:none">
          <option value="A" selected>Alpha</option>
        </select>
        <div class="select2-container">
          <span role="combobox" tabindex="0">Alpha</span>
        </div>
      </div>
      <div class="unrelated-hidden">
        <select id="unused" style="display:none">
          <option value="X" selected>Unused</option>
        </select>
        <div class="help-note">Just a plain note unrelated to the select</div>
      </div>
    `;
    const { snapshot, elements } = createDomSnapshot(document, "doc_custom_select_trigger", 1);
    const comboboxes = snapshot.nodes.filter((n) => n.role === "combobox");
    expect(comboboxes).toEqual([
      expect.objectContaining({
        tag: "div",
        role: "combobox",
        name: "Country of residence",
        current: "Germany",
        options: ["Germany", "Canada", "United States"],
      }),
      expect.objectContaining({
        tag: "span",
        role: "combobox",
        name: "Alpha",
      }),
    ]);
    const countryNode = comboboxes[0];
    expect(elements.get(countryNode?.index ?? -1)?.className).toContain("selectize-input");
    expect(snapshot.nodes.some((n) => n.name.includes("Just a plain note"))).toBe(false);
  });

  it("recalls li[data-value] custom dropdown options and flags scrollable containers", () => {
    document.body.innerHTML = `
      <div id="activity-type-dd" tabindex="0">
        <div class="selection">Run</div>
        <ul class="options open-menu" style="overflow-y:auto; height:120px">
          <li data-value="Run"><a>Run</a></li>
          <li data-value="Yoga"><a>Yoga</a></li>
        </ul>
      </div>
      <div role="listbox" style="overflow-y:auto; height:100px">
        <div class="row-item">Canada</div>
      </div>
    `;
    const menu = document.querySelector("ul.options") as HTMLElement;
    Object.defineProperty(menu, "scrollHeight", { configurable: true, value: 600 });
    Object.defineProperty(menu, "clientHeight", { configurable: true, value: 120 });
    const listbox = document.querySelector("[role='listbox']") as HTMLElement;
    Object.defineProperty(listbox, "scrollHeight", { configurable: true, value: 500 });
    Object.defineProperty(listbox, "clientHeight", { configurable: true, value: 100 });

    const { snapshot } = createDomSnapshot(document, "doc_custom_menu_scroll", 1);
    const yogaNode = snapshot.nodes.find((n) => n.name === "Yoga");
    expect(yogaNode).toMatchObject({ tag: "li", role: "option", name: "Yoga" });
    const canadaNode = snapshot.nodes.find((n) => n.name === "Canada");
    expect(canadaNode).toMatchObject({ role: "option", name: "Canada" });
    const ddNode = snapshot.nodes.find((n) => n.tag === "div" && n.name.includes("Run"));
    expect(ddNode?.scrollable).toBe(true);
  });

  it("produces a compact reading-order outline with headings, table rows, inline controls, redaction, and * diff markers", () => {
    document.body.innerHTML = `
      <main>
        <h1>Orders Dashboard</h1>
        <p>Showing 2 recent orders.</p>
        <div style="display:none">Hidden secret banner</div>
        <input id="pwd" type="password" value="super-secret-123" aria-label="Password" />
        <label for="sort">Sort By</label>
        <select id="sort"><option value="price">Price</option><option value="date">Date</option></select>
        <table>
          <tr><th>Order</th><th>Total</th><th>Action</th></tr>
          <tr><td>#1001</td><td>$42.50</td><td><button id="view-btn">View</button></td></tr>
        </table>
      </main>
    `;

    const first = createDomSnapshot(document, "doc_outline", 1);
    const outline1 = first.snapshot.outline ?? "";
    expect(outline1).toContain("## Orders Dashboard");
    expect(outline1).toContain("Showing 2 recent orders.");
    expect(outline1).not.toContain("Hidden secret banner");
    expect(outline1).not.toContain("super-secret-123");
    expect(outline1).toContain("[redacted]");
    expect(outline1).toContain("options: Price | Date");
    expect(outline1).toContain("#1001 | $42.50 |");
    expect(outline1).toMatch(/\[\d+\] button "View"/u);

    // Dynamically add a new confirmation button and take revision 2 with previousElements
    const confirmBtn = document.createElement("button");
    confirmBtn.textContent = "Confirm Refund";
    document.querySelector("main")?.appendChild(confirmBtn);

    const second = createDomSnapshot(document, "doc_outline", 2, {
      previousElements: new Set(first.elements.values()),
    });
    const outline2 = second.snapshot.outline ?? "";
    expect(outline2).toMatch(/\*\[(\d+)\] button "Confirm Refund"/u);
    expect(outline2).not.toMatch(/\*\[(\d+)\] button "View"/u);
  });

  it("preserves both top and bottom (80/20 split) when reading-order outline exceeds budget", () => {
    const filler = Array.from(
      { length: 260 },
      (_, i) => `<p>Row ${i}: ${"lorem ipsum dolor sit amet ".repeat(4)}</p>`,
    ).join("");
    document.body.innerHTML = `
      <main>
        <h1>Top Filter Header</h1>
        ${filler}
        <button id="bottom-apply">Apply Final Changes</button>
      </main>
    `;
    const { snapshot } = createDomSnapshot(document, "doc_outline_tail", 1);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.outline).toContain("## Top Filter Header");
    expect(snapshot.outline).toContain("lines omitted");
    expect(snapshot.outline).toContain('button "Apply Final Changes"');
  });

  it("exposes multi-select selected labels, (multiple) flag, and CSS-hidden radio label checked state", () => {
    document.body.innerHTML = `
      <form>
        <label for="groups">Customer Groups</label>
        <select id="groups" name="customer_group_ids" multiple>
          <option value="0">NOT LOGGED IN</option>
          <option value="1" selected>General</option>
          <option value="2" selected>Wholesale</option>
          <option value="3">Retailer</option>
        </select>
        <div class="rating">
          <input id="r1" type="radio" name="rating" value="1" title="1 star" style="opacity:0" />
          <label for="r1">★</label>
          <input id="r4" type="radio" name="rating" value="4" title="4 stars" checked style="opacity:0" />
          <label for="r4">★</label>
        </div>
      </form>
    `;
    const { snapshot } = createDomSnapshot(document, "doc_multiselect_radio", 1);
    const outline = snapshot.outline ?? "";
    expect(outline).toContain("(multiple)");
    expect(outline).toContain('selected="General, Wholesale"');
    expect(outline).toContain("options: NOT LOGGED IN | General | Wholesale | Retailer");
    expect(outline).toContain('radio "★ (1 star)" (unchecked)');
    expect(outline).toContain('radio "★ (4 stars)" (checked)');
  });

  it("retains opacity-0 clickable checkboxes/radios (>= 6x6) and merges sibling label text (React TodoMVC)", () => {
    document.body.innerHTML = `
      <ul class="todo-list">
        <li>
          <div class="view">
            <input id="todo-1" class="toggle" type="checkbox" aria-label="Toggle Todo" style="opacity:0; pointer-events:auto" />
            <label>Buy milk</label>
            <button class="destroy" aria-label="Delete"></button>
          </div>
        </li>
        <li>
          <div class="view">
            <input id="todo-2" class="toggle" type="checkbox" checked style="opacity:0" />
            <label>Walk dog</label>
          </div>
        </li>
        <li>
          <div class="view">
            <input id="non-clickable" type="checkbox" aria-label="Disabled hit" style="opacity:0; pointer-events:none" />
            <label>Should skip pointer-events none</label>
          </div>
        </li>
        <li>
          <div class="view">
            <input id="tiny-sr" type="checkbox" aria-label="Tiny sr-only" style="opacity:0" />
            <label>Should skip tiny box</label>
          </div>
        </li>
        <li style="display:none">
          <div class="view">
            <input id="hidden-ancestor" type="checkbox" aria-label="Hidden modal" style="opacity:0" />
            <label>Inside hidden ancestor</label>
          </div>
        </li>
      </ul>
    `;
    const mockRect = (id: string, width: number, height: number) => {
      const el = document.getElementById(id) as HTMLElement;
      el.getBoundingClientRect = () =>
        ({
          x: 10,
          y: 10,
          top: 10,
          left: 10,
          right: 10 + width,
          bottom: 10 + height,
          width,
          height,
          toJSON: () => ({}),
        }) as DOMRect;
    };
    mockRect("todo-1", 40, 40);
    mockRect("todo-2", 40, 40);
    mockRect("non-clickable", 40, 40);
    mockRect("tiny-sr", 1, 1);
    mockRect("hidden-ancestor", 40, 40);

    const { snapshot, elements } = createDomSnapshot(document, "doc_todomvc_opacity0", 1);
    const checkboxes = snapshot.nodes.filter((n) => n.role === "checkbox");
    expect(checkboxes).toEqual([
      expect.objectContaining({
        tag: "input",
        role: "checkbox",
        name: "Toggle Todo Buy milk",
        checked: false,
      }),
      expect.objectContaining({
        tag: "input",
        role: "checkbox",
        name: "Walk dog",
        checked: true,
      }),
    ]);
    expect(elements.get(checkboxes[0]?.index ?? -1)?.id).toBe("todo-1");
    expect(elements.get(checkboxes[1]?.index ?? -1)?.id).toBe("todo-2");
    expect(snapshot.outline).toContain('checkbox "Toggle Todo Buy milk" = "on" (unchecked)');
    expect(snapshot.outline).toContain('checkbox "Walk dog" = "on" (checked)');
  });

  it("annotates special native input types (file, date, time, password) in the reading-order outline", () => {
    document.body.innerHTML = `
      <form>
        <label for="f-up">Upload Document</label>
        <input id="f-up" type="file" style="display:none" />
        <label for="f-date">Due Date</label>
        <input id="f-date" type="date" />
        <label for="f-time">Due Time</label>
        <input id="f-time" type="time" />
        <label for="f-pw">Passcode</label>
        <input id="f-pw" type="password" />
      </form>
    `;
    const { snapshot } = createDomSnapshot(document, "doc_special_inputs", 1);
    const outline = snapshot.outline ?? "";
    expect(outline).toContain('button "Upload Document" (file)');
    expect(outline).toContain('textbox "Due Date" (date)');
    expect(outline).toContain('textbox "Due Time" (time)');
    expect(outline).toContain('textbox "Passcode" = "[redacted]" (password)');
  });

  it("strictly excludes scrolled-off top rows in viewportOnly mode and recalls cursor:pointer text tabs", () => {
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 840, configurable: true });
    document.body.innerHTML = `
      <a id="scrolled-off" href="/old">Old Scrolled Video</a>
      <div class="tab-bar">
        <span id="tab-all" style="cursor: pointer">综合</span>
        <span id="tab-anime" style="cursor: pointer">番剧</span>
      </div>
    `;
    const oldLink = document.getElementById("scrolled-off")!;
    const tabAll = document.getElementById("tab-all")!;
    const tabAnime = document.getElementById("tab-anime")!;
    const mockRect = (el: Element, left: number, top: number, width: number, height: number) => {
      const rect = {
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
        x: left,
        y: top,
        toJSON: () => ({}),
      } as DOMRect;
      el.getBoundingClientRect = () => rect;
      el.getClientRects = () => [rect] as unknown as DOMRectList;
    };
    mockRect(oldLink, 20, -90, 260, 40); // bottom = -50 (completely scrolled off top)
    mockRect(tabAll, 20, 80, 48, 28);
    mockRect(tabAnime, 80, 80, 48, 28);

    const { snapshot } = createDomSnapshot(document, "doc_vp_tabs", 1, { viewportOnly: true });
    const names = snapshot.nodes.map((n) => n.name);
    expect(names).not.toContain("Old Scrolled Video");
    expect(names).toContain("综合");
    expect(names).toContain("番剧");
  });

  it("summarizes large tables (>40 rows) with column headers, head/tail rows, and preserves trailing controls", () => {
    const rows = Array.from(
      { length: 48 },
      (_, i) =>
        `<tr><td>#${1000 + i}</td><td>Item ${i + 1}</td><td>$${(i + 1) * 10}</td><td><button>Edit ${i + 1}</button></td></tr>`,
    ).join("");
    document.body.innerHTML = `
      <main>
        <h1>Catalog</h1>
        <table id="big-tbl">
          <thead><tr><th>ID</th><th>Name</th><th>Price</th><th>Action</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <button id="bulk-save">Bulk Save All</button>
      </main>
    `;
    const { snapshot } = createDomSnapshot(document, "doc_big_table", 1);
    const outline = snapshot.outline ?? "";
    expect(outline).toContain("[Table: 49 rows | Columns: ID | Name | Price | Action]");
    expect(outline).toContain("19 more table rows omitted");
    expect(outline).toContain("#1000 | Item 1 | $10");
    expect(outline).toContain("#1047 | Item 48 | $480");
    expect(outline).not.toContain("#1030 | Item 31");
    expect(outline).toContain('button "Bulk Save All"');

    // Explicit selector snapshot keeps all rows without middle omission
    const scoped = createDomSnapshot(document, "doc_big_table", 2, { selector: "#big-tbl" });
    expect(scoped.snapshot.outline ?? "").not.toContain("more table rows omitted");
  });
});
