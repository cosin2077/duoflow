import { createHash } from "node:crypto";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tryReadUpstreamFile } from "../../../../scripts/upstream-snapshot.mjs";
import { installPageConsoleCapture } from "./page-console-capture";
import {
  PAGE_CONSOLE_CAPTURE_CHANNEL,
  PAGE_CONSOLE_CLEAR_CHANNEL,
  PAGE_CONSOLE_FLUSH_CHANNEL,
} from "./page-console-channel";

const source = (
  await tryReadUpstreamFile(undefined, undefined, "c2c8c4798c513d6bd58f08a476cbc8f98bc539c8")
)?.toString("utf8");
const region = source ? source.split("\n").slice(29863, 29893).join("\n") : "";
const expectedHash = "4ce03d7c0a9dce9805912c6034b9462ab63a08c8937a6e67ac8ed5bb5ba7119f";
const levels = ["log", "info", "warn", "error", "debug"] as const;
type Level = (typeof levels)[number];
interface Entry {
  level: string;
  text: string;
  timestamp: number;
}

function harness(alias = false) {
  const calls: Array<{ level: string; args: unknown[]; receiver: unknown }> = [];
  const methods = Object.fromEntries(
    levels.map((level) => [
      level,
      function (this: unknown, ...args: unknown[]) {
        calls.push({ level, args, receiver: this });
        return "native-console-return";
      },
    ]),
  ) as Record<Level, (...args: unknown[]) => unknown>;
  if (alias) methods.info = methods.log;
  const console = methods as unknown as Console;
  const events = new EventTarget();
  const messages: Array<Record<string, unknown>> = [];
  const page = Object.assign(events, {
    console,
    location: { href: "https://console-parity.test/" },
    setTimeout,
    clearTimeout,
    postMessage(message: unknown) {
      messages.push(message as Record<string, unknown>);
    },
  });
  const command = (channel: string, direction: string) => {
    page.dispatchEvent(
      new MessageEvent("message", {
        source: page as unknown as MessageEventSource,
        data: {
          channel,
          direction,
          documentId: "console-parity-document",
          requestId: "console-parity-request",
        },
      }),
    );
  };
  const context = vm.createContext({ console, Date });
  return { console, page, context, calls, messages, command };
}

function upstream(alias = false, configure?: (console: Console) => void) {
  const h = harness(alias);
  configure?.(h.console);
  vm.runInContext(
    `${region}\nglobalThis.read = () => consoleLogs.map(({level,time,text}) => ({level,timestamp:time,text})); globalThis.clear = () => { consoleLogs.length = 0; };`,
    h.context,
  );
  return {
    ...h,
    read: () => JSON.parse(JSON.stringify(vm.runInContext("read()", h.context))) as Entry[],
  };
}

function native(alias = false, configure?: (console: Console) => void) {
  const h = harness(alias);
  configure?.(h.console);
  const dispose = installPageConsoleCapture(h.page, { enabled: true });
  h.command(PAGE_CONSOLE_CAPTURE_CHANNEL, "ready");
  return {
    ...h,
    dispose,
    read: () => {
      h.command(PAGE_CONSOLE_FLUSH_CHANNEL, "flush");
      const response = h.messages.findLast(({ direction }) => direction === "flushed");
      const snapshot = response?.snapshot as { entries: Entry[] } | undefined;
      return (snapshot?.entries ?? []).map(({ level, text, timestamp }) => ({
        level,
        text,
        timestamp,
      }));
    },
  };
}

const cases: Array<{ label: string; values(): unknown[] }> = [
  { label: "no arguments", values: () => [] },
  { label: "empty string", values: () => [""] },
  {
    label: "empty first argument before diagnostic-like page text",
    values: () => ["", "[duoflow] page text"],
  },
  { label: "plain string", values: () => ["plain page log"] },
  { label: "unicode", values: () => ["汉字🙂\n下一行"] },
  { label: "numbers", values: () => [0, -7, 1.25, Number.NaN, Infinity] },
  { label: "booleans", values: () => [false, true] },
  { label: "null and undefined", values: () => [null, undefined] },
  { label: "object", values: () => [{ nested: { value: 3 } }] },
  { label: "array", values: () => [[1, "two", null]] },
  { label: "BigInt", values: () => [7n] },
  { label: "symbol", values: () => [Symbol("fixture")] },
  { label: "function", values: () => [function fixture() {}] },
  {
    label: "circular object",
    values: () => {
      const value: { self?: unknown } = {};
      value.self = value;
      return ["circular", value];
    },
  },
  {
    label: "throwing toJSON",
    values: () => [
      "json",
      {
        toJSON() {
          throw new Error("fixture");
        },
        toString() {
          return "fallback text";
        },
      },
    ],
  },
  {
    label: "unserializable value",
    values: () => [
      "value",
      {
        toJSON() {
          throw new Error("fixture");
        },
        toString() {
          throw new Error("fixture");
        },
      },
    ],
  },
  {
    label: "toJSON primitive",
    values: () => [
      {
        toJSON() {
          return "custom serialized";
        },
      },
    ],
  },
  {
    label: "toJSON undefined",
    values: () => [
      {
        toJSON() {},
        toString() {
          return "undefined fallback";
        },
      },
    ],
  },
  { label: "2000-character boundary", values: () => ["x".repeat(2000)] },
  { label: "argument truncation", values: () => ["x".repeat(2200), "tail"] },
  { label: "mixed args", values: () => ["multiple", { ready: true }, [1, 2], undefined] },
];

describe.skipIf(!source)("complete pinned console capture region", () => {
  afterEach(() => vi.useRealTimers());
  it("checks the exact complete upstream region fingerprint", () =>
    expect(createHash("sha256").update(region).digest("hex")).toBe(expectedHash));
  for (const level of levels) {
    it.each(cases)(`${level}: $label`, ({ values }) => {
      vi.useFakeTimers();
      vi.setSystemTime(1700000000000);
      const oracle = upstream();
      const extension = native();
      try {
        expect(oracle.console[level](...values())).toBe("native-console-return");
        expect(extension.console[level](...values())).toBe("native-console-return");
        expect(extension.read()).toEqual(oracle.read());
        expect(extension.calls[0]?.receiver).toBe(extension.console);
        expect(extension.calls[0]?.args).toHaveLength(values().length);
      } finally {
        extension.dispose();
      }
    });
  }
  it.each([
    "[web-assistant] page",
    "[duoflow-page] page",
    "prefix [duoflow] page",
    "[duoflow]page",
    "[web-aſſist] page",
    "[web-aſsiſt] page",
  ])("captures ordinary page logs identically to upstream: %s", (text) => {
    const oracle = upstream();
    const extension = native();
    try {
      oracle.console.log(text);
      extension.console.log(text);
      expect(extension.read().map(({ text }) => text)).toEqual(
        oracle.read().map(({ text }) => text),
      );
      expect(extension.calls).toHaveLength(1);
    } finally {
      extension.dispose();
    }
  });
  it.each([
    "[duoflow]",
    "[duoflow] internal",
    "%c[duoflow] internal",
    "  %c[DUOFLOW] internal\n",
  ])("filters DuoFlow's own diagnostic prefix while preserving native console call: %s", (text) => {
    const extension = native();
    try {
      extension.console.log(text);
      expect(extension.read()).toEqual([]);
      expect(extension.calls).toHaveLength(1);
    } finally {
      extension.dispose();
    }
  });
  it.each([
    "[web-assist]",
    "[web-assist] internal",
    "%c[web-assist] internal",
    "  %c[WEB-ASSIST] internal\n",
  ])("upstream oracle filters its own legacy [web-assist] diagnostic prefix: %s", (text) => {
    const oracle = upstream();
    oracle.console.log(text);
    expect(oracle.read()).toEqual([]);
  });
  it("preserves the latest 500 calls, insertion order, clear, and fresh logs", () => {
    const oracle = upstream();
    const extension = native();
    try {
      for (let index = 0; index < 505; index++) {
        oracle.console.log(`row-${index}`);
        extension.console.log(`row-${index}`);
      }
      expect(extension.read().map(({ text }) => text)).toEqual(
        oracle.read().map(({ text }) => text),
      );
      vm.runInContext("clear()", oracle.context);
      extension.command(PAGE_CONSOLE_CLEAR_CHANNEL, "clear");
      oracle.console.warn("after clear");
      extension.console.warn("after clear");
      expect(extension.read().map(({ text }) => text)).toEqual(
        oracle.read().map(({ text }) => text),
      );
    } finally {
      extension.dispose();
    }
  });
  it.each([null, undefined, 42])(
    "skips an unavailable console level (%s) without changing the other levels",
    (value) => {
      const configure = (console: Console) =>
        Object.defineProperty(console, "debug", { value, writable: true });
      const oracle = upstream(false, configure);
      const extension = native(false, configure);
      try {
        oracle.console.log("available");
        extension.console.log("available");
        expect(Reflect.get(extension.console, "debug")).toBe(value);
        expect(extension.read().map(({ text }) => text)).toEqual(
          oracle.read().map(({ text }) => text),
        );
      } finally {
        extension.dispose();
      }
    },
  );
  it("leaves frozen console methods usable", () => {
    const oracle = upstream(false, Object.freeze);
    const extension = native(false, Object.freeze);
    try {
      expect(oracle.console.log("frozen")).toBe("native-console-return");
      expect(extension.console.log("frozen")).toBe("native-console-return");
      expect(extension.read()).toEqual(oracle.read());
    } finally {
      extension.dispose();
    }
  });
  it("preserves the original console exception after recording the call", () => {
    const failure = new Error("native console failure");
    const configure = (console: Console) => {
      console.error = () => {
        throw failure;
      };
    };
    const oracle = upstream(false, configure);
    const extension = native(false, configure);
    try {
      expect(() => oracle.console.error("failed call")).toThrow(failure);
      expect(() => extension.console.error("failed call")).toThrow(failure);
      expect(extension.read().map(({ text }) => text)).toEqual(
        oracle.read().map(({ text }) => text),
      );
    } finally {
      extension.dispose();
    }
  });
  it("preserves insertion order even if the system clock moves backwards", () => {
    vi.useFakeTimers();
    const oracle = upstream();
    const extension = native();
    try {
      vi.setSystemTime(2000);
      oracle.console.log("first");
      extension.console.log("first");
      vi.setSystemTime(1000);
      oracle.console.log("second");
      extension.console.log("second");
      expect(extension.read()).toEqual(oracle.read());
    } finally {
      extension.dispose();
    }
  });
  it.each(["borrowed", "detached"])("uses the pinned console receiver for %s calls", (kind) => {
    const oracle = upstream();
    const extension = native();
    try {
      const receiver = kind === "borrowed" ? { fixture: true } : undefined;
      expect(Reflect.apply(oracle.console.log, receiver, [kind])).toBe("native-console-return");
      expect(Reflect.apply(extension.console.log, receiver, [kind])).toBe("native-console-return");
      expect(oracle.calls[0]?.receiver).toBe(oracle.console);
      expect(extension.calls[0]?.receiver).toBe(extension.console);
      expect(extension.read().map(({ text }) => text)).toEqual(
        oracle.read().map(({ text }) => text),
      );
    } finally {
      extension.dispose();
    }
  });
  it("bounds captured rows without changing arguments delivered to the page console", () => {
    const extension = native();
    const values = Array.from({ length: 40 }, (_, index) => `${index}:${"x".repeat(2100)}`);
    try {
      extension.console.log(...values);
      expect(extension.calls[0]?.args).toEqual(values);
      expect(extension.read()[0]?.text).toHaveLength(20000);
    } finally {
      extension.dispose();
    }
  });
  it("captures every available level when the host aliases native console methods", () => {
    const oracle = upstream(true);
    const extension = native(true);
    try {
      oracle.console.info("aliased info");
      extension.console.info("aliased info");
      expect(oracle.read()).toEqual([]);
      expect(extension.read()).toMatchObject([{ level: "info", text: "aliased info" }]);
      expect(extension.calls[0]?.args).toEqual(["aliased info"]);
    } finally {
      extension.dispose();
    }
  });
  it("keeps the page console usable even if the first argument cannot be coerced", () => {
    const value = {
      toJSON() {
        throw new Error("fixture");
      },
      toString() {
        throw new Error("fixture");
      },
    };
    const oracle = upstream();
    const extension = native();
    try {
      expect(() => oracle.console.error(value)).toThrow("fixture");
      expect(extension.console.error(value)).toBe("native-console-return");
      expect(extension.read()).toMatchObject([{ level: "error", text: "[unserializable]" }]);
    } finally {
      extension.dispose();
    }
  });
});
