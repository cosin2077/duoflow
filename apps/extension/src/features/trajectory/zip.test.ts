// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { streamingZip } from "./zip";

afterEach(() => vi.unstubAllGlobals());
function blockedCompression() {
  const writing = Promise.withResolvers<void>();
  const reading = Promise.withResolvers<ReadableStreamReadResult<Uint8Array>>();
  const writer = {
    write: vi.fn(() => writing.promise),
    close: vi.fn(async () => undefined),
    abort: vi.fn(async () => {
      writing.resolve();
    }),
    releaseLock: vi.fn(),
  };
  const reader = {
    read: vi.fn(() => reading.promise),
    cancel: vi.fn(async () => {
      reading.resolve({ done: true, value: undefined });
    }),
    releaseLock: vi.fn(),
  };
  vi.stubGlobal(
    "CompressionStream",
    class {
      writable = { getWriter: () => writer };
      readable = { getReader: () => reader };
    },
  );
  const files = (async function* () {
    yield {
      path: "session.jsonl",
      chunks: (async function* () {
        yield new Uint8Array([1, 2, 3]);
      })(),
    };
  })();
  return { writer, reader, reading, writing, files };
}
const within = (promise: Promise<unknown>) =>
  Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve("still pending"), 100)),
  ]);
describe("streaming ZIP cancellation", () => {
  it("actively cancels blocked compression read/write and preserves abort reason", async () => {
    const h = blockedCompression(),
      controller = new AbortController();
    const reason = new DOMException("fixture cancelled", "AbortError");
    const exporting = streamingZip(h.files, { signal: controller.signal });
    const outcome = exporting.then(
      () => "resolved",
      (error) => error,
    );
    try {
      await vi.waitFor(() => expect(h.writer.write).toHaveBeenCalledOnce());
      controller.abort(reason);
      expect(await within(outcome)).toBe(reason);
      expect(h.writer.abort).toHaveBeenCalled();
      expect(h.reader.cancel).toHaveBeenCalled();
    } finally {
      h.writing.resolve();
      h.reading.resolve({ done: true, value: undefined });
      await outcome;
    }
  });
  it("propagates a reader failure to a blocked writer without waiting forever", async () => {
    const h = blockedCompression(),
      failure = new Error("fixture compression failed");
    const exporting = streamingZip(h.files),
      outcome = exporting.then(
        () => "resolved",
        (error) => error,
      );
    try {
      await vi.waitFor(() => expect(h.writer.write).toHaveBeenCalledOnce());
      h.reading.reject(failure);
      expect(await within(outcome)).toBe(failure);
      expect(h.writer.abort).toHaveBeenCalled();
    } finally {
      h.writing.resolve();
      h.reading.resolve({ done: true, value: undefined });
      await outcome;
    }
  });
});
