import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installPageNetworkObserver,
  NetworkObserver,
  PAGE_OBSERVER_CHANNEL,
} from "./network-observer";

interface Message {
  channel: string;
  direction: string;
  requestId?: string;
  sequence?: number;
  ok?: boolean;
  entry?: unknown;
}
function channel(
  options: { holdOld?: boolean; holdAck?: boolean; failObservation?: boolean } = {},
) {
  const events = new EventTarget();
  const messages: Message[] = [];
  const pending: Message[] = [];
  const page = Object.assign(events, {
    document,
    performance,
    location: window.location,
    fetch: vi.fn<typeof fetch>(async () => new Response("fixture response")),
    postMessage(message: Message) {
      messages.push(message);
      if (options.failObservation && message.direction === "observation")
        throw new Error("fixture post failed");
      if (
        (options.holdOld && message.direction === "observation" && message.sequence === 1) ||
        (options.holdAck && message.direction === "cleared")
      )
        pending.push(message);
      else
        queueMicrotask(() =>
          page.dispatchEvent(
            new MessageEvent("message", {
              source: page as unknown as MessageEventSource,
              origin: page.location.origin,
              data: message,
            }),
          ),
        );
    },
  });
  const originalFetch = page.fetch;
  const observer = new NetworkObserver(performance, page as unknown as Window, document);
  const hook = installPageNetworkObserver(page as unknown as Window);
  const deliver = () => {
    for (const message of pending.splice(0))
      page.dispatchEvent(
        new MessageEvent("message", {
          source: page as unknown as MessageEventSource,
          origin: page.location.origin,
          data: message,
        }),
      );
  };
  return {
    page,
    originalFetch,
    observer,
    hook,
    messages,
    pending,
    deliver,
    dispose() {
      observer.dispose();
      hook.dispose();
    },
  };
}
function observation(sequence: number, text: string): Message {
  return {
    channel: PAGE_OBSERVER_CHANNEL,
    direction: "observation",
    sequence,
    entry: {
      type: "fetch",
      phase: "request",
      method: "GET",
      url: `https://fixture.test/${text}`,
      timestamp: Date.now(),
    },
  };
}

describe("network read/clear world barriers", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it("waits for queued MAIN observations before returning a read", async () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const h = channel();
    try {
      await h.page.fetch("https://fixture.test/request");
      const snapshot = await h.observer.read({ type: "fetch" });
      expect(snapshot.entries).toContainEqual(
        expect.objectContaining({ phase: "request", url: "https://fixture.test/request" }),
      );
      expect(h.messages.some(({ direction }) => direction === "flushed")).toBe(true);
    } finally {
      h.dispose();
    }
  });
  it("does not resurrect a pre-clear observation that arrives after the clear acknowledgement", async () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const h = channel({ holdOld: true });
    try {
      await h.page.fetch("https://fixture.test/old");
      await vi.waitFor(() => expect(h.pending).toHaveLength(1));
      await h.observer.clear();
      h.deliver();
      const read = await h.observer.read({ type: "fetch" });
      expect(read.entries).not.toContainEqual(
        expect.objectContaining({ phase: "request", url: "https://fixture.test/old" }),
      );
    } finally {
      h.dispose();
    }
  });
  it("preserves post-clear observations even when they arrive before a delayed clear ack", async () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const h = channel({ holdAck: true });
    try {
      const clearing = h.observer.clear();
      await vi.waitFor(() =>
        expect(h.pending.some(({ direction }) => direction === "cleared")).toBe(true),
      );
      h.page.postMessage(observation(1, "after-clear"));
      await Promise.resolve();
      h.deliver();
      await clearing;
      expect((await h.observer.read({ type: "fetch" })).entries).toContainEqual(
        expect.objectContaining({ url: "https://fixture.test/after-clear" }),
      );
    } finally {
      h.dispose();
    }
  });
  it("keeps the response of a request that was in flight during clear", async () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const h = channel();
    const response = Promise.withResolvers<Response>();
    h.originalFetch.mockReturnValueOnce(response.promise);
    try {
      const request = h.page.fetch("https://fixture.test/inflight");
      await h.observer.read();
      await h.observer.clear();
      response.resolve(new Response("after clear completion"));
      await request;
      await vi.waitFor(() =>
        expect(
          h.messages.some(
            (message) =>
              message.direction === "observation" &&
              (message.entry as { summary?: string })?.summary === "after clear completion",
          ),
        ).toBe(true),
      );
      const snapshot = await h.observer.read({ type: "fetch" });
      expect(snapshot.entries).toEqual([
        expect.objectContaining({ phase: "response", summary: "after clear completion" }),
      ]);
    } finally {
      response.resolve(new Response("cleanup"));
      h.dispose();
    }
  });
  it.each(["clear", "read"] as const)(
    "rejects a %s when no MAIN world acknowledges",
    async (command) => {
      vi.useFakeTimers();
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const observer = new NetworkObserver(performance, window, document);
      try {
        const result = command === "clear" ? observer.clear() : observer.read();
        const assertion = expect(result).rejects.toThrow("acknowledgement timed out");
        await vi.advanceTimersByTimeAsync(1000);
        await assertion;
      } finally {
        observer.dispose();
      }
    },
  );
  it("does not call a failed MAIN flush successful and rejects promptly on dispose", async () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const h = channel({ failObservation: true });
    try {
      await h.page.fetch("https://fixture.test/failure");
      const read = h.observer.read();
      const assertion = expect(read).rejects.toThrow("could not be delivered");
      await assertion;
      h.observer.dispose();
      expect(
        h.messages.some((message) => message.direction === "flushed" && message.ok === false),
      ).toBe(true);
    } finally {
      h.dispose();
    }
  });
  it("preserves local history when MAIN clear confirmation is missing", async () => {
    vi.useFakeTimers();
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const observer = new NetworkObserver(performance, window, document);
    window.dispatchEvent(
      new MessageEvent("message", {
        source: window,
        origin: location.origin,
        data: observation(1, "keep-on-failure"),
      }),
    );
    try {
      const result = observer.clear();
      const assertion = expect(result).rejects.toThrow("timed out");
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
      expect(observer.snapshot({ type: "fetch" }).entries).toHaveLength(1);
    } finally {
      observer.dispose();
    }
  });
  it("rejects an unresolved read on dispose and never returns an empty successful snapshot", async () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const observer = new NetworkObserver(performance, window, document);
    const read = observer.read();
    const assertion = expect(read).rejects.toThrow("disposed");
    observer.dispose();
    await assertion;
  });
  it("counts queued MAIN observations removed before they can be delivered", async () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const h = channel({ failObservation: true });
    try {
      await h.page.fetch("https://fixture.test/queued");
      const cleared = await h.observer.clear();
      expect(cleared.cleared).toBeGreaterThanOrEqual(1);
    } finally {
      h.dispose();
    }
  });
  it("retains new local DOM changes across a delayed clear acknowledgement", async () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    document.body.innerHTML = "";
    const h = channel({ holdAck: true });
    try {
      const old = document.createElement("article");
      old.textContent = "old DOM";
      document.body.append(old);
      const clearing = h.observer.clear();
      await vi.waitFor(() => expect(h.pending).toHaveLength(1));
      const fresh = document.createElement("section");
      fresh.textContent = "new DOM";
      document.body.append(fresh);
      await Promise.resolve();
      h.deliver();
      await clearing;
      const snapshot = await h.observer.read({ type: "dom" });
      expect(JSON.stringify(snapshot)).toContain("new DOM");
      expect(JSON.stringify(snapshot)).not.toContain("old DOM");
    } finally {
      h.dispose();
    }
  });
  it("keeps iframe DOM/resource reads available without a top-document MAIN hook", async () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const page = frame.contentWindow;
    if (!page) throw new Error("Fixture frame missing");
    const observer = new NetworkObserver(performance, page, page.document);
    try {
      await expect(observer.read()).resolves.toMatchObject({ entries: [], total: 0 });
      await expect(observer.clear()).resolves.toEqual({ cleared: 0 });
    } finally {
      observer.dispose();
      frame.remove();
    }
  });
  it("ignores forged/mismatched acknowledgements until its own current request settles", async () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const h = channel({ holdAck: true });
    try {
      let completed = false;
      const clearing = h.observer.clear().then(() => {
        completed = true;
      });
      await vi.waitFor(() => expect(h.pending).toHaveLength(1));
      const ack = h.pending[0];
      h.page.postMessage({
        ...ack,
        channel: PAGE_OBSERVER_CHANNEL,
        direction: "flushed",
        requestId: ack?.requestId,
      } as Message);
      h.page.postMessage({
        ...ack,
        channel: PAGE_OBSERVER_CHANNEL,
        direction: "cleared",
        requestId: "wrong",
      } as Message);
      await Promise.resolve();
      expect(completed).toBe(false);
      h.deliver();
      await clearing;
      expect(completed).toBe(true);
    } finally {
      h.dispose();
    }
  });
  it("rejects observations and ready messages with an empty origin", async () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const posted: Message[] = [];
    const target = Object.assign(new EventTarget(), {
      location: { href: "https://fixture.test/page", origin: "https://fixture.test" },
      fetch: vi.fn<typeof fetch>(async () => new Response("fixture response")),
      postMessage(message: Message) {
        posted.push(message);
      },
    });
    const observer = new NetworkObserver(performance, target as unknown as Window, document);
    const hook = installPageNetworkObserver(target as unknown as Window);
    try {
      target.dispatchEvent(
        new MessageEvent("message", {
          source: null,
          origin: "",
          data: observation(1, "forged-empty-origin"),
        }),
      );
      expect(observer.snapshot().entries).toHaveLength(0);

      await target.fetch("https://fixture.test/queued-before-ready");
      await Promise.resolve();
      target.dispatchEvent(
        new MessageEvent("message", {
          source: null,
          origin: "",
          data: { channel: PAGE_OBSERVER_CHANNEL, direction: "ready" },
        }),
      );
      expect(posted.filter(({ direction }) => direction === "observation")).toHaveLength(0);

      target.dispatchEvent(
        new MessageEvent("message", {
          source: target as unknown as MessageEventSource,
          origin: target.location.origin,
          data: { channel: PAGE_OBSERVER_CHANNEL, direction: "ready" },
        }),
      );
      expect(posted.some(({ direction }) => direction === "observation")).toBe(true);
    } finally {
      observer.dispose();
      hook.dispose();
    }
  });
});
