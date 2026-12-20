import {
  createId,
  PageAnnotationRecordSchema,
  ResearchAnchorRecordSchema,
} from "@duoflow/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  base64ByteLength,
  MAX_UPLOAD_FILE_BYTES,
  MAX_UPLOAD_TOTAL_BYTES,
  uploadFileSizeViolation,
} from "../features/page-control/upload-policy";
import { ContentPageExecutor } from "./executor";
import { installPageNetworkObserver } from "./network-observer";

function dispatchTrustedClick(target: HTMLElement): void {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  const eventImpl = implMatching(
    event,
    (candidate) => typeof Reflect.get(candidate, "isTrusted") === "boolean",
  );
  const targetImpl = implMatching(
    target,
    (candidate) => typeof Reflect.get(candidate, "_dispatch") === "function",
  );
  if (!eventImpl || !targetImpl) throw new Error("jsdom event internals are unavailable");
  Reflect.set(eventImpl, "isTrusted", true);
  Reflect.get(targetImpl, "_dispatch").call(targetImpl, eventImpl);
}

function implMatching(value: object, matches: (candidate: object) => boolean): object | undefined {
  for (const symbol of Object.getOwnPropertySymbols(value)) {
    const candidate = Reflect.get(value, symbol);
    if (typeof candidate === "object" && candidate !== null && matches(candidate)) return candidate;
  }
  return undefined;
}

describe("ContentPageExecutor", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    Reflect.deleteProperty(document, "elementFromPoint");
    document.documentElement.innerHTML = "<head><title>Fixture</title></head><body></body>";
    history.replaceState({}, "", "/fixture");
    localStorage.clear();
    sessionStorage.clear();
  });
  it("destroys in-flight and retained verification sandboxes when the document executor closes", async () => {
    vi.useFakeTimers();
    try {
      const activeExecutor = new ContentPageExecutor(document, "active-verification-doc");
      const activeVerification = activeExecutor.execute({
        type: "verifyCode",
        kind: "javascript",
        source: "void 0;",
        timeout: 5_000,
        visual: false,
      });
      expect(document.querySelector('iframe[sandbox="allow-scripts"]')).not.toBeNull();
      activeExecutor.dispose();
      await expect(activeVerification).rejects.toMatchObject({ code: "STALE_TARGET" });
      expect(document.querySelector('iframe[sandbox="allow-scripts"]')).toBeNull();

      const previewExecutor = new ContentPageExecutor(document, "preview-verification-doc");
      const previewVerification = previewExecutor.execute({
        type: "verifyCode",
        kind: "html",
        source: "<main>Preview fixture</main>",
        timeout: 5_000,
        visual: true,
      });
      const preview = document.querySelector<HTMLIFrameElement>('iframe[sandbox="allow-scripts"]');
      if (!preview) throw new Error("Visual verification frame missing");
      const channelMatch = preview.srcdoc.match(/const channel=([^;]+);/u);
      if (!channelMatch?.[1]) throw new Error("Visual verification channel missing");
      window.dispatchEvent(
        new MessageEvent("message", {
          source: preview.contentWindow,
          data: { channel: JSON.parse(channelMatch[1]), type: "ready", message: "" },
        }),
      );
      preview.dispatchEvent(new Event("load"));
      await vi.advanceTimersByTimeAsync(800);
      await expect(previewVerification).resolves.toMatchObject({
        preview: { id: expect.any(String) },
      });
      expect(preview.isConnected).toBe(true);

      previewExecutor.dispose();

      expect(preview.isConnected).toBe(false);
      expect(document.querySelector('iframe[sandbox="allow-scripts"]')).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("checks focused editable identity and refuses focus redirected to a sensitive field", async () => {
    document.body.innerHTML =
      '<input id="ordinary" aria-label="Ordinary"><input id="password" type="password">';
    const executor = new ContentPageExecutor(document, "focus-doc");
    const snap = executor.snapshot(),
      index = snap.nodes.find((n) => n.name === "Ordinary")?.index;
    if (!index) throw new Error("fixture index missing");
    document.querySelector<HTMLInputElement>("#ordinary")?.focus();
    await expect(
      executor.execute({ type: "verifyElementFocus", index, revision: snap.revision }),
    ).resolves.toEqual({ verified: true });
    document.querySelector<HTMLInputElement>("#password")?.focus();
    await expect(
      executor.execute({ type: "verifyElementFocus", index, revision: snap.revision }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("indexes visible actionable elements with positive integers", () => {
    document.head.insertAdjacentHTML(
      "beforeend",
      "<style>.fixture-hidden { display: none }</style>",
    );
    document.body.innerHTML = `
      <button aria-label="Save">Save</button>
      <a href="/next">Next</a>
      <button hidden>Hidden</button>
      <button class="fixture-hidden">Stylesheet hidden</button>
      <div data-duoflow-root><button>Extension control</button></div>
      <div data-duoflow-owned="duoflow"><button>暂停 Agent 并由我接管</button><button>隐藏 Agent 操作指针</button></div>
    `;

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();

    expect(snapshot.nodes.map(({ index, name }) => ({ index, name }))).toEqual([
      { index: 1, name: "Save" },
      { index: 2, name: "Next" },
    ]);
    expect(snapshot.nodes.every(({ index }) => Number.isInteger(index) && index > 0)).toBe(true);
  });

  it("stays unmounted during chat-only streaming, disposes pointer DOM on disable, and creates a fresh pointer on next page action", async () => {
    const panelHost = document.createElement("div");
    panelHost.setAttribute("data-duoflow-root", "");
    const panel = document.createElement("div");
    panel.className = "wa-page-panel";
    panelHost.attachShadow({ mode: "open" }).append(panel);
    document.body.append(panelHost);
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const removeListener = vi.spyOn(window, "removeEventListener");
    const executor = new ContentPageExecutor(document, "pointer-toggle-doc");
    try {
      // Chat-only streaming never mounts or reveals the operation pointer.
      executor.operationPointerSource.update({ phase: "streaming", active: true }, {});
      expect(document.querySelector("#webassist-agent-pointer")).toBeNull();

      // A real page action mounts and reveals the pointer.
      await executor.execute({
        type: "pointerCue",
        x: 140,
        y: 180,
        action: "点击",
        effect: "click",
      });
      const firstRoot = document.querySelector<HTMLElement>("#webassist-agent-pointer");
      const firstShadow = firstRoot?.shadowRoot;
      expect(firstRoot).not.toBeNull();
      expect(firstRoot?.classList.contains("is-visible")).toBe(true);
      expect(firstShadow?.querySelector("#webassist-agent-pointer-style")).not.toBeNull();

      executor.setOperationPointerEnabled(false);

      expect(document.querySelector("#webassist-agent-pointer")).toBeNull();
      expect(firstShadow?.querySelector("#webassist-agent-pointer-style")).toBeNull();
      expect(removeListener).toHaveBeenCalledWith("resize", expect.any(Function));
      expect(disconnect).toHaveBeenCalled();

      // Re-enabling stays quiet until the next real page action.
      executor.setOperationPointerEnabled(true);
      expect(document.querySelector("#webassist-agent-pointer")).toBeNull();

      await executor.execute({
        type: "pointerCue",
        x: 200,
        y: 220,
        action: "点击",
        effect: "click",
      });
      const restoredRoot = document.querySelector<HTMLElement>("#webassist-agent-pointer");
      expect(restoredRoot).not.toBeNull();
      expect(restoredRoot).not.toBe(firstRoot);
      expect(restoredRoot?.classList.contains("is-visible")).toBe(true);
    } finally {
      executor.dispose();
      disconnect.mockRestore();
      removeListener.mockRestore();
      panelHost.remove();
    }
  });

  it("keeps a parent run status while showing an iframe operation and auto-hides when parent run is inactive", () => {
    vi.useFakeTimers();
    const executor = new ContentPageExecutor(document, "frame-pointer-status-doc");
    try {
      executor.operationPointerSource.update(
        {
          runId: createId("run"),
          phase: "waiting",
          active: false,
        },
        {},
      );
      expect(
        executor.showOperationPointerFromFrame(
          { left: 20, top: 30, width: 40, height: 20 },
          "点击",
        ),
      ).toBe(true);
      const pointer = document.querySelector<HTMLElement>("#webassist-agent-pointer");
      expect(pointer?.getAttribute("data-agent-phase")).toBe("waiting");
      expect(pointer?.classList.contains("is-visible")).toBe(true);
      expect(pointer?.shadowRoot?.querySelector(".wa-agent-operation-pointer__status")).toBeNull();

      vi.advanceTimersByTime(4_100);
      expect(pointer?.classList.contains("is-visible")).toBe(false);
    } finally {
      executor.dispose();
      vi.useRealTimers();
    }
  });

  it("ignores late scriptPhase end pointerCue after a tracked run has already ended", async () => {
    const executor = new ContentPageExecutor(document, "late-script-end-doc");
    try {
      executor.operationPointerSource.update(
        {
          runId: createId("run"),
          phase: "completed",
          active: false,
        },
        {},
      );
      await executor.execute({
        type: "pointerCue",
        action: "读取页面数据",
        effect: "script",
        scriptPhase: "end",
      });
      expect(document.querySelector("#webassist-agent-pointer")).toBeNull();
    } finally {
      executor.dispose();
    }
  });

  it.each(["settled", "timeout"] as const)(
    "waits for scroll geometry with mock-rAF before clicking (%s)",
    async (mode) => {
      document.body.innerHTML = '<button type="button">Scroll target</button>';
      const target = document.querySelector("button");
      if (!target) throw Error("fixture target missing");
      let now = 0,
        top = 220;
      const frames: FrameRequestCallback[] = [];
      const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
        frames.push(callback);
        return frames.length;
      });
      const clock = vi.spyOn(window.performance, "now").mockImplementation(() => now);
      const bounds = vi
        .spyOn(target, "getBoundingClientRect")
        .mockImplementation(() => new DOMRect(20, top, 100, 40));
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: () => target,
      });
      const clicked = vi.fn();
      target.addEventListener("click", (event) => {
        clicked(event.clientX, event.clientY);
        target.setAttribute("aria-pressed", "true");
      });
      const relay = vi.fn();
      const executor = new ContentPageExecutor(
        document,
        "raf-doc",
        undefined,
        undefined,
        undefined,
        { relayFrameOperationPointer: relay },
      );
      executor.setOperationPointerEnabled(false);
      const advance = async (time: number, position: number) => {
        now = time;
        top = position;
        const callback = frames.shift();
        if (!callback) throw Error("executor did not schedule the next animation sample");
        callback(now);
        await Promise.resolve();
        await Promise.resolve();
      };
      try {
        const snapshot = executor.snapshot();
        const operation = executor.execute({
          type: "click",
          index: 1,
          revision: snapshot.revision,
        });
        void operation.catch(() => undefined);
        await Promise.resolve();
        expect(clicked).not.toHaveBeenCalled();
        expect(relay).not.toHaveBeenCalled();
        if (mode === "settled") {
          // Four stable samples before 80ms are insufficient; movement resets stability.
          for (const time of [0, 16, 32, 48, 64]) {
            await advance(time, 220);
            expect(clicked).not.toHaveBeenCalled();
          }
          await advance(80, 140);
          for (const time of [96, 112, 128, 144]) {
            await advance(time, 100);
            expect(clicked).not.toHaveBeenCalled();
            expect(relay).not.toHaveBeenCalled();
          }
          await advance(160, 100);
        } else {
          for (let time = 16; time < 2500; time += 16) {
            await advance(time, 200 + ((time / 16) % 2));
            expect(clicked).not.toHaveBeenCalled();
          }
          await advance(2512, 180);
        }
        await expect(operation).resolves.toMatchObject({ clicked: true, verified: true });
        expect(clicked).toHaveBeenCalledExactlyOnceWith(70, top + 20);
        expect(relay).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ rect: { left: 20, top, width: 100, height: 40 } }),
        );
      } finally {
        executor.dispose();
        raf.mockRestore();
        clock.mockRestore();
        bounds.mockRestore();
      }
    },
  );

  it("resolves scroll stability within 150ms when requestAnimationFrame is stalled in an occluded/background tab", async () => {
    vi.useFakeTimers();
    const button = document.createElement("button");
    button.textContent = "Occluded Click Target";
    button.scrollIntoView = vi.fn();
    document.body.append(button);
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    const executor = new ContentPageExecutor(document, "doc-raf-stall");
    try {
      const snapshot = executor.snapshot();
      const idx = snapshot.nodes.find((n) => n.name === "Occluded Click Target")?.index ?? 1;
      let resolved = false;
      const op = executor
        .execute({ type: "scroll", index: idx, revision: snapshot.revision })
        .then(() => {
          resolved = true;
        });
      await vi.advanceTimersByTimeAsync(160);
      await op;
      expect(resolved).toBe(true);
    } finally {
      executor.dispose();
      raf.mockRestore();
      vi.useRealTimers();
    }
  });

  it("traverses open shadow roots and marks frame boundaries", () => {
    const host = document.createElement("section");
    const shadow = host.attachShadow({ mode: "open" });
    const button = document.createElement("button");
    button.textContent = "Inside shadow";
    shadow.append(button);
    const frame = document.createElement("iframe");
    frame.title = "Payment frame";
    document.body.append(host, frame);

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();

    expect(snapshot.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Inside shadow" }),
        expect.objectContaining({ name: "Payment frame", frameBoundary: true }),
      ]),
    );
  });

  it("captures additional actionable controls with accurate roles and state", () => {
    document.body.innerHTML = `
      <input type="checkbox" aria-label="Remember me" checked>
      <input type="radio" aria-label="Monthly" checked>
      <input type="range" aria-label="Volume">
      <input type="search" aria-label="Search">
      <input type="number" aria-label="Quantity">
      <select aria-label="Plan">
        <option>Basic</option><option selected>Pro</option><option>Team</option>
      </select>
      <button tabindex="0" onclick="">Custom action</button>
      <div role="menuitemcheckbox" aria-label="Notifications" aria-checked="true"></div>
      <div role="slider" aria-label="Brightness"></div>
      <div aria-label="Open menu" aria-haspopup="menu"></div>
      <input id="named-by" aria-labelledby="named-by-label">
      <span id="named-by-label">Search by label</span>
      <details><summary>Advanced options</summary></details>
      <fieldset disabled><button aria-label="Disabled button"></button></fieldset>
      <div inert><button>Unavailable subtree</button></div>
      <button style="opacity: 0">Transparent control</button>
      <div contenteditable="false" aria-label="Not editable"></div>
    `;

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();
    const nodesByName = new Map(snapshot.nodes.map((node) => [node.name, node]));

    expect(nodesByName.get("Remember me")).toMatchObject({ role: "checkbox", checked: true });
    expect(nodesByName.get("Monthly")).toMatchObject({ role: "radio", checked: true });
    expect(nodesByName.get("Volume")).toMatchObject({ role: "slider" });
    expect(nodesByName.get("Search")).toMatchObject({ role: "searchbox" });
    expect(nodesByName.get("Quantity")).toMatchObject({ role: "spinbutton" });
    expect(nodesByName.get("Plan")).toMatchObject({
      role: "combobox",
      current: "Pro",
      options: ["Basic", "Pro", "Team"],
    });
    expect(nodesByName.get("Notifications")).toMatchObject({
      role: "menuitemcheckbox",
      checked: true,
    });
    expect(nodesByName.get("Brightness")).toMatchObject({ role: "slider" });
    expect(nodesByName.get("Open menu")).toBeDefined();
    expect(nodesByName.get("Search by label")).toMatchObject({ role: "textbox" });
    expect(nodesByName.get("Advanced options")).toMatchObject({ role: "button" });
    expect(nodesByName.get("Disabled button")).toMatchObject({ disabled: true });
    expect(nodesByName.has("Unavailable subtree")).toBe(false);
    expect(nodesByName.has("Transparent control")).toBe(false);
    expect(nodesByName.has("Not editable")).toBe(false);
  });

  it("does not expose sensitive select choices in the page snapshot", () => {
    document.body.innerHTML = `
      <select name="api_key">
        <option selected>secret-value</option><option>another-secret</option>
      </select>
    `;

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();

    expect(snapshot.nodes[0]).toMatchObject({ name: "api_key", value: "[redacted]" });
    expect(snapshot.nodes[0]).not.toHaveProperty("current");
    expect(snapshot.nodes[0]).not.toHaveProperty("options");
    expect(JSON.stringify(snapshot)).not.toContain("secret-value");
    expect(JSON.stringify(snapshot)).not.toContain("another-secret");
  });

  it("bounds control values and avoids sensitive placeholders", () => {
    document.body.innerHTML = `
      <input name="password" placeholder="private-placeholder" value="${"x".repeat(1_000)}">
      <input name="query" value="${"q".repeat(1_000)}">
      <textarea name="auth_token" placeholder="private-token-placeholder">safe body</textarea>
    `;

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();

    expect(snapshot.nodes[0]?.value).toBe("[redacted]");
    expect(snapshot.nodes[1]?.value).toBe(`${"q".repeat(512)}…`);
    expect(snapshot.nodes[0]?.name).toBe("password");
    expect(snapshot.nodes[2]?.name).toBe("auth_token");
    expect(JSON.stringify(snapshot)).not.toContain("private-placeholder");
    expect(JSON.stringify(snapshot)).not.toContain("private-token-placeholder");
  });

  it("bounds the actionable index and reports truncation", () => {
    document.body.innerHTML = Array.from(
      { length: 252 },
      (_, index) => `<button>Action ${index + 1}</button>`,
    ).join("");

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();

    expect(snapshot.nodes).toHaveLength(250);
    expect(snapshot.nodes.at(-1)?.name).toBe("Action 250");
    expect(snapshot.truncated).toBe(true);
  });

  it("bounds the serialized snapshot size and keeps the index map consistent", async () => {
    document.body.innerHTML = Array.from(
      { length: 160 },
      (_, index) => `<input aria-label="Field ${index}" value="${"界".repeat(512)}">`,
    ).join("");
    const executor = new ContentPageExecutor(document, "document-1");

    const snapshot = executor.snapshot();

    expect(snapshot.truncated).toBe(true);
    expect(snapshot.nodes.length).toBeLessThan(160);
    expect(new TextEncoder().encode(JSON.stringify(snapshot)).byteLength).toBeLessThanOrEqual(
      64 * 1024,
    );
    const last = snapshot.nodes.at(-1);
    if (!last) throw new Error("bounded snapshot has no indexed controls");
    const fields = document.querySelectorAll<HTMLInputElement>("input");
    const retained = fields[last.index - 1];
    const omitted = fields[last.index];
    if (!retained || !omitted) throw new Error("byte limit did not trim a DOM control");

    await executor.execute({
      type: "input",
      index: last.index,
      revision: snapshot.revision,
      value: "retained-index",
    });

    expect(retained.value).toBe("retained-index");
    await expect(
      executor.execute({
        type: "input",
        index: last.index + 1,
        revision: snapshot.revision,
        value: "must-not-target-omitted-control",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(omitted.value).toBe("界".repeat(512));
  });

  it("reports truncation when the DOM scan reaches its node ceiling", () => {
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < 20_050; index += 1) fragment.append(document.createElement("div"));
    const beyondScanLimit = document.createElement("button");
    beyondScanLimit.textContent = "Beyond scan limit";
    fragment.append(beyondScanLimit);
    document.body.append(fragment);

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();

    expect(snapshot.truncated).toBe(true);
    expect(snapshot.nodes).toEqual([]);
  });

  it("reports truncation when open shadow traversal reaches its depth ceiling", () => {
    let parent: ParentNode = document.body;
    for (let depth = 0; depth < 65; depth += 1) {
      const host = document.createElement("div");
      const shadow = host.attachShadow({ mode: "open" });
      parent.appendChild(host);
      parent = shadow;
    }

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();

    expect(snapshot.truncated).toBe(true);
  });

  it("omits elements whose rendered bounds are smaller than the interaction threshold", () => {
    const button = document.createElement("button");
    button.textContent = "Zero-size action";
    document.body.append(button);
    vi.spyOn(button, "getClientRects").mockReturnValue([
      new DOMRect(0, 0, 1, 1),
    ] as unknown as DOMRectList);
    vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1, 1));

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();

    expect(snapshot.nodes).toEqual([]);
  });

  it("cancels a pending snapshot and clears its readiness timer when the document closes", async () => {
    vi.useFakeTimers();
    const readyState = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    const removeListener = vi.spyOn(document, "removeEventListener");
    const executor = new ContentPageExecutor(document, "pending-snapshot-doc");
    try {
      const pending = executor.execute({ type: "snapshot" });

      executor.dispose();

      await expect(pending).rejects.toMatchObject({ code: "STALE_TARGET" });
      expect(removeListener).toHaveBeenCalledWith("DOMContentLoaded", expect.any(Function));
    } finally {
      executor.dispose();
      readyState.mockRestore();
      removeListener.mockRestore();
      vi.useRealTimers();
    }
  });

  it("redacts password and credential-like field values", () => {
    document.body.innerHTML = `
      <input type="password" value="hunter2" aria-label="Password">
      <input name="api_key" value="secret-token" aria-label="API key">
      <input name="query" value="public value" aria-label="Search">
    `;

    const snapshot = new ContentPageExecutor(document, "document-1").snapshot();

    expect(snapshot.nodes.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: "Password", value: "[redacted]" },
      { name: "API key", value: "[redacted]" },
      { name: "Search", value: "public value" },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("hunter2");
    expect(JSON.stringify(snapshot)).not.toContain("secret-token");
  });

  it("rejects an action from an older snapshot revision", async () => {
    document.body.innerHTML = "<button>First</button>";
    const executor = new ContentPageExecutor(document, "document-1");
    const first = executor.snapshot();
    document.body.innerHTML = "<button>Replacement</button>";
    executor.snapshot();

    await expect(executor.click({ index: 1, revision: first.revision })).rejects.toMatchObject({
      code: "STALE_TARGET",
    });
  });

  it("clicks only the element bound to the current revision", async () => {
    const button = document.createElement("button");
    button.textContent = "Run";
    const clicked = vi.fn();
    button.addEventListener("click", clicked);
    document.body.append(button);
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    await executor.click({ index: 1, revision: snapshot.revision });

    expect(clicked).toHaveBeenCalledOnce();
  });

  it("resolves an upstream idx against the latest snapshot when revision is omitted", async () => {
    document.body.innerHTML = '<input aria-label="Search"><button>Run</button>';
    const executor = new ContentPageExecutor(document, "document-1");
    executor.snapshot();
    const input = document.querySelector("input");
    if (!input) throw new Error("input fixture is missing");
    input.focus();
    const pressed = vi.fn();
    input.addEventListener("keydown", pressed);

    await executor.execute({ type: "input", index: 1, value: "query" });
    await executor.execute({ type: "pressKey", key: "Enter", modifiers: [], commitApproved: true });
    await executor.execute({ type: "click", index: 2 });

    expect(input.value).toBe("query");
    expect(pressed).toHaveBeenCalledOnce();
  });

  it("renders reading aids in the light DOM and clears them on dispose", async () => {
    document.body.innerHTML = "<article>Before target after</article>";
    const record = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      pageKey: "http://localhost/fixture",
      anchor: { exact: "target", prefix: "Before ", suffix: " after", start: 7, end: 13 },
      kind: "explanation",
      explanation: "用于验证页面渲染。",
      sources: [],
      source: "agent",
      createdAt: 1,
      updatedAt: 1,
    });
    const executor = new ContentPageExecutor(document, "document-1");
    const changes: CustomEvent[] = [];
    const onChange = (event: Event) => {
      if (event instanceof CustomEvent) changes.push(event);
    };
    window.addEventListener("__wa_ra", onChange);

    await expect(executor.execute({ type: "renderReadingAid", record })).resolves.toEqual({
      rendered: true,
      count: 1,
    });
    expect(document.querySelector("mark[data-duoflow-research]")?.textContent).toBe("target");
    expect(changes.at(-1)?.detail).toMatchObject({ action: "upsert", record: { id: record.id } });

    await expect(executor.execute({ type: "clearReadingAid", ids: [record.id] })).resolves.toEqual({
      removed: 1,
    });
    expect(changes.at(-1)?.detail).toEqual({ action: "remove", ids: [record.id] });
    window.removeEventListener("__wa_ra", onChange);

    executor.dispose();
    expect(document.querySelector("mark[data-duoflow-research]")).toBeNull();
    expect(document.body.textContent).toContain("Before target after");
  });

  it("retains and releases delegated page resources through content commands", async () => {
    document.body.innerHTML = "<main><p>可保留正文</p></main>";
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = await executor.execute({
      type: "getPageText",
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    if (!snapshot || typeof snapshot !== "object" || !("snapshotRef" in snapshot)) {
      throw new Error("snapshot fixture is missing");
    }
    const snapshotRef = String(snapshot.snapshotRef);
    const retained = await executor.execute({
      type: "retainPageResource",
      ref: snapshotRef,
      ownerConvId: "conversation-1",
      pageKey: location.href,
      authorizedResourceRefs: [snapshotRef],
    });
    expect(retained).toMatchObject({ leaseId: expect.stringMatching(/^page_lease_/u) });
    await expect(
      executor.execute({
        type: "releasePageResource",
        leaseId: String((retained as { leaseId: string }).leaseId),
      }),
    ).resolves.toEqual({ released: true });
    await expect(
      executor.execute({ type: "releasePageResource", leaseId: "page_lease_missing" }),
    ).resolves.toEqual({ released: false });
  });

  it("resolves model binding resources into persistence-safe annotation targets", async () => {
    document.body.innerHTML =
      "<main><p>前缀绑定正文后缀</p><article data-target>元素正文</article></main>";
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = await executor.execute({
      type: "getPageText",
      scope: "page",
      ownerConvId: "conversation-1",
      pageKey: location.href,
    });
    if (!snapshot || typeof snapshot !== "object" || !("snapshotRef" in snapshot)) {
      throw new Error("snapshot fixture is missing");
    }
    const resolved = await executor.execute({
      type: "resolveText",
      snapshotRef: String(snapshot.snapshotRef),
      ownerConvId: "conversation-1",
      pageKey: location.href,
      queries: [{ id: "bound", quote: { exact: "绑定正文" } }],
    });
    if (!resolved || typeof resolved !== "object" || !("items" in resolved)) {
      throw new Error("resolved fixture is missing");
    }
    const textRef = String((resolved.items as Array<{ textRef?: string }>)[0]?.textRef);
    await expect(
      executor.execute({
        type: "resolveAnnotationTarget",
        kind: "text",
        ref: textRef,
        ownerConvId: "conversation-1",
        pageKey: location.href,
        authorizedResourceRefs: [textRef],
      }),
    ).resolves.toMatchObject({
      kind: "text",
      anchor: { exact: "绑定正文", prefix: "前缀", suffix: "后缀" },
    });
  });

  it("reports a missing reading aid anchor instead of claiming it rendered", async () => {
    const record = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      pageKey: "http://localhost/fixture",
      anchor: { exact: "missing", prefix: "", suffix: "", start: 0, end: 7 },
      kind: "translation",
      translation: "不存在",
      sources: [],
      source: "agent",
      createdAt: 1,
      updatedAt: 1,
    });
    const executor = new ContentPageExecutor(document, "document-1");

    await expect(executor.execute({ type: "renderReadingAid", record })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("reconciles V3 annotations in Light DOM and reports reveal coverage", async () => {
    document.body.innerHTML = "<article>Before target after</article>";
    const record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: "http://localhost/fixture",
      target: { kind: "text", anchor: { exact: "target", prefix: "Before ", suffix: " after" } },
      presentation: { style: "highlight", color: "yellow" },
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      provenance: { source: "agent", sourceConvId: "conversation-1" },
      tombstone: false,
    });
    const executor = new ContentPageExecutor(document, "document-1");

    await expect(
      executor.execute({ type: "renderPageAnnotations", action: "reconcile", records: [record] }),
    ).resolves.toMatchObject({
      coverage: { storage: true, dom: true },
      results: [{ id: record.id, status: "rendered" }],
    });
    expect(document.querySelector("mark[data-duoflow-annotation-v3]")).not.toBeNull();
    await expect(
      executor.execute({ type: "renderPageAnnotations", action: "reveal", id: record.id }),
    ).resolves.toMatchObject({ revealed: true });
  });

  it("stages and renders more than 500 annotations in bounded messages", async () => {
    const records = Array.from({ length: 620 }, () =>
      PageAnnotationRecordSchema.parse({
        schemaVersion: 3,
        id: createId("annotation"),
        pageKey: "http://localhost/fixture",
        target: {
          kind: "element",
          selectorHint: "[data-missing-annotation-target]",
          fingerprint: "missing",
        },
        presentation: { style: "outline", color: "yellow" },
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
        provenance: { source: "agent", sourceConvId: "conversation-1" },
        tombstone: false,
      }),
    );
    const executor = new ContentPageExecutor(document, "document-1");
    const batchId = "annotation-reconcile-test";

    await executor.execute({ type: "renderPageAnnotations", action: "beginReconcile", batchId });
    for (let offset = 0; offset < records.length; offset += 100) {
      await executor.execute({
        type: "renderPageAnnotations",
        action: "appendReconcile",
        batchId,
        records: records.slice(offset, offset + 100),
      });
    }
    const result = await executor.execute({
      type: "renderPageAnnotations",
      action: "commitReconcile",
      batchId,
    });

    expect(result).toMatchObject({
      coverage: { storage: true, dom: true },
      results: expect.arrayContaining([
        expect.objectContaining({ id: records[0]?.id, status: "unresolved" }),
        expect.objectContaining({ id: records[619]?.id, status: "unresolved" }),
      ]),
    });
    expect((result as { results: unknown[] }).results).toHaveLength(620);
  });

  it("dispatches hover before right-click and modified double-click event sequences", async () => {
    document.body.innerHTML = '<button aria-label="Target">Target</button>';
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();
    const target = document.querySelector("button");
    if (!target) throw new Error("click fixture is missing");
    const observed: Array<{ type: string; detail: number; ctrlKey: boolean }> = [];
    for (const type of [
      "pointerover",
      "pointerenter",
      "mouseover",
      "mouseenter",
      "pointermove",
      "mousemove",
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "contextmenu",
      "click",
      "dblclick",
    ]) {
      target.addEventListener(type, (event) => {
        const mouse = event as MouseEvent;
        observed.push({ type, detail: mouse.detail, ctrlKey: mouse.ctrlKey });
      });
    }

    await executor.execute({
      type: "click",
      index: 1,
      revision: snapshot.revision,
      button: "right",
      clickCount: 1,
      modifiers: ["ctrl"],
    });
    await executor.execute({
      type: "click",
      index: 1,
      revision: snapshot.revision,
      button: "left",
      clickCount: 2,
      modifiers: [],
    });

    expect(observed.slice(0, 6).map(({ type }) => type)).toEqual([
      "pointerover",
      "pointerenter",
      "mouseover",
      "mouseenter",
      "pointermove",
      "mousemove",
    ]);
    expect(observed.slice(6, 11).map(({ type }) => type)).toEqual([
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "contextmenu",
    ]);
    expect(observed.slice(6, 11).every(({ ctrlKey }) => ctrlKey)).toBe(true);
    expect(observed.some(({ type, detail }) => type === "dblclick" && detail === 2)).toBe(true);
  });

  it("cancels scroll stabilization when the document executor is disposed", async () => {
    document.body.innerHTML = '<button aria-label="Moving target">Target</button>';
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();
    const pendingClick = executor.execute({
      type: "click",
      index: 1,
      revision: snapshot.revision,
    });

    executor.dispose();

    await expect(pendingClick).rejects.toMatchObject({ code: "STALE_TARGET" });
  });

  it("cancels scroll stabilization when the page command signal aborts", async () => {
    document.body.innerHTML = '<button aria-label="Moving target">Target</button>';
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();
    const controller = new AbortController();
    const pendingClick = executor.execute(
      { type: "click", index: 1, revision: snapshot.revision },
      controller.signal,
    );
    const abortReason = new DOMException("fixture cancelled", "AbortError");

    controller.abort(abortReason);

    await expect(pendingClick).rejects.toBe(abortReason);
  });

  it("dispatches the final click for a triple-click and reports modifier key fields", async () => {
    document.body.innerHTML = '<button aria-label="Target">Target</button>';
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();
    const target = document.querySelector("button");
    if (!target) throw new Error("click fixture is missing");
    const clicks: string[] = [];
    target.addEventListener("click", (event) => clicks.push(`click:${event.detail}`));
    target.addEventListener("dblclick", (event) => clicks.push(`dblclick:${event.detail}`));

    await executor.execute({
      type: "click",
      index: 1,
      revision: snapshot.revision,
      clickCount: 3,
    });
    const keys: KeyboardEvent[] = [];
    for (const type of ["keydown", "keypress", "keyup"] as const) {
      target.addEventListener(type, (event) => keys.push(event));
    }
    await executor.execute({
      type: "pressKey",
      index: 1,
      revision: snapshot.revision,
      key: "Shift",
      modifiers: ["ctrl"],
    });

    expect(clicks).toEqual(["click:3", "dblclick:3", "click:3"]);
    expect(keys).toHaveLength(3);
    expect(keys.map(({ keyCode, location, ctrlKey }) => ({ keyCode, location, ctrlKey }))).toEqual(
      Array(3).fill({ keyCode: 16, location: 1, ctrlKey: true }),
    );
    expect(keys[0]?.code).toBe("ShiftLeft");
    expect(keys[0]?.which).toBe(16);
  });

  it("dispatches the full pointer and mouse hover sequence", async () => {
    document.body.innerHTML = '<button aria-label="Hover target">Target</button>';
    const target = document.querySelector("button");
    if (!target) throw new Error("hover fixture is missing");
    const events: string[] = [];
    for (const type of [
      "pointerover",
      "pointerenter",
      "mouseover",
      "mouseenter",
      "pointermove",
      "mousemove",
    ]) {
      target.addEventListener(type, () => events.push(type));
    }
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    await executor.execute({ type: "hover", index: 1, revision: snapshot.revision });

    expect(events).toEqual([
      "pointerover",
      "pointerenter",
      "mouseover",
      "mouseenter",
      "pointermove",
      "mousemove",
    ]);
  });

  it("observes a page mutation scheduled in the next macrotask", async () => {
    document.body.innerHTML = `
      <button aria-label="Page target">Page target</button>
      <output id="page-result"></output>
    `;
    const target = document.querySelector("button");
    const pageResult = document.querySelector("#page-result");
    if (!target || !pageResult) throw new Error("page mutation fixtures are missing");
    target.addEventListener("click", () => {
      window.setTimeout(() => pageResult.append("updated"), 0);
    });
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    await expect(
      executor.execute({ type: "click", index: 1, revision: snapshot.revision }),
    ).resolves.toMatchObject({ clicked: true, verified: true });
    expect(pageResult.textContent).toBe("updated");
  });

  it("does not count owned UI mutations as page click effects", async () => {
    document.body.innerHTML = `
      <button aria-label="Page target">Page target</button>
      <div data-duoflow-owned></div>
    `;
    const target = document.querySelector("button");
    const ownedUi = document.querySelector("[data-duoflow-owned]");
    if (!target || !ownedUi) throw new Error("click observer fixtures are missing");
    target.addEventListener("click", () => {
      window.setTimeout(() => ownedUi.setAttribute("data-pulse", "done"), 0);
    });
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    await expect(
      executor.execute({ type: "click", index: 1, revision: snapshot.revision }),
    ).resolves.toMatchObject({
      clicked: true,
      verified: false,
      message:
        "点击事件已派发，但未观察到页面变化；请调用 page_snapshot 或 wait_for 验证结果后再继续。",
    });
    expect(ownedUi.getAttribute("data-pulse")).toBe("done");
  });

  it("marks an uncancelled current-tab link click as navigation pending", async () => {
    document.body.innerHTML = '<a href="https://example.test/next">Next page</a>';
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();
    const reportJsdomNavigation = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(
        executor.execute({ type: "click", index: 1, revision: snapshot.revision }),
      ).resolves.toMatchObject({
        clicked: true,
        verified: false,
        navigation_pending: true,
        message:
          "导航点击已派发，但当前文档尚未观察到跳转；若页面未加载新地址，请重新截图或调用 page_snapshot 验证。",
      });
    } finally {
      reportJsdomNavigation.mockRestore();
    }
  });

  it("does not report navigation pending when a link click is cancelled", async () => {
    document.body.innerHTML = '<a href="https://example.test/next">Cancelled link</a>';
    const link = document.querySelector("a");
    if (!link) throw new Error("link fixture is missing");
    link.addEventListener("click", (event) => event.preventDefault());
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    const result = await executor.execute({
      type: "click",
      index: 1,
      revision: snapshot.revision,
    });
    expect(result).toMatchObject({ clicked: true, verified: false });
    expect(result).not.toHaveProperty("navigation_pending");
  });

  it("reports a coordinate link click as navigation pending", async () => {
    document.body.innerHTML = '<a href="https://example.test/next">Next page</a>';
    const link = document.querySelector("a");
    if (!link) throw new Error("coordinate link fixture is missing");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => link),
    });
    const executor = new ContentPageExecutor(document, "document-1");
    const reportJsdomNavigation = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(executor.execute({ type: "clickAt", x: 20, y: 20 })).resolves.toMatchObject({
        clicked: true,
        verified: false,
        navigation_pending: true,
      });
    } finally {
      reportJsdomNavigation.mockRestore();
    }
  });

  it("keeps coordinate navigation status when the hit is inside a link", async () => {
    document.body.innerHTML =
      '<a href="https://example.test/next"><span id="hit">Next page</span></a>';
    const hit = document.querySelector<HTMLSpanElement>("#hit");
    if (!hit) throw new Error("nested coordinate link fixture is missing");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => hit),
    });
    const executor = new ContentPageExecutor(document, "document-1");
    const reportJsdomNavigation = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(executor.execute({ type: "clickAt", x: 20, y: 20 })).resolves.toMatchObject({
        clicked: true,
        verified: false,
        navigation_pending: true,
        hit: "span#hit",
      });
    } finally {
      reportJsdomNavigation.mockRestore();
    }
  });

  it("invalidates coordinate approval when the actionable ancestor changes", async () => {
    document.body.innerHTML = '<button id="old"><span id="hit">Action</span></button>';
    const oldAction = document.querySelector<HTMLButtonElement>("#old");
    const hit = document.querySelector<HTMLSpanElement>("#hit");
    if (!oldAction || !hit) throw new Error("coordinate approval fixtures are missing");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => hit),
    });
    const executor = new ContentPageExecutor(document, "document-1");
    const resolution = await executor.execute({ type: "resolveClickAt", x: 20, y: 20 });
    const targetToken = (resolution as { targetToken: string }).targetToken;
    const replacementLink = document.createElement("a");
    replacementLink.href = "https://example.test/next";
    const clicked = vi.fn();
    replacementLink.addEventListener("click", clicked);
    replacementLink.append(hit);
    oldAction.remove();

    await expect(
      executor.execute({ type: "clickAt", x: 20, y: 20, expectedTargetToken: targetToken }),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    expect(clicked).not.toHaveBeenCalled();
  });

  it("dispatches coordinate clicks on the nearest actionable ancestor", async () => {
    document.body.innerHTML = '<button id="parent"><span id="hit">Action</span></button>';
    const parent = document.querySelector<HTMLButtonElement>("#parent");
    const hit = document.querySelector<HTMLSpanElement>("#hit");
    if (!parent || !hit) throw new Error("nested coordinate fixtures are missing");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => hit),
    });
    const parentClick = vi.fn((event: MouseEvent) => {
      parent.setAttribute("aria-pressed", String(event.target === parent));
    });
    const hitClick = vi.fn();
    parent.addEventListener("click", parentClick);
    hit.addEventListener("click", hitClick);
    const executor = new ContentPageExecutor(document, "document-1");

    await expect(executor.execute({ type: "clickAt", x: 20, y: 20 })).resolves.toMatchObject({
      clicked: true,
      verified: true,
      hit: "span#hit",
    });
    expect(parentClick).toHaveBeenCalledOnce();
    expect(hitClick).not.toHaveBeenCalled();
    expect(parent.getAttribute("aria-pressed")).toBe("true");
  });

  it("converts document coordinates to viewport coordinates and reports the hit and effect", async () => {
    document.body.innerHTML = '<button id="canvas-target">Canvas action</button>';
    const target = document.querySelector("button");
    if (!(target instanceof HTMLButtonElement)) throw new Error("coordinate target is missing");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => target),
    });
    vi.spyOn(window, "scrollX", "get").mockReturnValue(20);
    vi.spyOn(window, "scrollY", "get").mockReturnValue(50);
    const observed = vi.fn();
    target.addEventListener("click", (event) => {
      observed({ x: event.clientX, y: event.clientY, ctrlKey: event.ctrlKey });
      target.setAttribute("aria-pressed", "true");
    });
    const executor = new ContentPageExecutor(document, "document-1");

    await expect(
      executor.execute({
        type: "clickAt",
        x: 120,
        y: 250,
        space: "document",
        button: "left",
        clickCount: 1,
        modifiers: ["ctrl"],
      }),
    ).resolves.toEqual({
      clicked: true,
      verified: true,
      hit: "button#canvas-target",
    });
    expect(document.elementFromPoint).toHaveBeenCalledWith(100, 200);
    expect(observed).toHaveBeenCalledWith({ x: 100, y: 200, ctrlKey: true });
  });

  it("reports a coordinate click without an observed page effect as unverified", async () => {
    document.body.innerHTML = '<canvas class="map-layer"></canvas>';
    const target = document.querySelector("canvas");
    if (!(target instanceof HTMLCanvasElement)) throw new Error("canvas target is missing");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => target),
    });
    const executor = new ContentPageExecutor(document, "document-1");

    await expect(executor.execute({ type: "clickAt", x: 40, y: 60 })).resolves.toEqual({
      clicked: true,
      verified: false,
      hit: "canvas.map-layer",
      message:
        "点击事件已派发，但未观察到页面变化；请调用 page_snapshot 或 wait_for 验证结果后再继续。",
    });
  });

  it("maps element screenshot coordinates from their document origin", async () => {
    document.body.innerHTML = '<button id="element-shot-target">Element action</button>';
    const target = document.querySelector("button");
    if (!(target instanceof HTMLButtonElement)) throw new Error("element target is missing");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => target),
    });
    vi.spyOn(window, "scrollX", "get").mockReturnValue(200);
    vi.spyOn(window, "scrollY", "get").mockReturnValue(300);
    const observed = vi.fn();
    target.addEventListener("click", (event) => observed(event.clientX, event.clientY));
    const executor = new ContentPageExecutor(document, "document-1");

    await executor.execute({
      type: "clickAt",
      x: 25,
      y: 40,
      space: "element",
      originX: 500,
      originY: 700,
    });

    expect(document.elementFromPoint).toHaveBeenCalledWith(325, 440);
    expect(observed).toHaveBeenCalledWith(325, 440);
    await expect(
      executor.execute({ type: "clickAt", x: 25, y: 40, space: "element" }),
    ).rejects.toThrow();
  });

  it("maps space='normalized' (0..1) coordinates to viewport pixels and rejects out-of-range values", async () => {
    document.body.innerHTML = '<div id="slot">Calendar Slot</div>';
    const target = document.getElementById("slot");
    if (!target) throw new Error("slot missing");
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1200);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => target),
    });
    const observed = vi.fn();
    target.addEventListener("click", (event) => observed(event.clientX, event.clientY));
    const executor = new ContentPageExecutor(document, "document-1");

    await executor.execute({ type: "clickAt", x: 0.5, y: 0.25, space: "normalized" });

    expect(document.elementFromPoint).toHaveBeenCalledWith(600, 200);
    expect(observed).toHaveBeenCalledWith(600, 200);
    await expect(
      executor.execute({ type: "clickAt", x: 1.5, y: 0.5, space: "normalized" }),
    ).rejects.toThrow(/0\.\.1/u);
  });

  it("refuses an unapproved form submit click and Enter, and classifies them as commits", async () => {
    document.body.innerHTML =
      '<form action="/post" method="post"><input name="custname"><button>Submit order</button></form>';
    const form = document.querySelector("form");
    if (!form) throw new Error("form missing");
    const submitted = vi.fn((event: Event) => event.preventDefault());
    form.addEventListener("submit", submitted);
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = (await executor.execute({ type: "snapshot" })) as {
      nodes: Array<{ index: number; tag: string }>;
    };
    const button = snapshot.nodes.find((node) => node.tag === "button");
    const input = snapshot.nodes.find((node) => node.tag === "input");
    if (!button || !input) throw new Error("snapshot nodes missing");

    await expect(
      executor.execute({ type: "classifyTarget", index: button.index }),
    ).resolves.toMatchObject({
      risk: "page-commit",
      label: "Submit order",
      method: "POST",
      fields: [{ name: "custname", value: "" }],
    });
    await expect(
      executor.execute({ type: "classifyTarget", index: input.index, key: "Enter" }),
    ).resolves.toMatchObject({ risk: "page-commit" });
    await expect(executor.execute({ type: "click", index: button.index })).rejects.toThrow(
      /需要用户批准/u,
    );
    await expect(
      executor.execute({ type: "pressKey", index: input.index, key: "Enter" }),
    ).rejects.toThrow(/需要用户批准/u);
    expect(submitted).not.toHaveBeenCalled();
  });

  it("rejects an approved coordinate click when the resolved target changed", async () => {
    document.body.innerHTML =
      '<button id="first" type="submit">提交订单</button><button id="second">取消</button>';
    const first = document.querySelector("#first");
    const second = document.querySelector("#second");
    if (!(first instanceof HTMLButtonElement) || !(second instanceof HTMLButtonElement)) {
      throw new Error("fixture buttons missing");
    }
    let hit: Element = first;
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => hit,
    });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 600 });
    const executor = new ContentPageExecutor(document, "document-1");
    const resolution = await executor.execute({ type: "resolveClickAt", x: 20, y: 30 });

    expect(resolution).toMatchObject({
      hit: "button#first",
      risk: "page-commit",
      targetToken: expect.any(String),
    });

    hit = second;
    const clicked = vi.fn();
    second.addEventListener("click", clicked);
    await expect(
      executor.execute({
        type: "clickAt",
        x: 20,
        y: 30,
        expectedTargetToken: (resolution as { targetToken: string }).targetToken,
      }),
    ).rejects.toMatchObject({
      code: "STALE_TARGET",
      message: "审批后坐标命中目标已变化，请重新截图并重试",
    });
    expect(clicked).not.toHaveBeenCalled();
  });

  it("rejects a coordinate click when focusing its target changes the hit target", async () => {
    document.body.innerHTML =
      '<button id="first">First</button><button id="second">Second</button>';
    const first = document.querySelector<HTMLButtonElement>("#first");
    const second = document.querySelector<HTMLButtonElement>("#second");
    if (!first || !second) throw new Error("focus guard fixtures are missing");
    let hit: Element = first;
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => hit,
    });
    first.addEventListener("focus", () => {
      hit = second;
    });
    const clicked = vi.fn();
    second.addEventListener("click", clicked);
    const executor = new ContentPageExecutor(document, "document-1");

    await expect(executor.execute({ type: "clickAt", x: 20, y: 20 })).rejects.toMatchObject({
      code: "STALE_TARGET",
      message: "聚焦后坐标命中目标已变化，请重新截图并重试",
    });
    expect(clicked).not.toHaveBeenCalled();
  });

  it("refuses coordinate clicks outside the viewport or on extension UI", async () => {
    document.body.innerHTML = "<div data-duoflow-root><button>Stop</button></div>";
    const target = document.querySelector("button");
    if (!(target instanceof HTMLButtonElement)) throw new Error("extension target is missing");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => target),
    });
    const executor = new ContentPageExecutor(document, "document-1");

    await expect(executor.execute({ type: "clickAt", x: -1, y: 20 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(executor.execute({ type: "clickAt", x: 20, y: 20 })).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
  });

  it("resolves coordinate clicks through extension UI to the underlying page target", async () => {
    document.body.innerHTML = `
      <button id="page-target">页面操作</button>
      <div data-duoflow-root><button id="extension-control">Stop</button></div>
    `;
    const pageTarget = document.querySelector("#page-target");
    const extensionControl = document.querySelector("#extension-control");
    if (!(pageTarget instanceof HTMLButtonElement) || !(extensionControl instanceof HTMLElement)) {
      throw new Error("coordinate fixtures are missing");
    }
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => extensionControl),
    });
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: vi.fn(() => [extensionControl, pageTarget]),
    });
    const clicked = vi.fn();
    pageTarget.addEventListener("click", clicked);
    const executor = new ContentPageExecutor(document, "document-1");

    await expect(executor.execute({ type: "clickAt", x: 20, y: 20 })).resolves.toMatchObject({
      clicked: true,
      hit: "button#page-target",
    });
    expect(clicked).toHaveBeenCalledOnce();
  });

  it("fills a hidden file input by its associated label and reports the confirmed boundary", async () => {
    class TestDataTransfer {
      readonly files: File[] = [];
      readonly items = { add: (file: File) => this.files.push(file) };
    }
    vi.stubGlobal("DataTransfer", TestDataTransfer);
    document.body.innerHTML = `
      <label for="report-input">Quarterly report</label>
      <input id="report-input" name="reports" type="file" accept=".csv" multiple hidden>
    `;
    const input = document.querySelector<HTMLInputElement>("input[type=file]");
    if (!input) throw new Error("file input fixture is missing");
    Object.defineProperty(input, "files", { configurable: true, writable: true, value: null });
    const events: string[] = [];
    input.addEventListener("change", () => events.push("change"));
    input.addEventListener("input", () => events.push("input"));
    const executor = new ContentPageExecutor(document, "document-1");

    const result = await executor.execute({
      type: "uploadFiles",
      target: { label: "Quarterly report" },
      files: [
        { name: "q1.csv", mimeType: "text/csv", base64: "YQ==" },
        { name: "q2.csv", mimeType: "text/csv", base64: "Yg==" },
      ],
    });

    expect(result).toMatchObject({
      status: "control_filled",
      serverConfirmed: false,
      fileCount: 2,
      files: [
        { name: "q1.csv", bytes: 1 },
        { name: "q2.csv", bytes: 1 },
      ],
    });
    expect((input.files as unknown as File[]).map(({ name }) => name)).toEqual([
      "q1.csv",
      "q2.csv",
    ]);
    expect(events).toEqual(["change", "input"]);
    executor.dispose();
  });

  it("rejects ambiguous controls, accept mismatches, and multiple files on a single-file input", async () => {
    const executor = new ContentPageExecutor(document, "document-1");
    document.body.innerHTML = `
      <input type="file" name="documents" accept=".csv">
      <input type="file" name="documents" accept=".csv">
    `;
    await expect(
      executor.execute({
        type: "uploadFiles",
        target: { name: "documents" },
        files: [{ name: "report.csv", mimeType: "text/csv", base64: "YQ==" }],
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    document.body.innerHTML = '<input type="file" name="documents" accept=".pdf">';
    await expect(
      executor.execute({
        type: "uploadFiles",
        target: { name: "documents" },
        files: [{ name: "report.csv", mimeType: "text/csv", base64: "YQ==" }],
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    document.body.innerHTML = '<input type="file" name="documents">';
    await expect(
      executor.execute({
        type: "uploadFiles",
        target: { name: "documents" },
        files: [
          { name: "one.txt", mimeType: "text/plain", base64: "YQ==" },
          { name: "two.txt", mimeType: "text/plain", base64: "Yg==" },
        ],
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    executor.dispose();
  });

  it("rejects disabled, replaced, and changed upload targets held by a lease", async () => {
    const executor = new ContentPageExecutor(document, "document-1");
    document.body.innerHTML = '<input id="upload" type="file" accept=".txt" multiple>';
    const original = document.querySelector<HTMLInputElement>("#upload");
    if (!original) throw new Error("file input fixture is missing");

    const prepare = () =>
      executor.execute({ type: "prepareUploadTarget", target: { selector: "#upload" } });
    const upload = (uploadTargetToken: string) =>
      executor.execute({
        type: "uploadFiles",
        uploadTargetToken,
        files: [{ name: "notes.txt", mimeType: "text/plain", base64: "YQ==" }],
      });

    original.disabled = true;
    await expect(prepare()).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    original.disabled = false;

    const detachedLease = (await prepare()) as { uploadTargetToken: string };
    const replacement = original.cloneNode() as HTMLInputElement;
    original.replaceWith(replacement);
    await expect(upload(detachedLease.uploadTargetToken)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    const acceptLease = (await prepare()) as { uploadTargetToken: string };
    replacement.accept = ".pdf";
    await expect(upload(acceptLease.uploadTargetToken)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });

    replacement.accept = ".txt";
    const multipleLease = (await prepare()) as { uploadTargetToken: string };
    replacement.multiple = false;
    await expect(
      executor.execute({
        type: "uploadFiles",
        uploadTargetToken: multipleLease.uploadTargetToken,
        files: [
          { name: "one.txt", mimeType: "text/plain", base64: "YQ==" },
          { name: "two.txt", mimeType: "text/plain", base64: "Yg==" },
        ],
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    const disabledLease = (await prepare()) as { uploadTargetToken: string };
    replacement.disabled = true;
    await expect(upload(disabledLease.uploadTargetToken)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(replacement.files).toHaveLength(0);
    executor.dispose();
  });

  it("enforces upload count, per-file, and aggregate byte limits", async () => {
    const executor = new ContentPageExecutor(document, "document-1");
    const files = Array.from({ length: 11 }, (_, index) => ({
      name: `file-${index}.txt`,
      mimeType: "text/plain",
      base64: "",
    }));
    await expect(executor.execute({ type: "uploadFiles", index: 1, files })).rejects.toThrow();
    executor.dispose();

    expect(base64ByteLength("w6k=")).toBe(2);

    expect(
      uploadFileSizeViolation([
        { name: "one.bin", bytes: MAX_UPLOAD_FILE_BYTES },
        { name: "two.bin", bytes: MAX_UPLOAD_FILE_BYTES },
        { name: "tail.bin", bytes: MAX_UPLOAD_TOTAL_BYTES - 2 * MAX_UPLOAD_FILE_BYTES },
      ]),
    ).toBeNull();
    expect(
      uploadFileSizeViolation([
        { name: "one.bin", bytes: MAX_UPLOAD_FILE_BYTES },
        { name: "two.bin", bytes: MAX_UPLOAD_FILE_BYTES },
        { name: "tail.bin", bytes: MAX_UPLOAD_TOTAL_BYTES - 2 * MAX_UPLOAD_FILE_BYTES + 1 },
      ]),
    ).toContain("64 MiB");
    expect(
      uploadFileSizeViolation([{ name: "large.bin", bytes: MAX_UPLOAD_FILE_BYTES + 1 }]),
    ).toContain("30 MiB");
  });

  it("binds the stopped recording to its revision and rejects another conversation", async () => {
    const executor = new ContentPageExecutor(document, "document-1");
    await executor.execute({
      type: "manageSkillRecording",
      action: "start",
      conversationId: "conversation-a",
      goal: "保存报表",
    });
    await executor.execute({
      type: "manageSkillRecording",
      action: "stop",
      conversationId: "conversation-a",
    });
    await executor.execute({
      type: "manageSkillRecording",
      action: "setArtifact",
      conversationId: "conversation-a",
      artifact: {
        fileRef: "file_ref_1",
        path: "skills/recordings/skill_demo_test.json",
        revision: "revision_1",
      },
    });
    await expect(
      executor.execute({
        type: "manageSkillRecording",
        action: "status",
        conversationId: "conversation-a",
      }),
    ).resolves.toMatchObject({ state: { artifact: { revision: "revision_1" } } });
    await expect(
      executor.execute({
        type: "manageSkillRecording",
        action: "status",
        conversationId: "conversation-b",
      }),
    ).resolves.toMatchObject({ ok: false, code: "recording_session_mismatch" });
    executor.dispose();
  });

  it("rejects cancellation when the recording no longer matches the observed state", async () => {
    const executor = new ContentPageExecutor(document, "document-1");
    await executor.execute({
      type: "manageSkillRecording",
      action: "start",
      conversationId: "conversation-a",
      goal: "保存报表",
    });
    const status = (await executor.execute({
      type: "manageSkillRecording",
      action: "status",
      conversationId: "conversation-a",
    })) as { state?: { id?: string; updatedAt?: number } };
    const expectedState = {
      recordingId: status.state?.id ?? null,
      updatedAt: status.state?.updatedAt ?? null,
    };

    await expect(
      executor.execute({
        type: "manageSkillRecording",
        action: "cancel",
        conversationId: "conversation-a",
        expectedState: { ...expectedState, updatedAt: (expectedState.updatedAt ?? 0) + 1 },
      }),
    ).resolves.toMatchObject({ ok: false, code: "recording_changed" });
    await expect(
      executor.execute({
        type: "manageSkillRecording",
        action: "status",
        conversationId: "conversation-a",
      }),
    ).resolves.toMatchObject({ state: { id: status.state?.id, status: "recording" } });
    await expect(
      executor.execute({
        type: "manageSkillRecording",
        action: "cancel",
        conversationId: "conversation-a",
        expectedState,
      }),
    ).resolves.toMatchObject({ ok: true });
    executor.dispose();
  });

  it("sets ordinary input values and refuses sensitive fields", async () => {
    document.body.innerHTML = `
      <input aria-label="Query">
      <input type="password" aria-label="Password">
    `;
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    await executor.input({ index: 1, revision: snapshot.revision, value: "browser agent" });
    expect((document.querySelector('[aria-label="Query"]') as HTMLInputElement).value).toBe(
      "browser agent",
    );
    await expect(
      executor.input({ index: 2, revision: snapshot.revision, value: "do-not-write" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect((document.querySelector('[aria-label="Password"]') as HTMLInputElement).value).toBe("");
  });

  it("uses native setters and beforeinput semantics for controlled and rich-text editors", async () => {
    document.body.innerHTML = `
      <input aria-label="Controlled input">
      <div contenteditable="true" role="textbox" aria-label="Rich editor">old</div>
    `;
    const input = document.querySelector("input");
    const editor = document.querySelector('[contenteditable="true"]');
    if (!(input instanceof HTMLInputElement) || !(editor instanceof HTMLElement)) {
      throw new Error("input fixtures are missing");
    }
    let nativeSetterCalls = 0;
    Object.defineProperty(input, "value", {
      configurable: true,
      get: () => "tracked-instance-value",
      set: () => undefined,
    });
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!nativeSetter) throw new Error("native input setter is unavailable");
    const setterSpy = vi
      .spyOn(HTMLInputElement.prototype, "value", "set")
      .mockImplementation(function (this: HTMLInputElement, value: string) {
        nativeSetterCalls += 1;
        nativeSetter.call(this, value);
      });
    const editorEvents: Array<{ type: string; inputType?: string; data?: string | null }> = [];
    for (const type of ["beforeinput", "input", "change"]) {
      editor.addEventListener(type, (event) => {
        const inputEvent = event as InputEvent;
        editorEvents.push({ type, inputType: inputEvent.inputType, data: inputEvent.data });
      });
    }
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    await executor.input({ index: 1, revision: snapshot.revision, value: "new input" });
    await executor.input({ index: 2, revision: snapshot.revision, value: "new rich text" });

    expect(nativeSetterCalls).toBe(1);
    expect(editor.textContent).toBe("new rich text");
    expect(editorEvents).toEqual([
      { type: "beforeinput", inputType: "deleteContent", data: null },
      { type: "beforeinput", inputType: "insertText", data: "new rich text" },
      { type: "input", inputType: "insertText", data: "new rich text" },
      { type: "change", inputType: undefined, data: undefined },
    ]);
    setterSpy.mockRestore();
  });

  it("executes the complete indexed interaction set against the current revision", async () => {
    document.body.innerHTML = `
      <button aria-label="Menu">Menu</button>
      <select aria-label="Region"><option value="cn">中国</option><option value="us">美国</option></select>
      <input type="checkbox" aria-label="Accept">
      <div role="button" tabindex="0" aria-label="Drop target">Target</div>
    `;
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();
    const button = document.querySelector("button");
    const select = document.querySelector("select");
    const checkbox = document.querySelector('input[type="checkbox"]');
    const target = document.querySelector('[aria-label="Drop target"]');
    if (!button || !select || !checkbox || !target)
      throw new Error("interaction fixture is missing");
    const keydown = vi.fn();
    const hovered = vi.fn();
    button.addEventListener("keydown", keydown);
    target.addEventListener("mouseover", hovered);

    await executor.execute({
      type: "pressKey",
      index: 1,
      revision: snapshot.revision,
      key: "Enter",
      modifiers: ["ctrl"],
    });
    await executor.execute({
      type: "selectOption",
      index: 2,
      revision: snapshot.revision,
      values: ["美国"],
    });
    await executor.execute({
      type: "check",
      index: 3,
      revision: snapshot.revision,
      checked: true,
    });
    await executor.execute({ type: "hover", index: 4, revision: snapshot.revision });

    expect(keydown).toHaveBeenCalledOnce();
    expect(keydown.mock.calls[0]?.[0]).toMatchObject({
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      ctrlKey: true,
    });
    expect((select as HTMLSelectElement).value).toBe("us");
    expect((checkbox as HTMLInputElement).checked).toBe(true);
    expect(hovered).toHaveBeenCalledOnce();
    await expect(
      executor.execute({ type: "getElementText", index: 4, revision: snapshot.revision }),
    ).resolves.toEqual({ text: "Target" });
  });

  it("toggles ARIA switches and scrolls using page directions", async () => {
    document.body.innerHTML = '<button role="switch" aria-checked="false">Feature</button>';
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();
    const switchElement = document.querySelector('[role="switch"]');
    if (!switchElement) throw new Error("switch fixture is missing");
    switchElement.addEventListener("click", () => {
      switchElement.setAttribute(
        "aria-checked",
        switchElement.getAttribute("aria-checked") === "true" ? "false" : "true",
      );
    });
    const scrollBy = vi.spyOn(window, "scrollBy").mockImplementation(() => undefined);
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);

    await executor.execute({
      type: "check",
      index: 1,
      revision: snapshot.revision,
    });
    await executor.execute({ type: "scroll", direction: "down", x: 0, y: 0 });
    await executor.execute({ type: "scroll", direction: "top", x: 0, y: 0 });

    expect(switchElement.getAttribute("aria-checked")).toBe("true");
    expect(scrollBy).toHaveBeenCalledWith({
      top: Math.round(window.innerHeight * 0.8),
      behavior: "smooth",
    });
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });

    // Explicit y distance combined with direction must be honored instead of ignored.
    await executor.execute({ type: "scroll", direction: "down", y: 1200 });
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 1200, behavior: "smooth" });
  });

  it("executes distinct HTML5 and mouse-track drag modes", async () => {
    document.body.innerHTML = `
      <button draggable="true" aria-label="Source">Source</button>
      <button aria-label="Target">Target</button>
    `;
    class FixtureDataTransfer {
      dropEffect = "none";
      effectAllowed = "all";
      readonly files = [];
      readonly items = [];
      readonly types = [];
      clearData() {}
      getData() {
        return "";
      }
      setData() {}
      setDragImage() {}
    }
    vi.stubGlobal("DataTransfer", FixtureDataTransfer);
    const source = document.querySelector('[aria-label="Source"]');
    const target = document.querySelector('[aria-label="Target"]');
    if (!(source instanceof HTMLElement) || !(target instanceof HTMLElement)) {
      throw new Error("drag fixtures are missing");
    }
    const html5Events: string[] = [];
    let sharedTransfer: unknown;
    for (const type of ["dragstart", "dragenter", "dragover", "drop", "dragend"]) {
      const element = type === "dragstart" || type === "dragend" ? source : target;
      element.addEventListener(type, (event) => {
        html5Events.push(type);
        const transfer = (event as DragEvent).dataTransfer;
        if (sharedTransfer === undefined) sharedTransfer = transfer;
        else expect(transfer).toBe(sharedTransfer);
        if (type === "dragover") event.preventDefault();
      });
    }
    const mouseEvents: string[] = [];
    for (const type of ["pointerdown", "mousedown"]) {
      source.addEventListener(type, () => mouseEvents.push(type));
    }
    for (const type of ["pointermove", "mousemove", "pointerup", "mouseup"]) {
      target.addEventListener(type, () => mouseEvents.push(type));
    }
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    await executor.execute({
      type: "drag",
      sourceIndex: 1,
      targetIndex: 2,
      revision: snapshot.revision,
      mode: "html5",
    });
    await executor.execute({
      type: "drag",
      sourceIndex: 1,
      targetIndex: 2,
      revision: snapshot.revision,
      mode: "mouse",
    });

    expect(html5Events).toEqual([
      "dragstart",
      "dragenter",
      "dragover",
      "dragover",
      "dragover",
      "drop",
      "dragend",
    ]);
    expect(sharedTransfer).toBeInstanceOf(FixtureDataTransfer);
    expect(mouseEvents.slice(0, 2)).toEqual(["pointerdown", "mousedown"]);
    expect(mouseEvents.filter((type) => type === "pointermove")).toHaveLength(8);
    expect(mouseEvents.filter((type) => type === "mousemove")).toHaveLength(8);
    expect(mouseEvents.slice(-2)).toEqual(["pointerup", "mouseup"]);
    vi.unstubAllGlobals();
  });

  it("refuses disabled, detached, and out-of-range indexed targets", async () => {
    document.body.innerHTML = '<button disabled>Disabled</button><button id="live">Live</button>';
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    await expect(
      executor.execute({ type: "click", index: 1, revision: snapshot.revision }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    document.querySelector("#live")?.remove();
    await expect(
      executor.execute({ type: "click", index: 2, revision: snapshot.revision }),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    await expect(
      executor.execute({ type: "click", index: 99, revision: snapshot.revision }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("applies structured page modifications and removes every run-owned change", async () => {
    document.body.innerHTML = '<main><button aria-label="Anchor">Anchor</button></main>';
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    const added = await executor.execute({
      type: "addElement",
      revision: snapshot.revision,
      parentIndex: 1,
      position: "after",
      element: { tag: "aside", text: "Agent note", attributes: { "data-kind": "note" } },
      ownerId: "run-1",
    });
    expect(added).toMatchObject({ modificationId: expect.any(String) });
    expect(document.querySelector('[data-kind="note"]')?.textContent).toBe("Agent note");

    await executor.execute({
      type: "injectCss",
      css: '[data-kind="note"] { color: rgb(1, 2, 3); }',
      ownerId: "run-1",
    });
    expect(document.querySelectorAll("style[data-duoflow-modification]")).toHaveLength(1);

    await executor.execute({ type: "cleanupModifications", ownerId: "run-1" });
    expect(document.querySelector('[data-kind="note"]')).toBeNull();
    expect(document.querySelector("style[data-duoflow-modification]")).toBeNull();
  });

  it("sanitizes upstream HTML insertion and rolls it back by owner", async () => {
    document.body.innerHTML = '<main><button aria-label="Anchor">Anchor</button></main>';
    const executor = new ContentPageExecutor(document, "document-1");
    executor.snapshot();

    await executor.execute({
      type: "addHtml",
      html: '<section data-kind="safe"><script>window.pwned=1</script><form><input value="private"><button>Submit</button><textarea>private</textarea><select><option>x</option></select></form><a href="javascript:alert(1)" onclick="alert(1)">Open</a></section>',
      anchorIndex: 1,
      position: "after",
      ownerId: "run-1",
    });

    const section = document.querySelector('[data-kind="safe"]');
    const link = section?.querySelector("a");
    expect(section).not.toBeNull();
    expect(section?.querySelector("script")).toBeNull();
    expect(section?.querySelector("form,input,button,textarea,select")).toBeNull();
    expect(link?.hasAttribute("onclick")).toBe(false);
    expect(link?.hasAttribute("href")).toBe(false);

    await executor.execute({ type: "cleanupModifications", ownerId: "run-1" });
    expect(document.querySelector('[data-kind="safe"]')).toBeNull();
  });

  it("allows raster data images but strips active SVG data URLs", async () => {
    const executor = new ContentPageExecutor(document, "document-1");
    await executor.execute({
      type: "addHtml",
      html: '<img id="raster" src="data:image/png;base64,iVBORw0KGgo="><img id="vector" src="data:image/svg+xml,%3Csvg%3E">',
      ownerId: "run-1",
    });

    expect(document.querySelector<HTMLImageElement>("#raster")?.getAttribute("src")).toBe(
      "data:image/png;base64,iVBORw0KGgo=",
    );
    expect(document.querySelector<HTMLImageElement>("#vector")?.hasAttribute("src")).toBe(false);
    await executor.execute({ type: "cleanupModifications", ownerId: "run-1" });
    expect(document.querySelector("#raster, #vector")).toBeNull();
  });

  it("rejects empty and oversized sanitized HTML before inserting partial content", async () => {
    const executor = new ContentPageExecutor(document, "document-1");
    const command = (html: string) => executor.execute({ type: "addHtml", html, ownerId: "run-1" });

    await expect(command("<script>fixture()</script>")).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    await expect(command("<p>item</p>".repeat(501))).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    const deepHtml = `${"<div>".repeat(22)}nested${"</div>".repeat(22)}`;
    await expect(command(deepHtml)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(document.querySelectorAll('[data-duoflow-modification="run-1"]')).toHaveLength(0);
  });

  it("supports bounded custom CSS properties and restores the prior style", async () => {
    document.body.innerHTML = '<button id="target">Target</button>';
    const executor = new ContentPageExecutor(document, "document-1");
    const snapshot = executor.snapshot();

    await executor.execute({
      type: "setStyle",
      index: 1,
      revision: snapshot.revision,
      styles: { "--wa-accent": "#123456" },
      ownerId: "run-1",
    });
    expect(document.querySelector("#target")?.getAttribute("style")).toBe("--wa-accent: #123456;");
    await executor.execute({ type: "cleanupModifications", ownerId: "run-1" });
    expect(document.querySelector("#target")?.getAttribute("style")).toBe("");

    await executor.execute({
      type: "setStyle",
      index: 1,
      revision: snapshot.revision,
      styles: { "background-color": "red" },
      ownerId: "run-3",
    });
    expect(
      document.querySelector<HTMLElement>("#target")?.style.getPropertyValue("background-color"),
    ).toBe("red");
    await expect(
      executor.execute({
        type: "setStyle",
        index: 1,
        revision: snapshot.revision,
        styles: { "background-image": "none" },
        ownerId: "run-4",
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(
      executor.execute({
        type: "setStyle",
        index: 1,
        revision: snapshot.revision,
        styles: { backgroundColor: "blue" },
        ownerId: "run-5",
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await executor.execute({ type: "cleanupModifications", ownerId: "run-3" });
    expect(document.querySelector("#target")?.getAttribute("style")).toBe("");

    await expect(
      executor.execute({
        type: "setStyle",
        index: 1,
        revision: snapshot.revision,
        styles: { "--wa-accent": "url(https://example.test/track)" },
        ownerId: "run-2",
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("blocks CSS imports and script URLs while keeping injected styles run-owned", async () => {
    const executor = new ContentPageExecutor(document, "document-1");

    await expect(
      executor.execute({
        type: "injectCss",
        css: '@import "https://example.test/a.css";',
        ownerId: "run-1",
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(
      executor.execute({
        type: "injectCss",
        css: "body { background: url(javascript:fixture()) }",
        ownerId: "run-1",
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await executor.execute({
      type: "injectCss",
      css: "body { background: url(https://example.test/image.png) }",
      ownerId: "run-1",
    });
    expect(document.querySelector("style[data-duoflow-modification]")?.textContent).toContain(
      "https://example.test/image.png",
    );
    await executor.execute({ type: "cleanupModifications", ownerId: "run-1" });
    expect(document.querySelector("style[data-duoflow-modification]")).toBeNull();
  });

  it("creates a structured UI tree with local and background-backed actions", async () => {
    document.body.innerHTML =
      '<input id="result" value="host-page"><main><button aria-label="Anchor">Anchor</button></main>';
    const runTool = vi.fn(async () => ({ observation: "tool complete" }));
    const executor = new ContentPageExecutor(document, "document-1", runTool);

    await executor.execute({
      type: "createUi",
      anchorSelector: '[aria-label="Anchor"]',
      position: "after",
      ownerId: "run-1",
      spec: {
        tag: "section",
        id: "research-form",
        attrs: { "aria-label": "Research form" },
        style: { display: "grid", gap: "8px" },
        children: [
          { tag: "input", id: "query", value: "browser agent", attrs: { type: "search" } },
          { tag: "input", id: "result", value: "" },
          { tag: "input", id: "selected", value: "choice", attrs: { type: "radio" } },
          { tag: "p", id: "label", text: "original label" },
          { tag: "br", id: "line-break" },
          {
            tag: "button",
            text: "Apply",
            on: {
              click: { type: "set_text", selector: "#result", value: { ref: "#query" } },
            },
          },
          {
            tag: "button",
            text: "Run",
            on: {
              click: {
                type: "run_tool",
                name: "web_search",
                definitionDigest: "0".repeat(64),
                args: { query: { ref: "#query" }, selected: { ref: "#selected" } },
              },
            },
          },
          {
            tag: "button",
            text: "Update label",
            on: {
              click: { type: "set_text", selector: "#label", value: "updated label" },
            },
          },
        ],
      },
    });

    const anchor = document.querySelector('[aria-label="Anchor"]');
    const region = document.querySelector('[aria-label="Research form"]');
    const buttons = region?.querySelectorAll("button");
    if (!anchor || !region || !buttons) throw new Error("structured UI was not created");
    const [applyButton, runButton, updateButton] = buttons;
    if (!applyButton || !runButton || !updateButton)
      throw new Error("structured UI actions were not created");
    expect(anchor.nextElementSibling).toBe(region);
    expect((region as HTMLElement).style.display).toBe("grid");
    expect(region.querySelector("#line-break")?.tagName).toBe("BR");
    dispatchTrustedClick(applyButton);
    expect((region.querySelector("#result") as HTMLInputElement).value).toBe("browser agent");
    expect((document.querySelector("#result") as HTMLInputElement).value).toBe("host-page");
    (region.querySelector("#selected") as HTMLInputElement).checked = true;
    dispatchTrustedClick(runButton);
    await vi.waitFor(() =>
      expect(runTool).toHaveBeenCalledWith("run-1", "web_search", "0".repeat(64), {
        query: "browser agent",
        selected: true,
      }),
    );
    dispatchTrustedClick(updateButton);
    expect(region.querySelector("#label")?.textContent).toBe("updated label");

    await executor.execute({ type: "cleanupModifications", ownerId: "run-1" });
    expect(document.querySelector("#research-form")).toBeNull();
  });

  it("ignores synthetic UI events and serializes each pending button action", async () => {
    const first = Promise.withResolvers<void>();
    const retry = Promise.withResolvers<void>();
    const runTool = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
    const executor = new ContentPageExecutor(document, "document-1", runTool);
    await executor.execute({
      type: "createUi",
      position: "append",
      ownerId: "run-1",
      spec: {
        tag: "button",
        id: "guarded-action",
        text: "Run",
        on: {
          click: {
            type: "run_tool",
            name: "wait",
            definitionDigest: "0".repeat(64),
            args: { ms: 100 },
          },
        },
      },
    });

    const button = document.querySelector<HTMLButtonElement>("#guarded-action");
    if (!button) throw new Error("structured UI button was not created");
    button.click();
    expect(runTool).not.toHaveBeenCalled();

    dispatchTrustedClick(button);
    dispatchTrustedClick(button);
    expect(runTool).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");

    first.reject(new Error("injected action failure"));
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(button.hasAttribute("aria-busy")).toBe(false);

    dispatchTrustedClick(button);
    expect(runTool).toHaveBeenCalledTimes(2);
    retry.resolve();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  });

  it("preserves native checkbox toggling when ignoring synthetic UI actions", async () => {
    const runTool = vi.fn(async () => ({ observation: "must not run" }));
    const executor = new ContentPageExecutor(document, "document-1", runTool);
    await executor.execute({
      type: "createUi",
      position: "append",
      ownerId: "run-1",
      spec: {
        tag: "input",
        id: "guarded-checkbox",
        attrs: { type: "checkbox" },
        on: {
          click: {
            type: "run_tool",
            name: "wait",
            definitionDigest: "0".repeat(64),
            args: { ms: 100 },
          },
        },
      },
    });

    const checkbox = document.querySelector<HTMLInputElement>("#guarded-checkbox");
    if (!checkbox) throw new Error("structured UI checkbox was not created");
    checkbox.click();

    expect(checkbox.checked).toBe(true);
    expect(runTool).not.toHaveBeenCalled();
  });

  it("copies structured UI text with the execCommand fallback", async () => {
    const previousClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const previousExecCommand = Object.getOwnPropertyDescriptor(document, "execCommand");
    const execCommand = vi.fn(() => true);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });

    try {
      const executor = new ContentPageExecutor(document, "document-1");
      await executor.execute({
        type: "createUi",
        position: "append",
        ownerId: "run-1",
        spec: {
          tag: "button",
          id: "copy-action",
          text: "Copy",
          on: { click: { type: "copy", text: "copied from structured UI" } },
        },
      });

      const button = document.querySelector<HTMLButtonElement>("#copy-action");
      if (!button) throw new Error("structured UI copy button was not created");
      dispatchTrustedClick(button);
      await vi.waitFor(() => expect(execCommand).toHaveBeenCalledWith("copy"));
      expect(document.querySelector("textarea")).toBeNull();
    } finally {
      if (previousClipboard === undefined) Reflect.deleteProperty(navigator, "clipboard");
      else Object.defineProperty(navigator, "clipboard", previousClipboard);
      if (previousExecCommand === undefined) Reflect.deleteProperty(document, "execCommand");
      else Object.defineProperty(document, "execCommand", previousExecCommand);
    }
  });

  it("keeps same-page UI navigation local and requires absolute HTTP(S) open_url links", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const executor = new ContentPageExecutor(document, "document-1");
    await executor.execute({
      type: "createUi",
      position: "append",
      ownerId: "run-1",
      spec: {
        tag: "section",
        children: [
          {
            tag: "button",
            id: "anchor-navigation",
            text: "Anchor",
            on: {
              click: {
                type: "navigate",
                url: "#section",
              },
            },
          },
          {
            tag: "button",
            id: "relative-open",
            text: "Relative",
            on: { click: { type: "open_url", url: "/relative" } },
          },
          {
            tag: "button",
            id: "absolute-open",
            text: "Absolute",
            on: { click: { type: "open_url", url: "https://example.test/absolute" } },
          },
        ],
      },
    });

    const anchorNavigation = document.querySelector<HTMLElement>("#anchor-navigation");
    const relativeOpen = document.querySelector<HTMLElement>("#relative-open");
    const absoluteOpen = document.querySelector<HTMLElement>("#absolute-open");
    if (!anchorNavigation || !relativeOpen || !absoluteOpen)
      throw new Error("structured navigation actions were not created");
    dispatchTrustedClick(anchorNavigation);
    expect(location.hash).toBe("#section");
    expect(open).not.toHaveBeenCalled();
    dispatchTrustedClick(relativeOpen);
    expect(open).not.toHaveBeenCalled();
    dispatchTrustedClick(absoluteOpen);
    expect(open).toHaveBeenCalledWith("https://example.test/absolute", "_blank", "noopener");
  });

  it("rejects unsafe structured UI attributes before insertion", async () => {
    const executor = new ContentPageExecutor(document, "document-1");

    await expect(
      executor.execute({
        type: "createUi",
        position: "append",
        ownerId: "run-1",
        spec: {
          tag: "a",
          text: "Unsafe",
          attrs: { href: "javascript:alert(1)" },
        },
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(document.body.textContent).not.toContain("Unsafe");
    await expect(
      executor.execute({
        type: "createUi",
        position: "append",
        ownerId: "run-1",
        spec: { tag: "input", attrs: { type: "checkbox", checked: "false" } },
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(document.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it("returns page text without extension UI or sensitive field values", async () => {
    document.body.innerHTML = `
      <article>Public article</article>
      <input type="password" value="hunter2">
      <div data-duoflow-root>Private extension UI</div>
    `;
    const executor = new ContentPageExecutor(document, "document-1");

    const result = await executor.execute({ type: "getPageText", maxChars: 10_000 });

    expect(result).toEqual({ text: expect.stringContaining("Public article"), truncated: false });
    expect(JSON.stringify(result)).not.toContain("hunter2");
    expect(JSON.stringify(result)).not.toContain("Private extension UI");
  });

  it("waits for a selector state and reports a bounded timeout without throwing", async () => {
    const executor = new ContentPageExecutor(document, "document-1");
    window.setTimeout(() => {
      const button = document.createElement("button");
      button.dataset.ready = "true";
      button.textContent = "Ready";
      document.body.append(button);
    }, 10);

    await expect(
      executor.execute({
        type: "waitFor",
        selector: "button[data-ready='true']",
        state: "present",
        timeout: 200,
        poll: 10,
      }),
    ).resolves.toMatchObject({ matched: true, state: "present" });
    await expect(
      executor.execute({
        type: "waitFor",
        selector: ".never-created",
        state: "visible",
        timeout: 0,
        poll: 10,
      }),
    ).resolves.toMatchObject({ matched: false, state: "visible", elapsed: 0 });
  });

  it("does not call a plain visible div clickable and cancels polling on disposal", async () => {
    document.body.innerHTML =
      '<div id="plain">文字</div><button id="disabled" aria-disabled="true">不可用</button><button id="active">可用</button>';
    const executor = new ContentPageExecutor(document, "wait-doc");
    for (const selector of ["#plain", "#disabled"])
      expect(
        await executor.execute({
          type: "waitFor",
          selector,
          state: "clickable",
          timeout: 0,
          poll: 10,
        }),
      ).toMatchObject({ matched: false });
    expect(
      await executor.execute({
        type: "waitFor",
        selector: "#active",
        state: "clickable",
        timeout: 0,
        poll: 10,
      }),
    ).toMatchObject({ matched: true });
    const result = executor.execute({
      type: "waitFor",
      selector: ".missing",
      state: "present",
      timeout: 60000,
      poll: 2000,
    });
    const assertion = expect(result).rejects.toMatchObject({ code: "STALE_TARGET" });
    executor.dispose();
    await assertion;
  });

  it("waits for clickable only after an occluding overlay is removed while preserving visible semantics", async () => {
    document.body.innerHTML =
      '<div id="overlay">遮罩层</div><button id="submit-btn">立即提交</button>';
    const overlay = document.getElementById("overlay") as HTMLDivElement;
    const button = document.getElementById("submit-btn") as HTMLButtonElement;
    vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 60, 120, 40));
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    let occluded = true;
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn((x: number, y: number) => {
        expect(x).toBe(100);
        expect(y).toBe(80);
        return occluded ? overlay : button;
      }),
    });

    const executor = new ContentPageExecutor(document, "wait-occlusion-doc");
    // Pure `visible` remains true even while covered by an overlay:
    await expect(
      executor.execute({
        type: "waitFor",
        selector: "#submit-btn",
        state: "visible",
        timeout: 0,
        poll: 10,
      }),
    ).resolves.toMatchObject({ matched: true, state: "visible" });

    // `clickable` fails while covered:
    await expect(
      executor.execute({
        type: "waitFor",
        selector: "#submit-btn",
        state: "clickable",
        timeout: 0,
        poll: 10,
      }),
    ).resolves.toMatchObject({ matched: false, state: "clickable" });

    // Once the overlay is removed in flight, `clickable` resolves:
    window.setTimeout(() => {
      occluded = false;
      overlay.remove();
    }, 25);
    await expect(
      executor.execute({
        type: "waitFor",
        selector: "#submit-btn",
        state: "clickable",
        timeout: 300,
        poll: 10,
      }),
    ).resolves.toMatchObject({ matched: true, state: "clickable" });
  });

  it("treats a pointer-events:auto button inside a pointer-events:none wrapper as clickable unless occluded", async () => {
    document.body.innerHTML =
      '<div id="wrapper" style="pointer-events: none"><button id="inner-btn" style="pointer-events: auto">确认</button></div><div id="blocker">遮罩</div>';
    const button = document.getElementById("inner-btn") as HTMLButtonElement;
    const blocker = document.getElementById("blocker") as HTMLDivElement;
    vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(50, 50, 100, 36));
    let covered = false;
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => (covered ? blocker : button)),
    });

    const executor = new ContentPageExecutor(document, "wait-pointer-events-doc");
    await expect(
      executor.execute({
        type: "waitFor",
        selector: "#inner-btn",
        state: "clickable",
        timeout: 0,
        poll: 10,
      }),
    ).resolves.toMatchObject({ matched: true, state: "clickable" });

    covered = true;
    await expect(
      executor.execute({
        type: "waitFor",
        selector: "#inner-btn",
        state: "clickable",
        timeout: 0,
        poll: 10,
      }),
    ).resolves.toMatchObject({ matched: false, state: "clickable" });
  });

  it("reads and writes page storage through structured commands", async () => {
    const executor = new ContentPageExecutor(document, "document-1");

    await executor.execute({
      type: "storage",
      area: "localStorage",
      action: "set",
      key: "theme",
      value: "dark",
    });
    await expect(
      executor.execute({
        type: "storage",
        area: "localStorage",
        action: "get",
        key: "theme",
      }),
    ).resolves.toEqual({ area: "localStorage", key: "theme", value: "dark" });
    await expect(
      executor.execute({ type: "storage", area: "localStorage", action: "list" }),
    ).resolves.toEqual({
      area: "localStorage",
      count: 1,
      entries: [{ key: "theme", value: "dark", truncated: false }],
    });
    await executor.execute({
      type: "storage",
      area: "localStorage",
      action: "remove",
      key: "theme",
    });
    expect(localStorage.getItem("theme")).toBeNull();
  });

  it("never exposes cookie values through list or get", async () => {
    const executor = new ContentPageExecutor(document, "document-1");
    await executor.execute({
      type: "storage",
      area: "cookie",
      action: "set",
      key: "session",
      value: "browser-cookie-secret",
    });

    const listed = await executor.execute({ type: "storage", area: "cookie", action: "list" });
    const loaded = await executor.execute({
      type: "storage",
      area: "cookie",
      action: "get",
      key: "session",
    });

    expect(listed).toEqual({ area: "cookie", count: 1, entries: [{ key: "session" }] });
    expect(loaded).toEqual({ area: "cookie", key: "session", exists: true });
    expect(JSON.stringify({ listed, loaded })).not.toContain("browser-cookie-secret");
  });

  it("redacts sensitive storage keys and credential-shaped values", async () => {
    const executor = new ContentPageExecutor(document, "document-1");
    localStorage.setItem("accessToken", "opaque-secret-value");
    localStorage.setItem("profile", '{"password":"hunter2"}');
    localStorage.setItem("authorization", "Bearer abc.def.ghi");
    localStorage.setItem("theme", "dark");
    sessionStorage.setItem("jwt", "eyJhbGciOiJIUzI1NiJ9.payload.signature");

    await expect(
      executor.execute({ type: "storage", area: "localStorage", action: "list" }),
    ).resolves.toEqual({
      area: "localStorage",
      count: 4,
      entries: [
        { key: "accessToken", value: "[redacted]", truncated: false, redacted: true },
        { key: "authorization", value: "[redacted]", truncated: false, redacted: true },
        { key: "profile", value: "[redacted]", truncated: false, redacted: true },
        { key: "theme", value: "dark", truncated: false },
      ],
    });
    await expect(
      executor.execute({
        type: "storage",
        area: "localStorage",
        action: "get",
        key: "accessToken",
      }),
    ).resolves.toEqual({
      area: "localStorage",
      key: "accessToken",
      value: "[redacted]",
      redacted: true,
    });
    await expect(
      executor.execute({
        type: "storage",
        area: "sessionStorage",
        action: "get",
        key: "jwt",
      }),
    ).resolves.toEqual({
      area: "sessionStorage",
      key: "jwt",
      value: "[redacted]",
      redacted: true,
    });
  });

  it("redacts credential-shaped network URL parameters", async () => {
    const entry = {
      name: "https://api.example.test/data?token=network-secret&query=public",
      entryType: "resource",
      startTime: 12,
      duration: 8,
      initiatorType: "fetch",
      transferSize: 120,
    } as PerformanceResourceTiming;
    const getEntries = vi.spyOn(performance, "getEntriesByType").mockReturnValue([entry]);
    vi.spyOn(window, "postMessage").mockImplementation((message) => {
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: message,
            origin: window.location.origin,
            source: window,
          }),
        );
      });
    });
    const hook = installPageNetworkObserver(window);
    const executor = new ContentPageExecutor(document, "document-1");

    const result = await executor.execute({ type: "networkLog", action: "snapshot" });

    expect(result).toEqual({
      entries: [
        expect.objectContaining({
          url: "https://api.example.test/data?token=%5Bredacted%5D&query=public",
          initiatorType: "fetch",
        }),
      ],
      total: 1,
      shown: 1,
    });
    expect(JSON.stringify(result)).not.toContain("network-secret");
    executor.dispose();
    hook.dispose();
    getEntries.mockRestore();
  });

  it("resolves visible page text into a persistent quote anchor", async () => {
    document.body.innerHTML = "<article>Before Example text after</article>";
    const executor = new ContentPageExecutor(document, "document-1");

    await expect(
      executor.execute({ type: "resolveTextQuote", text: "Example text" }),
    ).resolves.toMatchObject({
      exact: "Example text",
      prefix: "Before ",
      suffix: " after",
      start: 7,
      end: 19,
    });
  });

  it("does not resolve text from sensitive fields into a quote anchor", async () => {
    document.body.innerHTML = "<label>API key<textarea>private-value</textarea></label>";
    const executor = new ContentPageExecutor(document, "document-1");

    await expect(
      executor.execute({ type: "resolveTextQuote", text: "private-value" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("returns the current document mouse activity through the page command boundary", async () => {
    document.body.innerHTML = '<button aria-label="Tracked action"></button>';
    const button = document.querySelector("button");
    if (!button) throw new Error("mouse activity fixture is missing");
    const executor = new ContentPageExecutor(document, "document-1");
    button.dispatchEvent(
      new MouseEvent("mouseover", {
        bubbles: true,
        composed: true,
        clientX: 18,
        clientY: 24,
      }),
    );
    button.dispatchEvent(
      new MouseEvent("mousemove", {
        bubbles: true,
        composed: true,
        clientX: 18,
        clientY: 24,
      }),
    );

    await expect(executor.execute({ type: "getMouseActivity", limit: 10 })).resolves.toMatchObject({
      trail: { count: 1, segmentCount: 1 },
      hover: { x: 18, y: 24, element: 'button "Tracked action"' },
      segments: [{ element: 'button "Tracked action"' }],
    });
  });

  it("avoids rAF stalls on background tabs and reports backgroundTab on key/scroll actions", async () => {
    document.body.innerHTML = '<button id="bg-btn">Background Action</button>';
    const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    const executor = new ContentPageExecutor(document, "document-1");
    try {
      const snapshot = executor.snapshot();
      await executor.execute({
        type: "scroll",
        index: 1,
        revision: snapshot.revision,
      });
      expect(rafSpy).not.toHaveBeenCalled();

      await expect(
        executor.execute({ type: "pressKey", key: "j", modifiers: [], commitApproved: false }),
      ).resolves.toMatchObject({ pressed: "j", backgroundTab: true });

      await expect(executor.execute({ type: "scroll", direction: "down" })).resolves.toMatchObject({
        scrolled: true,
        backgroundTab: true,
      });
    } finally {
      rafSpy.mockRestore();
      if (originalVisibility) {
        Object.defineProperty(document, "visibilityState", originalVisibility);
      } else {
        Reflect.deleteProperty(document, "visibilityState");
      }
    }
  });

  it("moves, highlights, pulses, and dwells in demo pace when handling pointerCue commands", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<button id="cue-target" type="button">Create List</button>';
    const button = document.querySelector<HTMLButtonElement>("#cue-target");
    if (!button) throw new Error("missing button");
    const rect = new DOMRect(120, 180, 140, 40);
    vi.spyOn(button, "getBoundingClientRect").mockReturnValue(rect);
    vi.spyOn(button, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => [button],
    });
    const executor = new ContentPageExecutor(document, "pointer-cue-doc");
    try {
      executor.setOperationPointerEnabled(true);
      executor.setOperationPointerPace("demo");
      executor.operationPointerSource.update({ phase: "tool", active: true }, {});
      let resolved = false;
      const pending = executor
        .execute({
          type: "pointerCue",
          x: 190,
          y: 200,
          action: "点击",
          pulse: true,
          dwell: true,
        })
        .then((res) => {
          resolved = true;
          return res;
        });
      await Promise.resolve();
      const pointerRoot = document.querySelector<HTMLElement>("#webassist-agent-pointer");
      expect(pointerRoot?.dataset.mode).toBe("interactive");
      expect(pointerRoot?.classList.contains("is-clicking")).toBe(true);
      expect(
        pointerRoot?.shadowRoot?.querySelectorAll(".wa-agent-operation-pointer__highlight-rect"),
      ).toHaveLength(1);
      // Demo pace dwells ~260ms before completing so the user can observe the ripple.
      expect(resolved).toBe(false);
      await vi.advanceTimersByTimeAsync(260);
      await expect(pending).resolves.toEqual({ shown: true });
      expect(resolved).toBe(true);
    } finally {
      executor.dispose();
      vi.useRealTimers();
    }
  });

  it("tracks script-synthesized clicks during run_js observer window and triggers scan sweep on pure-read scripts", async () => {
    document.body.innerHTML = '<button id="js-btn" type="button">Run JS Target</button>';
    const button = document.querySelector<HTMLButtonElement>("#js-btn")!;
    const rect = new DOMRect(160, 220, 120, 36);
    vi.spyOn(button, "getBoundingClientRect").mockReturnValue(rect);
    vi.spyOn(button, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
    const executor = new ContentPageExecutor(document, "script-observer-doc");
    try {
      executor.setOperationPointerEnabled(true);
      executor.operationPointerSource.update({ phase: "tool", active: true }, {});
      // 1. Script that clicks an element: observer catches untrusted click & highlights target.
      await executor.execute({
        type: "pointerCue",
        action: "脚本操作页面元素",
        effect: "script",
        scriptPhase: "start",
      });
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const pointerRoot = document.querySelector<HTMLElement>("#webassist-agent-pointer");
      expect(pointerRoot?.dataset.effect).toBe("script");
      expect(
        pointerRoot?.shadowRoot?.querySelector(".wa-agent-operation-pointer__badge")?.textContent,
      ).toContain("JS");
      await executor.execute({
        type: "pointerCue",
        action: "脚本操作页面元素",
        effect: "script",
        scriptPhase: "end",
      });
      expect(pointerRoot?.classList.contains("is-scanning")).toBe(false);

      // 2. Pure-read script (no DOM interaction): finishing triggers a scan sweep.
      await executor.execute({
        type: "pointerCue",
        action: "扫描页面数据",
        effect: "script",
        scriptPhase: "start",
      });
      await executor.execute({
        type: "pointerCue",
        action: "扫描页面数据",
        effect: "script",
        scriptPhase: "end",
      });
      expect(pointerRoot?.classList.contains("is-scanning")).toBe(true);
    } finally {
      executor.dispose();
    }
  });

  it("keeps getPageText strictly read-only without scrolling containers or firing site scroll listeners", async () => {
    document.body.innerHTML =
      '<main><div id="feed" style="height:200px;overflow-y:auto"><p>Visible item</p></div></main>';
    const feed = document.querySelector<HTMLElement>("#feed")!;
    Object.defineProperty(feed, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(feed, "scrollHeight", { configurable: true, value: 1200 });
    feed.scrollTop = 42;
    const onScroll = vi.fn();
    feed.addEventListener("scroll", onScroll);
    const executor = new ContentPageExecutor(document, "readonly-get-page-text");
    try {
      const result = (await executor.execute({
        type: "getPageText",
        scope: "page",
      })) as { text?: string };
      expect(result.text).toContain("Visible item");
      expect(onScroll).not.toHaveBeenCalled();
      expect(feed.scrollTop).toBe(42);
      // Pure page text reading must never show the Agent cursor or ambient viewport glow.
      expect(document.querySelector("#webassist-agent-pointer")).toBeNull();
    } finally {
      executor.dispose();
    }
  });

  it("captures synchronous click DOM updates when observeClickDiff starts before click dispatch", async () => {
    document.body.innerHTML = '<div id="out"></div>';
    const out = document.querySelector<HTMLElement>("#out")!;
    const executor = new ContentPageExecutor(document, "sync-click-diff");
    try {
      await executor.execute({ type: "observeClickDiff", phase: "start" });
      // Simulate synchronous DOM update inside a click handler.
      const badge = document.createElement("span");
      badge.textContent = "Saved immediately";
      out.append(badge);
      const diff = (await executor.execute({
        type: "observeClickDiff",
        phase: "collect",
      })) as { added: string[] };
      expect(diff.added).toContain("Saved immediately");

      // No-op click diff resolves cleanly with empty added array.
      await executor.execute({ type: "observeClickDiff", phase: "start" });
      const empty = (await executor.execute({
        type: "observeClickDiff",
        phase: "collect",
        settleMs: 80,
      })) as { added: string[] };
      expect(empty.added).toEqual([]);
    } finally {
      executor.dispose();
    }
  });

  it("safely rebinds a uniquely matched button replaced in-place by an SPA re-render", async () => {
    document.body.innerHTML =
      '<div id="composer"><button type="button" data-testid="tweetButtonInline">回复</button></div>';
    const executor = new ContentPageExecutor(document, "rebind-unique-doc");
    try {
      const snap = executor.snapshot();
      const idx = snap.nodes.find((n) => n.name === "回复")?.index;
      expect(idx).toBe(1);

      // Simulate React unmounting and remounting an identical button in-place
      const composer = document.querySelector("#composer")!;
      composer.innerHTML = '<button type="button" data-testid="tweetButtonInline">回复</button>';

      const res = (await executor.execute({
        type: "getElementText",
        index: idx,
        revision: snap.revision,
      })) as { text: string };
      expect(res.text).toBe("回复");
    } finally {
      executor.dispose();
    }
  });

  it("refuses to rebind when multiple matching buttons exist (ambiguous)", async () => {
    document.body.innerHTML = '<div id="list"><button type="button">添加</button></div>';
    const executor = new ContentPageExecutor(document, "rebind-ambiguous-doc");
    try {
      const snap = executor.snapshot();
      const list = document.querySelector("#list")!;
      list.innerHTML = '<button type="button">添加</button><button type="button">添加</button>';

      await expect(
        executor.execute({ type: "getElementText", index: 1, revision: snap.revision }),
      ).rejects.toMatchObject({ code: "STALE_TARGET" });
    } finally {
      executor.dispose();
    }
  });

  it("scopes page_snapshot to a container when selector is provided", async () => {
    document.body.innerHTML =
      '<nav><button type="button">外层导航</button></nav><div role="dialog"><button type="button">弹窗确认</button></div>';
    const executor = new ContentPageExecutor(document, "snapshot-selector-doc");
    try {
      const scoped = (await executor.execute({
        type: "snapshot",
        selector: '[role="dialog"]',
      })) as { nodes: Array<{ name: string }> };
      expect(scoped.nodes.map((n) => n.name)).toEqual(["弹窗确认"]);
    } finally {
      executor.dispose();
    }
  });

  it("returns readback value and length on non-sensitive input and omits them on sensitive fields", async () => {
    document.body.innerHTML = `
      <div contenteditable="true" role="textbox" aria-label="帖子文本"></div>
      <input type="password" aria-label="Account Password" />
    `;
    const executor = new ContentPageExecutor(document, "input-readback-doc");
    try {
      const snap = executor.snapshot();
      const editorIdx = snap.nodes.find((n) => n.name === "帖子文本")?.index;
      const pwdIdx = snap.nodes.find((n) => n.name === "Account Password")?.index;
      expect(editorIdx).toBeDefined();
      expect(pwdIdx).toBeDefined();
      if (editorIdx === undefined || pwdIdx === undefined) return;

      const editorRes = (await executor.execute({
        type: "input",
        index: editorIdx,
        revision: snap.revision,
        value: "测试回读文本",
      })) as { input: boolean; value?: string; length?: number };
      expect(editorRes).toMatchObject({
        input: true,
        value: "测试回读文本",
        length: 6,
      });

      const pwdRes = (await executor.execute({
        type: "input",
        index: pwdIdx,
        revision: snap.revision,
        value: "super-secret",
        allowSensitive: true,
      })) as { input: boolean; value?: string; length?: number };
      expect(pwdRes.input).toBe(true);
      expect(pwdRes.value).toBeUndefined();
      expect(pwdRes.length).toBeUndefined();
    } finally {
      executor.dispose();
    }
  });

  it("reports clicked target attribute changes and removal in observeClickDiff", async () => {
    document.body.innerHTML = `
      <button id="like-btn" type="button" data-testid="like" aria-label="5 喜欢次数。喜欢">5</button>
      <button id="dismiss-btn" type="button">关闭弹窗</button>
    `;
    const executor = new ContentPageExecutor(document, "click-diff-target-state-doc");
    try {
      const snap = executor.snapshot();
      const likeIdx = snap.nodes.find((n) => n.name === "5 喜欢次数。喜欢")?.index;
      const dismissIdx = snap.nodes.find((n) => n.name === "关闭弹窗")?.index;
      expect(likeIdx).toBeDefined();
      expect(dismissIdx).toBeDefined();
      if (likeIdx === undefined || dismissIdx === undefined) return;

      // 1. Attribute toggle on like button
      await executor.execute({
        type: "observeClickDiff",
        phase: "start",
        index: likeIdx,
        revision: snap.revision,
      });
      const likeBtn = document.getElementById("like-btn");
      expect(likeBtn).not.toBeNull();
      if (!likeBtn) return;
      likeBtn.setAttribute("data-testid", "unlike");
      likeBtn.setAttribute("aria-label", "6 喜欢次数。喜欢了");
      likeBtn.textContent = "6";
      const likeDiff = (await executor.execute({
        type: "observeClickDiff",
        phase: "collect",
        settleMs: 120,
      })) as { added: string[]; targetState?: Record<string, string | boolean> };
      expect(likeDiff.targetState).toMatchObject({
        testId: "unlike",
        ariaLabel: "6 喜欢次数。喜欢了",
        text: "6",
      });

      // 2. Target removed from DOM
      await executor.execute({
        type: "observeClickDiff",
        phase: "start",
        index: dismissIdx,
        revision: snap.revision,
      });
      document.getElementById("dismiss-btn")?.remove();
      const dismissDiff = (await executor.execute({
        type: "observeClickDiff",
        phase: "collect",
        settleMs: 120,
      })) as { added: string[]; targetState?: Record<string, string | boolean> };
      expect(dismissDiff.targetState).toEqual({ removed: true });
    } finally {
      executor.dispose();
    }
  });

  it("accepts floating/associated <label> hits in verifyElementHit while still rejecting unrelated overlays", async () => {
    document.body.innerHTML = `
      <div class="field">
        <label for="newsletter-email"><span><font id="floating-label-text">Enter email</font></span></label>
        <input id="newsletter-email" type="email" />
      </div>
      <div id="modal-backdrop">Cookie Overlay</div>
    `;
    const executor = new ContentPageExecutor(document, "document-1");
    const originalElementFromPoint = document.elementFromPoint;
    try {
      const snap = (await executor.execute({ type: "snapshot" })) as {
        revision: number;
        nodes: Array<{ index: number; tag: string; name: string }>;
      };
      const inputIdx = snap.nodes.find((n) => n.tag === "input")?.index;
      expect(inputIdx).toBeDefined();
      if (!inputIdx) return;

      const labelFont = document.getElementById("floating-label-text");
      const backdrop = document.getElementById("modal-backdrop");
      const input = document.getElementById("newsletter-email");
      expect(labelFont && backdrop && input).toBeTruthy();

      // Floating <label for="newsletter-email"> descendant covering the input is semantically valid
      document.elementFromPoint = () => labelFont;
      await expect(
        executor.execute({
          type: "verifyElementHit",
          index: inputIdx,
          revision: snap.revision,
          x: 100,
          y: 40,
        }),
      ).resolves.toEqual({ verified: true });

      // Unrelated modal backdrop covering the input must still be rejected
      document.elementFromPoint = () => backdrop;
      await expect(
        executor.execute({
          type: "verifyElementHit",
          index: inputIdx,
          revision: snap.revision,
          x: 100,
          y: 40,
        }),
      ).rejects.toThrow(/covered by div#modal-backdrop/);

      // Multi-point probing in getElementRect finds an unobstructed interior point when center is covered
      if (input) {
        input.getBoundingClientRect = () =>
          ({
            left: 100,
            top: 20,
            right: 300,
            bottom: 60,
            width: 200,
            height: 40,
            x: 100,
            y: 20,
            toJSON: () => ({}),
          }) as DOMRect;
      }
      document.elementFromPoint = (x: number) => (Math.abs(x - 200) < 10 ? backdrop : input);
      const rectResult = (await executor.execute({
        type: "getElementRect",
        index: inputIdx,
        revision: snap.revision,
      })) as { hitX?: number; hitY?: number };
      expect(rectResult.hitX).toBeDefined();
      expect(rectResult.hitX).not.toBe(200);
      expect(rectResult.hitY).toBe(40);
    } finally {
      document.elementFromPoint = originalElementFromPoint;
      executor.dispose();
    }
  });

  it("supports typing into same-origin editable rich-text iframes (e.g. TinyMCE) and into the currently focused element when index is omitted", async () => {
    document.body.innerHTML = `
      <iframe id="editor-ifr" title="Rich Text Area"></iframe>
      <input id="plain-input" type="text" />
    `;
    const iframe = document.getElementById("editor-ifr") as HTMLIFrameElement | null;
    const plainInput = document.getElementById("plain-input") as HTMLInputElement | null;
    if (!iframe || !plainInput) throw new Error("fixtures missing");
    const frameDoc = iframe.contentDocument;
    if (!frameDoc) throw new Error("iframe contentDocument unavailable");
    frameDoc.open();
    frameDoc.write('<!doctype html><html><body contenteditable="true"></body></html>');
    frameDoc.close();
    const executor = new ContentPageExecutor(document, "iframe-editor-test");
    try {
      const snap = executor.snapshot();
      const iframeNode = snap.nodes.find((n) => n.tag === "iframe");
      if (!iframeNode) throw new Error("iframe node missing");

      const rect = (await executor.execute({
        type: "getElementRect",
        index: iframeNode.index,
        revision: snap.revision,
      })) as { editable: boolean };
      expect(rect.editable).toBe(true);

      const inputRes = (await executor.execute({
        type: "input",
        index: iframeNode.index,
        revision: snap.revision,
        value: "Hello from TinyMCE",
      })) as { input: boolean; value?: string };
      expect(inputRes).toMatchObject({ input: true, value: "Hello from TinyMCE" });
      expect(frameDoc.body.textContent).toBe("Hello from TinyMCE");

      const textRes = (await executor.execute({
        type: "getElementText",
        index: iframeNode.index,
        revision: snap.revision,
      })) as { text: string };
      expect(textRes.text).toBe("Hello from TinyMCE");

      // verifyElementFocus works for editable iframe when iframe is activeElement
      Object.defineProperty(document, "activeElement", {
        configurable: true,
        get: () => iframe,
      });
      await expect(
        executor.execute({
          type: "verifyElementFocus",
          index: iframeNode.index,
          revision: snap.revision,
        }),
      ).resolves.toMatchObject({ verified: true });

      // Omitting index verifies and writes into the currently focused editable element
      Object.defineProperty(document, "activeElement", {
        configurable: true,
        get: () => plainInput,
      });
      await expect(executor.execute({ type: "verifyElementFocus" })).resolves.toMatchObject({
        verified: true,
      });
      await expect(
        executor.execute({ type: "input", value: "Focused text" }),
      ).resolves.toMatchObject({ input: true, value: "Focused text" });
      expect(plainInput.value).toBe("Focused text");

      // Omitting index rejects when no editable element is focused
      Object.defineProperty(document, "activeElement", {
        configurable: true,
        get: () => document.body,
      });
      await expect(executor.execute({ type: "verifyElementFocus" })).rejects.toMatchObject({
        code: "STALE_TARGET",
      });
    } finally {
      Object.defineProperty(document, "activeElement", {
        configurable: true,
        value: document.body,
      });
      executor.dispose();
    }
  });

  it("scrolls nested scrollable dropdowns and listboxes by idx+direction and point+(x,y) with displacement telemetry", async () => {
    document.body.innerHTML = `
      <div id="activity-type-dd" tabindex="0">
        <div class="selection">Run</div>
        <ul id="sport-menu" class="options open-menu" style="overflow-y:auto; height:100px">
          <li data-value="Run"><a>Run</a></li>
          <li data-value="Yoga"><a>Yoga</a></li>
        </ul>
      </div>
      <div id="country-list" role="listbox" style="overflow-y:auto; height:100px">
        <div role="option">Germany</div>
      </div>
    `;
    const menu = document.getElementById("sport-menu") as HTMLElement;
    const list = document.getElementById("country-list") as HTMLElement;
    for (const el of [menu, list]) {
      Object.defineProperty(el, "scrollHeight", { configurable: true, value: 500 });
      Object.defineProperty(el, "clientHeight", { configurable: true, value: 100 });
      el.scrollTop = 0;
      el.getBoundingClientRect = () =>
        ({ left: 10, top: 10, right: 210, bottom: 110, width: 200, height: 100 }) as DOMRect;
    }
    // Simulate a taller document so docScrollable is true
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 3000,
    });

    const executor = new ContentPageExecutor(document, "doc-nested-scroll");
    const snap = executor.snapshot();
    const ddNode = snap.nodes.find((n) => n.tag === "div" && n.name.includes("Run"));
    const optionNode = snap.nodes.find((n) => n.name === "Germany");
    expect(ddNode).toBeDefined();
    expect(optionNode).toBeDefined();

    // 1. idx on wrapper + direction="down" scrolls child scrollable ul#sport-menu
    const res1 = (await executor.execute({
      type: "scroll",
      index: ddNode!.index,
      revision: snap.revision,
      direction: "down",
      x: 0,
      y: 0,
    })) as Record<string, unknown>;
    expect(res1).toMatchObject({
      scrolled: true,
      moved: true,
      scrollTop: 80,
      maxScrollTop: 400,
      atTop: false,
      atBottom: false,
    });
    expect(menu.scrollTop).toBe(80);

    // 2. idx on item inside scrollable ancestor + direction="bottom" scrolls ancestor div#country-list
    const res2 = (await executor.execute({
      type: "scroll",
      index: optionNode!.index,
      revision: snap.revision,
      direction: "bottom",
      x: 0,
      y: 0,
    })) as Record<string, unknown>;
    expect(res2).toMatchObject({
      scrolled: true,
      moved: true,
      scrollTop: 400,
      maxScrollTop: 400,
      atBottom: true,
    });
    expect(list.scrollTop).toBe(400);

    // 3. direction + viewport point (x, y) scrolls scrollable container at that point even when page is scrollable
    const origEfp = document.elementFromPoint;
    document.elementFromPoint = () => menu;
    try {
      const res3 = (await executor.execute({
        type: "scroll",
        direction: "down",
        x: 100,
        y: 60,
      })) as Record<string, unknown>;
      expect(res3).toMatchObject({ scrolled: true, moved: true, scrollTop: 160 });
      expect(menu.scrollTop).toBe(160);
    } finally {
      document.elementFromPoint = origEfp;
      executor.dispose();
    }
  });

  it("rejects normalized 0..1 coordinates when clickAt uses space=viewport and guides non-select selectOption", async () => {
    document.body.innerHTML = `<div role="combobox" tabindex="0">Country</div>`;
    const executor = new ContentPageExecutor(document, "doc-coord-guard");
    const snap = executor.snapshot();

    await expect(
      executor.execute({
        type: "clickAt",
        x: 0.654,
        y: 0.578,
        space: "viewport",
        button: "left",
        clickCount: 1,
        modifiers: [],
      }),
    ).rejects.toThrow(/space="normalized"/);

    await expect(
      executor.execute({
        type: "selectOption",
        index: snap.nodes[0]!.index,
        revision: snap.revision,
        values: ["Canada"],
      }),
    ).rejects.toThrow(/click_element/);
    executor.dispose();
  });

  it("blurs previously focused input on verifyElementHit retry to clear non-modal autocomplete popups without bypassing modals", async () => {
    document.body.innerHTML = `
      <input id="first" type="text" />
      <input id="second" type="text" />
      <div id="autocomplete-chip">suggestion</div>
      <div role="dialog" aria-modal="true"><div id="modal-blocker">Cookie</div></div>
    `;
    const first = document.getElementById("first") as HTMLInputElement;
    const second = document.getElementById("second") as HTMLInputElement;
    const chip = document.getElementById("autocomplete-chip") as HTMLDivElement;
    const modalBlocker = document.getElementById("modal-blocker") as HTMLDivElement;

    const executor = new ContentPageExecutor(document, "doc-dismiss-autocomplete");
    const snap = executor.snapshot();
    const secondNode = snap.nodes.find((n) => n.tag === "input" && n.index === 2);
    expect(secondNode).toBeDefined();

    let blurred = false;
    first.blur = () => {
      blurred = true;
    };
    const origEfp = document.elementFromPoint;
    Object.defineProperty(document, "activeElement", {
      configurable: true,
      get: () => (blurred ? document.body : first),
    });
    document.elementFromPoint = () => (blurred ? second : chip);
    try {
      await expect(
        executor.execute({
          type: "verifyElementHit",
          index: secondNode!.index,
          revision: snap.revision,
          x: 50,
          y: 50,
          dismissActiveInput: true,
        }),
      ).resolves.toMatchObject({ verified: true });
      expect(blurred).toBe(true);

      // Modal blockers must NOT be dismissed
      blurred = false;
      document.elementFromPoint = () => modalBlocker;
      await expect(
        executor.execute({
          type: "verifyElementHit",
          index: secondNode!.index,
          revision: snap.revision,
          x: 50,
          y: 50,
          dismissActiveInput: true,
        }),
      ).rejects.toThrow(/covered by/);
      expect(blurred).toBe(false);
    } finally {
      document.elementFromPoint = origEfp;
      Object.defineProperty(document, "activeElement", {
        configurable: true,
        value: document.body,
      });
      executor.dispose();
    }
  });

  it("executes page_batch_actions micro-transaction with form fill, click, waitFor, and causalDelta", async () => {
    document.body.innerHTML = `
      <form id="search-form">
        <input id="q" aria-label="Keyword" type="text" />
        <select id="cat" aria-label="Category">
          <option value="all">All</option>
          <option value="books">Books</option>
        </select>
        <input id="in-stock" aria-label="In Stock" type="checkbox" />
        <button id="apply-btn" type="button">Apply Filter</button>
      </form>
      <div id="results"></div>
    `;
    const applyBtn = document.getElementById("apply-btn") as HTMLButtonElement;
    applyBtn.addEventListener("click", () => {
      const toast = document.createElement("div");
      toast.setAttribute("role", "status");
      toast.textContent = "Showing 3 books in stock";
      document.getElementById("results")!.appendChild(toast);
      const item = document.createElement("div");
      item.className = "result-ready";
      item.textContent = "Book A";
      document.getElementById("results")!.appendChild(item);
    });

    const executor = new ContentPageExecutor(document, "batch-doc-1");
    try {
      const snap = executor.snapshot();
      const inputIdx = snap.nodes.find((n) => n.name === "Keyword")!.index;
      const selectIdx = snap.nodes.find((n) => n.name === "Category")!.index;
      const checkIdx = snap.nodes.find((n) => n.name === "In Stock")!.index;
      const btnIdx = snap.nodes.find((n) => n.name === "Apply Filter")!.index;

      const result = (await executor.execute({
        type: "batchActions",
        revision: snap.revision,
        settleMs: 80,
        steps: [
          { action: "input", idx: inputIdx, text: "Rust", expectValue: "Rust" },
          { action: "select", idx: selectIdx, values: ["books"] },
          { action: "check", idx: checkIdx, checked: true },
          { action: "click", idx: btnIdx },
          { action: "waitFor", selector: ".result-ready", state: "present", timeoutMs: 500 },
        ],
      })) as {
        ok: boolean;
        completedCount: number;
        totalSteps: number;
        steps: Array<{ action: string; ok: boolean }>;
        causalDelta: { added: string[]; toasts?: string[] };
      };

      expect(result.ok).toBe(true);
      expect(result.completedCount).toBe(5);
      expect(result.totalSteps).toBe(5);
      expect((document.getElementById("q") as HTMLInputElement).value).toBe("Rust");
      expect((document.getElementById("cat") as HTMLSelectElement).value).toBe("books");
      expect((document.getElementById("in-stock") as HTMLInputElement).checked).toBe(true);
      expect(result.causalDelta.toasts).toContain("Showing 3 books in stock");
      expect(result.causalDelta.added).toContain("Book A");
    } finally {
      executor.dispose();
    }
  });

  it("fails closed when batchActions contains an unapproved page-commit click or submit key", async () => {
    document.body.innerHTML = `
      <form action="/pay" method="post">
        <input id="note" aria-label="Note" type="text" />
        <button id="pay-btn" type="submit">确认支付</button>
      </form>
    `;
    const executor = new ContentPageExecutor(document, "batch-commit-doc");
    try {
      const snap = executor.snapshot();
      const noteIdx = snap.nodes.find((n) => n.name === "Note")!.index;
      const payIdx = snap.nodes.find((n) => n.name === "确认支付")!.index;

      await expect(
        executor.execute({
          type: "batchActions",
          revision: snap.revision,
          steps: [
            { action: "input", idx: noteIdx, text: "order-1" },
            { action: "click", idx: payIdx },
          ],
        }),
      ).rejects.toThrow(/需要用户批准/);

      // With commitApproved: true, it proceeds
      const approved = (await executor.execute({
        type: "batchActions",
        revision: snap.revision,
        commitApproved: true,
        settleMs: 50,
        steps: [
          { action: "input", idx: noteIdx, text: "order-2" },
          { action: "click", idx: payIdx },
        ],
      })) as { ok: boolean; completedCount: number };
      expect(approved.ok).toBe(true);
      expect(approved.completedCount).toBe(2);
    } finally {
      executor.dispose();
    }
  });

  it("aborts batchActions on step error under onError='abort' and skips under onError='skip'", async () => {
    document.body.innerHTML = `
      <input id="first" aria-label="First" type="text" />
      <input id="second" aria-label="Second" type="text" />
    `;
    const executor = new ContentPageExecutor(document, "batch-err-doc");
    try {
      const snap = executor.snapshot();
      const firstIdx = snap.nodes.find((n) => n.name === "First")!.index;
      const secondIdx = snap.nodes.find((n) => n.name === "Second")!.index;

      const aborted = (await executor.execute({
        type: "batchActions",
        revision: snap.revision,
        onError: "abort",
        settleMs: 20,
        steps: [
          { action: "input", idx: firstIdx, text: "A" },
          { action: "input", idx: 9999, text: "Missing" },
          { action: "input", idx: secondIdx, text: "B" },
        ],
      })) as { ok: boolean; completedCount: number; failedStepIndex?: number };

      expect(aborted.ok).toBe(false);
      expect(aborted.completedCount).toBe(1);
      expect(aborted.failedStepIndex).toBe(1);
      expect((document.getElementById("second") as HTMLInputElement).value).toBe("");

      const skipped = (await executor.execute({
        type: "batchActions",
        revision: snap.revision,
        onError: "skip",
        settleMs: 20,
        steps: [
          { action: "input", idx: 9999, text: "Missing" },
          { action: "input", idx: secondIdx, text: "B" },
        ],
      })) as { ok: boolean; completedCount: number; steps: Array<{ ok: boolean }> };

      expect(skipped.ok).toBe(true);
      expect(skipped.completedCount).toBe(1);
      expect(skipped.steps[0]?.ok).toBe(false);
      expect(skipped.steps[1]?.ok).toBe(true);
      expect((document.getElementById("second") as HTMLInputElement).value).toBe("B");
    } finally {
      executor.dispose();
    }
  });

  it("preserves existing content in input and batchActions when mode='append' is set", async () => {
    document.body.innerHTML = `
      <textarea id="readme" aria-label="README">Hello world</textarea>
      <div id="rich" role="textbox" aria-label="Rich editor" contenteditable="true">Original line</div>
    `;
    const executor = new ContentPageExecutor(document, "append-doc");
    try {
      const snap = executor.snapshot();
      const readmeIdx = snap.nodes.find((n) => n.name === "README")!.index;
      const richIdx = snap.nodes.find((n) => n.name === "Rich editor")!.index;

      await executor.execute({
        type: "batchActions",
        revision: snap.revision,
        settleMs: 10,
        steps: [
          { action: "input", idx: readmeIdx, text: "\n## Thanks", mode: "append" },
          { action: "input", idx: richIdx, text: " + appended", mode: "append" },
        ],
      });

      expect((document.getElementById("readme") as HTMLTextAreaElement).value).toBe(
        "Hello world\n## Thanks",
      );
      expect(document.getElementById("rich")?.textContent).toBe("Original line + appended");

      // Default replace mode still overwrites existing text
      await executor.execute({
        type: "input",
        index: readmeIdx,
        revision: snap.revision,
        value: "Replaced",
      });
      expect((document.getElementById("readme") as HTMLTextAreaElement).value).toBe("Replaced");
    } finally {
      executor.dispose();
    }
  });

  it("returns displacement receipt (moved/scrollTop/maxScrollTop/atBottom) for scrollable main-document scroll", async () => {
    const executor = new ContentPageExecutor(document, "document-main-scroll");
    const origScrollHeight = Object.getOwnPropertyDescriptor(
      document.documentElement,
      "scrollHeight",
    );
    const origInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
    const origScrollY = Object.getOwnPropertyDescriptor(window, "scrollY");
    let currentY = 0;
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      get: () => 2400,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      get: () => 800,
    });
    Object.defineProperty(window, "scrollY", {
      configurable: true,
      get: () => currentY,
    });
    const scrollBySpy = vi.spyOn(window, "scrollBy").mockImplementation((arg: unknown) => {
      const top =
        typeof arg === "object" && arg !== null && "top" in arg
          ? Number((arg as { top?: number }).top ?? 0)
          : 0;
      currentY = Math.max(0, Math.min(1600, currentY + top));
    });
    try {
      const receipt = await executor.execute({ type: "scroll", direction: "down", y: 600 });
      expect(receipt).toMatchObject({
        scrolled: true,
        target: "window",
        moved: true,
        scrollTop: 600,
        maxScrollTop: 1600,
        atTop: false,
        atBottom: false,
      });
    } finally {
      scrollBySpy.mockRestore();
      if (origScrollHeight) {
        Object.defineProperty(document.documentElement, "scrollHeight", origScrollHeight);
      } else {
        Reflect.deleteProperty(document.documentElement, "scrollHeight");
      }
      if (origInnerHeight) {
        Object.defineProperty(window, "innerHeight", origInnerHeight);
      }
      if (origScrollY) {
        Object.defineProperty(window, "scrollY", origScrollY);
      }
      executor.dispose();
    }
  });

  it("prefers unoccluded foreground modal scrollable containers over larger occluded background feeds and flags occluded index scrolls", async () => {
    document.body.innerHTML = `
      <div id="bg-feed" style="overflow-y:auto;height:700px;width:1200px">
        <div id="bg-item" style="height:3000px">Background Feed</div>
      </div>
      <div id="video-modal" role="dialog" aria-modal="true" style="position:fixed;inset:0;width:1200px;height:700px">
        <div id="comment-list" style="overflow-y:auto;height:600px;width:360px">
          <div style="height:2400px">Comment items</div>
        </div>
      </div>
    `;
    const bgFeed = document.getElementById("bg-feed") as HTMLElement;
    const modal = document.getElementById("video-modal") as HTMLElement;
    const commentList = document.getElementById("comment-list") as HTMLElement;
    const defineBox = (
      el: HTMLElement,
      box: { left: number; top: number; width: number; height: number; scrollHeight: number },
    ) => {
      Object.defineProperty(el, "clientHeight", { configurable: true, get: () => box.height });
      Object.defineProperty(el, "scrollHeight", {
        configurable: true,
        get: () => box.scrollHeight,
      });
      el.getBoundingClientRect = () =>
        ({
          left: box.left,
          top: box.top,
          right: box.left + box.width,
          bottom: box.top + box.height,
          width: box.width,
          height: box.height,
          x: box.left,
          y: box.top,
          toJSON: () => ({}),
        }) as DOMRect;
    };
    defineBox(bgFeed, { left: 0, top: 0, width: 1200, height: 700, scrollHeight: 3000 });
    defineBox(modal, { left: 0, top: 0, width: 1200, height: 700, scrollHeight: 700 });
    defineBox(commentList, { left: 840, top: 50, width: 360, height: 600, scrollHeight: 2400 });

    const origInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const origInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
    const origElementFromPoint = document.elementFromPoint;
    Object.defineProperty(window, "innerWidth", { configurable: true, get: () => 1200 });
    Object.defineProperty(window, "innerHeight", { configurable: true, get: () => 700 });
    // Video modal covers the entire viewport; right side (x >= 840) hits commentList, left hits modal.
    document.elementFromPoint = (x: number) => (x >= 840 ? commentList : modal);

    const executor = new ContentPageExecutor(document, "document-modal-scroll");
    try {
      // Unindexed scroll must scroll foreground commentList, NOT the larger occluded bgFeed!
      const receipt = await executor.execute({ type: "scroll", direction: "down" });
      expect(receipt).toMatchObject({
        scrolled: true,
        target: "div#comment-list",
        moved: true,
      });
      expect(commentList.scrollTop).toBeGreaterThan(0);
      expect(bgFeed.scrollTop).toBe(0);

      // Normalized (x, y) point scroll targeting the right comment drawer (0.85, 0.5) also scrolls commentList.
      const beforeTop = commentList.scrollTop;
      const pointReceipt = await executor.execute({
        type: "scroll",
        direction: "down",
        x: 0.85,
        y: 0.5,
      });
      expect(pointReceipt).toMatchObject({
        scrolled: true,
        target: "div#comment-list",
        moved: true,
      });
      expect(commentList.scrollTop).toBeGreaterThan(beforeTop);
    } finally {
      document.elementFromPoint = origElementFromPoint;
      if (origInnerWidth) Object.defineProperty(window, "innerWidth", origInnerWidth);
      if (origInnerHeight) Object.defineProperty(window, "innerHeight", origInnerHeight);
      executor.dispose();
    }
  });

  it("uses instant auto scroll behavior on hidden background tabs instead of throttled smooth scrolling", async () => {
    const origVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    const scrollBySpy = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    const executor = new ContentPageExecutor(document, "document-hidden-scroll");
    try {
      await executor.execute({ type: "scroll", direction: "down" });
      expect(scrollBySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          behavior: "auto",
        }),
      );
    } finally {
      scrollBySpy.mockRestore();
      if (origVisibility) {
        Object.defineProperty(document, "visibilityState", origVisibility);
      } else {
        Reflect.deleteProperty(document, "visibilityState");
      }
      executor.dispose();
    }
  });

  it("indexes unsemantic pointer SVG icons, isolates foreground modal visual marks, and returns click_at nearest-target radar hints", async () => {
    document.body.innerHTML = `
      <div id="toolbar">
        <div id="bookmark-icon" data-id="bookmark" style="cursor: pointer; width: 28px; height: 28px;">
          <svg width="16" height="16" viewBox="0 0 24 24"><path d="M19 21l-7-5-7 5V5z"/></svg>
        </div>
      </div>
      <canvas id="board" width="600" height="400"></canvas>
      <div id="modal-backdrop" style="position: fixed; inset: 0;">
        <div id="modal-card">
          <div id="close-x" class="modal-close-x" style="cursor: pointer; width: 26px; height: 26px;">
            <svg width="16" height="16" viewBox="0 0 24 24">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </div>
        </div>
      </div>
    `;
    const bookmark = document.getElementById("bookmark-icon")!;
    const board = document.getElementById("board")!;
    const backdrop = document.getElementById("modal-backdrop")!;
    const closeX = document.getElementById("close-x")!;
    const setRect = (el: Element, l: number, t: number, w: number, h: number) => {
      const r = new DOMRect(l, t, w, h);
      el.getBoundingClientRect = () => r;
      el.getClientRects = () => [r] as unknown as DOMRectList;
    };
    setRect(bookmark, 1100, 14, 28, 28);
    setRect(board, 300, 120, 600, 400);
    setRect(backdrop, 0, 0, 1280, 840);
    setRect(closeX, 830, 330, 26, 26);

    const origInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const origInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
    const origElementFromPoint = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    const origElementsFromPoint = Object.getOwnPropertyDescriptor(document, "elementsFromPoint");
    Object.defineProperty(window, "innerWidth", { configurable: true, get: () => 1280 });
    Object.defineProperty(window, "innerHeight", { configurable: true, get: () => 840 });
    const hitAt = (x: number, y: number) => {
      if (x >= 830 && x <= 856 && y >= 330 && y <= 356) return closeX;
      return backdrop;
    };
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: hitAt });
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: (x: number, y: number) => [hitAt(x, y)],
    });

    const executor = new ContentPageExecutor(document, "document-visual-marks");
    try {
      const snap = executor.snapshot({ viewportOnly: true });
      const labels = snap.nodes.map((n) => n.name);
      expect(labels).toContain("关闭图标 (close)");
      expect(labels).toContain("图标按钮 (bookmark)");

      // Foreground modal active -> getVisualMarks isolates only modal's close icon (red category)
      const visualMarks = (await executor.execute({
        type: "getVisualMarks",
        maxMarks: 32,
        refresh: "auto",
      })) as {
        hasForegroundModal: boolean;
        marks: Array<{ idx: number; category: string; label?: string }>;
      };
      expect(visualMarks.hasForegroundModal).toBe(true);
      expect(visualMarks.marks).toHaveLength(1);
      expect(visualMarks.marks[0]?.category).toBe("close");

      // Off-target click_at 20px left of closeX -> returns nearbyInteractive radar pointing to closeX!
      const missOutcome = (await executor.execute({
        type: "clickAt",
        x: 810,
        y: 343,
        space: "viewport",
        button: "left",
        clickCount: 1,
      })) as {
        verified: boolean;
        nearbyInteractive?: Array<{ idx?: number; label: string; distPx: number }>;
        hint?: string;
      };
      expect(missOutcome.verified).toBe(false);
      expect(missOutcome.nearbyInteractive?.[0]?.idx).toBe(visualMarks.marks[0]?.idx);
      expect(missOutcome.nearbyInteractive?.[0]?.distPx).toBeLessThanOrEqual(25);
      expect(missOutcome.hint).toContain("click_element");
    } finally {
      if (origElementFromPoint) {
        Object.defineProperty(document, "elementFromPoint", origElementFromPoint);
      } else {
        Reflect.deleteProperty(document, "elementFromPoint");
      }
      if (origElementsFromPoint) {
        Object.defineProperty(document, "elementsFromPoint", origElementsFromPoint);
      } else {
        Reflect.deleteProperty(document, "elementsFromPoint");
      }
      if (origInnerWidth) Object.defineProperty(window, "innerWidth", origInnerWidth);
      if (origInnerHeight) Object.defineProperty(window, "innerHeight", origInnerHeight);
      executor.dispose();
    }
  });
});
