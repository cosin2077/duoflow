import { webcrypto } from "node:crypto";
import { createRequire } from "node:module";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tryReadUpstreamFile } from "../../../../scripts/upstream-snapshot.mjs";
import { ContentPageExecutor } from "./executor";

const source = (await tryReadUpstreamFile())?.toString("utf8") ?? "";
const marker = source.indexOf("\n  // ---------- J. 启动 ----------");
interface OracleWindow {
  document: Document;
  MouseEvent: typeof MouseEvent;
  HTMLElement: {
    prototype: {
      scrollIntoView(): void;
      getBoundingClientRect(): DOMRect;
      getClientRects(): DOMRectList;
    };
  };
  eval(source: string): void;
  close(): void;
  setTimeout(callback: () => void, ms?: number): number;
  clearTimeout(id: number): void;
  __domOracle?: {
    snapshot(): Promise<unknown>;
    tool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  };
}
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html: string,
    options: { url: string; runScripts: string; pretendToBeVisual: boolean },
  ) => { window: OracleWindow };
};
const close: Array<() => void> = [];
afterEach(() => {
  for (const dispose of close.splice(0)) dispose();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});
function harness() {
  const html =
    '<input id="field" aria-label="name"><select id="choice" aria-label="choice"><option value="a">Alpha</option><option value="b">Beta</option></select><input id="check" type="checkbox" aria-label="enabled"><input id="secret" type="password" value="fixture-secret"><button id="button">Action</button>';
  document.body.innerHTML = html;
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, {
    url: "https://dom-parity.test/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const window = dom.window;
  close.push(() => window.close());
  const bounds = (): DOMRect => DOMRect.fromRect({ x: 10, y: 10, width: 100, height: 30 });
  const rects = () => Object.assign([bounds()], { item: () => bounds() }) as unknown as DOMRectList;
  Object.assign(window.HTMLElement.prototype, {
    getBoundingClientRect: bounds,
    getClientRects: rects,
    scrollIntoView: () => {},
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(bounds);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(rects);
  Object.assign(window, {
    CSS: {
      escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/gu, (character) => `\\${character}`),
    },
    PointerEvent: window.MouseEvent,
    TextEncoder,
    TextDecoder,
    structuredClone,
    indexedDB: new IDBFactory(),
    GM_getValue: (key: string, fallback: unknown) =>
      key === "wa_settings" ? { agentOperationPointerEnabled: false } : fallback,
    GM_setValue: () => {},
    GM_deleteValue: () => {},
    GM_listValues: () => [],
    GM_xmlhttpRequest: () => ({ abort() {} }),
    requestAnimationFrame: (callback: () => void) => window.setTimeout(callback, 0),
    cancelAnimationFrame: (id: number) => window.clearTimeout(id),
  });
  Object.defineProperty(window, "crypto", { value: webcrypto });
  window.eval(
    `${source.slice(0, marker)}\nshowAgentOperationPointerForElement = async () => null;
GLOBAL.__domOracle = { snapshot:()=>TOOL_IMPL.page_snapshot({},{}), tool:(name,args)=>TOOL_IMPL[name](args,{}) };})();`,
  );
  if (!window.__domOracle) throw new Error("Oracle missing");
  const executor = new ContentPageExecutor(document, "native-document");
  executor.setOperationPointerEnabled(false);
  close.push(() => executor.dispose());
  return { oracle: window.__domOracle, native: executor, upstreamDocument: window.document };
}
describe.skipIf(!source)("fixed upstream DOM actions differential", () => {
  it("produces the same input/select/check DOM effects and rejects passwords", async () => {
    const h = harness();
    await h.oracle.snapshot();
    h.native.snapshot();
    await h.oracle.tool("input_text", { idx: 1, text: "Lin" });
    await h.native.execute({ type: "input", index: 1, value: "Lin" });
    expect((h.upstreamDocument.querySelector("#field") as HTMLInputElement).value).toBe(
      (document.querySelector("#field") as HTMLInputElement).value,
    );
    const read = await h.oracle.tool("get_element_text", { idx: 1 });
    expect(await h.native.execute({ type: "getElementText", index: 1 })).toEqual({
      text: read.text,
    });
    await h.oracle.snapshot();
    h.native.snapshot();
    await h.oracle.tool("select_option", { idx: 2, value: "b" });
    await h.native.execute({ type: "selectOption", index: 2, values: ["b"] });
    expect((h.upstreamDocument.querySelector("#choice") as HTMLSelectElement).value).toBe(
      (document.querySelector("#choice") as HTMLSelectElement).value,
    );
    await h.oracle.snapshot();
    h.native.snapshot();
    await h.oracle.tool("check_element", { idx: 3, checked: true });
    await h.native.execute({ type: "check", index: 3, checked: true });
    expect((h.upstreamDocument.querySelector("#check") as HTMLInputElement).checked).toBe(
      (document.querySelector("#check") as HTMLInputElement).checked,
    );
    await h.oracle.snapshot();
    h.native.snapshot();
    const secret = await h.oracle.tool("get_element_text", { idx: 4 });
    expect(secret.ok).toBe(false);
    await expect(h.native.execute({ type: "getElementText", index: 4 })).rejects.toBeDefined();
  });
});
