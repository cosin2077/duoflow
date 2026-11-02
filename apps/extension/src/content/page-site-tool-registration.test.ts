import { describe, expect, it, vi } from "vitest";
import { PageSiteToolRegistrationBridge } from "./page-site-tool-registration";
import { PAGE_TOOL_CHANNEL } from "./page-tool-api";

function setup(call: (method: string, params: Record<string, unknown>) => Promise<unknown>) {
  const frame = document.createElement("iframe");
  frame.src = "https://example.test/page";
  document.body.append(frame);
  if (!frame.contentWindow) throw new Error("iframe window is unavailable");
  const target = frame.contentWindow;
  const authorize = vi.fn();
  const bridge = new PageSiteToolRegistrationBridge({
    target,
    documentId: "chrome-document-test",
    authorize,
    call,
  });
  const posted: Array<Record<string, unknown>> = [];
  vi.spyOn(target, "postMessage").mockImplementation((message) => {
    posted.push(message as Record<string, unknown>);
  });
  const send = (data: unknown, options: { source?: MessageEventSource | null } = {}) => {
    target.dispatchEvent(
      new MessageEvent("message", {
        data,
        origin: target.location.origin,
        source: options.source === undefined ? target : options.source,
      }),
    );
  };
  return { bridge, authorize, posted, send, target, frame };
}

const request = {
  channel: PAGE_TOOL_CHANNEL,
  direction: "registration",
  id: crypto.randomUUID(),
  capabilityHash: "hash-a",
  registration: { tools: [] },
};

const digest = "a".repeat(64);

describe("page site tool registration bridge", () => {
  it("authorizes tools only when approval and the capability digest both match", async () => {
    const { bridge, authorize, posted, send, frame } = setup(async () => ({
      approved: true,
      capabilityHash: "hash-a",
      toolDigests: { search: digest },
      persistedNames: [],
      delegatedNames: [],
    }));
    send(request);

    await vi.waitFor(() =>
      expect(posted).toEqual([
        expect.objectContaining({ approved: true, capabilityHash: "hash-a" }),
      ]),
    );
    expect(authorize).toHaveBeenCalledWith("search", digest);
    bridge.dispose();
    frame.remove();
  });

  it("does not authorize a registration whose digest changed while it was approved", async () => {
    const { bridge, authorize, posted, send, frame } = setup(async () => ({
      approved: true,
      capabilityHash: "hash-b",
      toolDigests: { search: digest },
      persistedNames: [],
      delegatedNames: [],
    }));
    send(request);

    await vi.waitFor(() =>
      expect(posted).toEqual([expect.objectContaining({ capabilityHash: "hash-b" })]),
    );
    expect(authorize).not.toHaveBeenCalled();
    bridge.dispose();
    frame.remove();
  });

  it("does not authorize a rejected registration", async () => {
    const { bridge, authorize, posted, send, frame } = setup(async () => ({
      approved: false,
      capabilityHash: "hash-a",
      toolDigests: { search: digest },
      persistedNames: [],
      delegatedNames: [],
    }));
    send(request);

    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(authorize).not.toHaveBeenCalled();
    bridge.dispose();
    frame.remove();
  });

  it("ignores registration messages from another source or origin", async () => {
    const { bridge, posted, send, frame } = setup(async () => {
      throw new Error("must not call the background for a foreign sender");
    });
    send(request, { source: null });
    send({ ...request, id: crypto.randomUUID(), capabilityHash: "hash-other" });

    await Promise.resolve();
    expect(posted).toHaveLength(0);
    bridge.dispose();
    frame.remove();
  });
});
