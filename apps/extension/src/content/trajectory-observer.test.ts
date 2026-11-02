import { afterEach, describe, expect, it, vi } from "vitest";
import { PageTrajectoryObserver } from "./trajectory-observer";

const observers: PageTrajectoryObserver[] = [];
afterEach(() => {
  for (const observer of observers.splice(0)) observer.dispose();
  document.body.replaceChildren();
  vi.useRealTimers();
});
function setup() {
  const packets: Array<{
    rows: Array<{
      owner: { runId: string; callId?: string | undefined };
      category: string;
      data: Record<string, unknown>;
    }>;
  }> = [];
  const observer = new PageTrajectoryObserver(document, window, "doc", async (packet) => {
    packets.push(packet);
    return { accepted: packet.rows.length };
  });
  observers.push(observer);
  return { observer, rows: () => packets.flatMap((p) => p.rows) };
}
const owner = (runId: string, callId?: string) => ({
  runId,
  foreground: true,
  ...(callId ? { callId } : {}),
});
describe("observation lifecycle", () => {
  it("only observes the document while a capture owner is active", async () => {
    const { observer } = setup();
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");

    expect(observe).not.toHaveBeenCalled();
    await observer.configure({ documentId: "doc", generation: 1, owners: [owner("one")] });
    expect(observe).toHaveBeenCalledOnce();
    expect(disconnect).not.toHaveBeenCalled();

    await observer.configure({ documentId: "doc", generation: 2, owners: [] });
    expect(disconnect).toHaveBeenCalledOnce();

    observe.mockRestore();
    disconnect.mockRestore();
  });
});

describe("owned browser observations", () => {
  it("marks a burst over the bounded queue as incomplete", async () => {
    const { observer, rows } = setup();
    await observer.configure({
      documentId: "doc",
      generation: 1,
      owners: [owner("burst", "call")],
    });
    for (let i = 0; i < 110; i++) observer.pointer({ kind: "move", x: i, y: i });
    await observer.flush();
    expect(rows().length).toBeLessThanOrEqual(100);
    expect(observer.deliveryFailed()).toBe(true);
  });

  it("captures bounded DOM summaries while excluding input/editable/script text and own UI", async () => {
    const { observer, rows } = setup();
    await observer.configure({ documentId: "doc", generation: 1, owners: [owner("one")] });
    const node = document.createElement("section");
    node.innerHTML =
      "<span>Visible result</span><textarea>textarea-private</textarea><div contenteditable>editable-private</div><script>script-private</script>";
    document.body.append(node);
    await Promise.resolve();
    await observer.flush();
    const text = JSON.stringify(rows());
    expect(text).toContain("Visible result");
    expect(text).not.toContain("textarea-private");
    expect(text).not.toContain("editable-private");
    expect(text).not.toContain("script-private");
  });
  it("pins in-flight request ownership, emits pending at stop, and never transfers late response to another run", async () => {
    const { observer, rows } = setup();
    await observer.configure({ documentId: "doc", generation: 1, owners: [owner("one", "callA")] });
    observer.network({
      type: "fetch",
      phase: "request",
      networkId: "net1",
      url: "https://example.test",
      timestamp: 1,
      summary: "request-private",
      headers: { authorization: "private" },
    });
    await observer.configure({ documentId: "doc", generation: 2, owners: [owner("two", "callB")] });
    observer.network({
      type: "fetch",
      phase: "response",
      networkId: "net1",
      url: "https://example.test",
      timestamp: 2,
      status: 200,
      summary: "response-private",
    });
    await observer.flush();
    const networks = rows().filter((r) => r.category === "network");
    expect(networks.map((r) => r.owner.runId)).toEqual(["one", "one"]);
    expect(networks.at(-1)?.data.phase).toBe("pending");
    expect(JSON.stringify(networks)).not.toContain("private");
  });
  it("skips ambiguous background ownership but uses the single active tool and rate-limits stream content to counters", async () => {
    vi.useFakeTimers();
    const { observer, rows } = setup();
    await observer.configure({
      documentId: "doc",
      generation: 1,
      owners: [owner("one", "a"), owner("two", "b")],
    });
    observer.pointer({ kind: "move", x: 3, y: 4 });
    await observer.flush();
    expect(rows().some((r) => r.category === "mouse")).toBe(false);
    await observer.configure({
      documentId: "doc",
      generation: 2,
      owners: [owner("one", "a"), { runId: "two", foreground: false }],
    });
    for (let i = 0; i < 10; i++)
      observer.network({
        type: "ws",
        phase: "message",
        direction: "in",
        networkId: "socket",
        url: "wss://example.test",
        timestamp: Date.now(),
        bodyChars: 5,
        summary: "socket-private",
      });
    await vi.advanceTimersByTimeAsync(1000);
    await observer.flush();
    const stream = rows().find((r) => r.category === "network" && r.data.phase === "activity");
    expect(stream?.data).toMatchObject({
      networkId: "socket",
      incoming: 10,
      incomingChars: 50,
      outgoing: 0,
      outgoingChars: 0,
    });
    expect(stream?.owner.runId).toBe("one");
    expect(JSON.stringify(rows())).not.toContain("socket-private");
  });
});
