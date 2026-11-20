import { createHash } from "node:crypto";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tryReadUpstreamFile } from "../../../../scripts/upstream-snapshot.mjs";
import { NetworkObserver } from "./network-observer";

const source = (
  await tryReadUpstreamFile(
    "userscript/tampermonkey.web-assist.js",
    process.cwd(),
    "8dcf9eecec288abcf55e9ce8f3055e094d0535aa",
  )
)?.toString("utf8");
function functionSource(name: string) {
  if (!source) throw Error(`Fixed latest helper ${name} missing`);
  const start = source.indexOf(`  function ${name}(`),
    end = source.indexOf("\n  }", start);
  if (start < 0 || end < 0) throw Error(`Fixed latest helper ${name} missing`);
  return source.slice(start, end + 4);
}
const observerSource = source ? functionSource("installNetObserver") : "";
function harness(kind: "upstream" | "native") {
  const fixtureDocument = document.implementation.createHTMLDocument("latest DOM privacy");
  const rows: Array<{ type: string; summary?: string; text?: string }> = [];
  const clicks: Array<(event: Partial<MouseEvent>) => void> = [];
  let mutations: ((records: MutationRecord[]) => void) | undefined;
  let dispose = () => {};
  if (kind === "upstream") {
    const originalAdd = fixtureDocument.addEventListener.bind(fixtureDocument);
    fixtureDocument.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      ...args: unknown[]
    ) => {
      if (type === "click" && typeof listener === "function")
        clicks.push(listener as (event: Partial<MouseEvent>) => void);
      else Reflect.apply(originalAdd, fixtureDocument, [type, listener, ...args]);
    }) as typeof fixtureDocument.addEventListener;
    const context = vm.createContext({
      window: {},
      document: fixtureDocument,
      Date,
      setTimeout,
      clearTimeout,
      location: { href: "https://privacy.test/page" },
      CSS: { escape: (value: string) => value },
      NETWORK_OBSERVER_STATE: Symbol("observer"),
      netLogPush: (entry: (typeof rows)[number]) => rows.push(entry),
      captureTrajectoryUserMouse() {},
      trajectoryBrowserObserver: {
        dom() {},
        resolve() {
          return null;
        },
      },
      MutationObserver: class {
        constructor(callback: (records: MutationRecord[]) => void) {
          mutations = callback;
        }
        observe() {}
        disconnect() {}
      },
    });
    vm.runInContext(
      ["debounce", "uniqueSelector", "trajectoryOwnUi", "trajectoryDomTarget", "installNetObserver"]
        .map(functionSource)
        .join("\n"),
      context,
    );
    const state = vm.runInContext("installNetObserver()", context) as { dispose(): void };
    dispose = () => state.dispose();
  } else {
    const target = Object.assign(new EventTarget(), {
      document: fixtureDocument,
      location: { href: "https://privacy.test/page", origin: "https://privacy.test" },
      postMessage() {},
    });
    const observer = new NetworkObserver(performance, target as unknown as Window, fixtureDocument);
    (Reflect.get(observer, "mutationObserver") as MutationObserver | undefined)?.disconnect();
    mutations = (records) =>
      (Reflect.get(observer, "onMutations") as (records: MutationRecord[]) => void)(records);
    clicks.push((event) =>
      (Reflect.get(observer, "onClick") as (event: Partial<MouseEvent>) => void)(event),
    );
    dispose = () => observer.dispose();
    return {
      document: fixtureDocument,
      mutate: (records: MutationRecord[]) => mutations?.(records),
      click: (event: Partial<MouseEvent>) =>
        clicks.forEach((listener) => {
          listener(event);
        }),
      read: () => observer.snapshot().entries,
      dispose,
    };
  }
  return {
    document: fixtureDocument,
    mutate: (records: MutationRecord[]) => mutations?.(records),
    click: (event: Partial<MouseEvent>) =>
      clicks.forEach((listener) => {
        listener(event);
      }),
    read: () => rows,
    dispose,
  };
}
function mutation(target: Node, addedNodes: Node[] = []): MutationRecord {
  return {
    target,
    type: target.nodeType === 3 ? "characterData" : "childList",
    addedNodes,
    removedNodes: [],
  } as unknown as MutationRecord;
}
describe.skipIf(!source)("fixed 0.78.13 network DOM privacy", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  it("pins the complete latest observer and actual privacy helpers", () => {
    expect(createHash("sha256").update(observerSource).digest("hex")).toBe(
      "e45098a8da7dd29e3d2ce51547b58e9286e60217c989ae151f4c20ba63b961ec",
    );
    expect(createHash("sha256").update(functionSource("trajectoryOwnUi")).digest("hex")).toBe(
      "137017565391c57f212520e20fc3c135b742498bead820a37cbef4eb70e63a25",
    );
    expect(createHash("sha256").update(functionSource("trajectoryDomTarget")).digest("hex")).toBe(
      "5b30e72695baa187e7b35e6d5dad2e97bef5a40c1b30508092c86974d0f13c27",
    );
    expect(source).toContain("// @version      0.78.13");
  });
  it.each(["input", "textarea", "select", "editable", "textbox"])(
    "excludes %s text mutations from both actual observer implementations",
    async (kind) => {
      vi.useFakeTimers();
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const oracle = harness("upstream"),
        native = harness("native");
      try {
        for (const h of [oracle, native]) {
          const element = h.document.createElement(
            kind === "editable" || kind === "textbox" ? "div" : kind,
          );
          if (kind === "editable") element.setAttribute("contenteditable", "true");
          if (kind === "textbox") element.setAttribute("role", "textbox");
          const text = h.document.createTextNode("fixture-private-edit-content");
          element.append(text);
          h.document.body.append(element);
          h.mutate([mutation(text)]);
        }
        await vi.advanceTimersByTimeAsync(300);
        expect(oracle.read()).toEqual([]);
        expect(native.read()).toEqual([]);
      } finally {
        oracle.dispose();
        native.dispose();
      }
    },
  );
  it("retains added public structure and explicit labels while excluding descendant form text", async () => {
    vi.useFakeTimers();
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream"),
      native = harness("native");
    try {
      for (const h of [oracle, native]) {
        const card = h.document.createElement("article");
        card.setAttribute("aria-label", "Public card label");
        const editable = h.document.createElement("div");
        editable.setAttribute("contenteditable", "true");
        editable.textContent = "fixture-private-descendant-content";
        card.append(editable);
        h.document.body.append(card);
        h.mutate([mutation(h.document.body, [card])]);
        h.click({ isTrusted: true, target: card });
      }
      await vi.advanceTimersByTimeAsync(300);
      for (const h of [oracle, native]) {
        const rows = h.read();
        expect(rows).toHaveLength(2);
        expect(JSON.stringify(rows)).toContain("Public card label");
        expect(JSON.stringify(rows)).not.toContain("fixture-private-descendant-content");
      }
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  it("keeps editable click metadata without exposing its current contents", () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream"),
      native = harness("native");
    try {
      for (const h of [oracle, native]) {
        const editable = h.document.createElement("div");
        editable.setAttribute("contenteditable", "true");
        editable.setAttribute("aria-label", "Public editor label");
        editable.textContent = "fixture-private-click-content";
        h.document.body.append(editable);
        h.click({ isTrusted: true, target: editable });
        expect(JSON.stringify(h.read())).toContain("Public editor label");
        expect(JSON.stringify(h.read())).not.toContain("fixture-private-click-content");
      }
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
});
