import { afterEach, describe, expect, it, vi } from "vitest";
import { waitForDocumentReady } from "./document-ready";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe("document parsing readiness", () => {
  it("holds the first snapshot until later controls have been parsed", async () => {
    let state: DocumentReadyState = "loading";
    vi.spyOn(document, "readyState", "get").mockImplementation(() => state);
    let ready = false;
    const pending = waitForDocumentReady(document, new AbortController().signal).then(() => {
      ready = true;
    });
    await Promise.resolve();
    expect(ready).toBe(false);
    state = "interactive";
    document.dispatchEvent(new Event("DOMContentLoaded"));
    await pending;
    expect(ready).toBe(true);
  });
  it("rejects navigation/disposal and cleans up the readiness deadline", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    const controller = new AbortController();
    const pending = waitForDocumentReady(document, controller.signal);
    controller.abort(new Error("document replaced"));
    await expect(pending).rejects.toThrow("document replaced");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("bounds parsing waits instead of returning a misleading partial snapshot", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    const pending = waitForDocumentReady(document, new AbortController().signal);
    const check = expect(pending).rejects.toMatchObject({ code: "TOOL_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(10000);
    await check;
    expect(vi.getTimerCount()).toBe(0);
  });
});
