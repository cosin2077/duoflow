import { createId, RunIdSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  PRIVILEGED_CUSTOM_TOOL_FETCH_CANCEL_MESSAGE,
  PRIVILEGED_CUSTOM_TOOL_FILE_MESSAGE,
  PrivilegedCustomToolFetchBroker,
} from "./privileged-custom-tool-fetch";

const runId = RunIdSchema.parse(createId("run"));
const target = {
  tabId: 7,
  frameId: 0,
  chromeDocumentId: "document-7",
  origin: "https://page.example",
};
const sender = {
  id: "extension-id",
  tab: { id: 7 },
  frameId: 0,
  documentId: "document-7",
  origin: "https://page.example",
} as chrome.runtime.MessageSender;

function request(token: string, url: string) {
  return {
    type: "web-assist.custom-tool.fetch" as const,
    token,
    request: {
      url,
      method: "POST" as const,
      headers: [["content-type", "text/plain"]] as [string, string][],
      body: { encoding: "utf8" as const, data: "hello" },
      maxBytes: 1_024,
    },
  };
}

function result(token: string, observation: string) {
  return {
    type: "web-assist.custom-tool.result" as const,
    token,
    result: { ok: true as const, observation },
  };
}

describe("PrivilegedCustomToolFetchBroker", () => {
  it("binds original-file reads to conversation/document and reserves concurrent cache slots", async () => {
    const resolves: Array<(value: { bytes: Uint8Array; file: Record<string, unknown> }) => void> =
      [];
    let resolveRead!: (value: { bytes: Uint8Array; file: Record<string, unknown> }) => void;
    const readFile = vi.fn(
      () =>
        new Promise<{ bytes: Uint8Array; file: Record<string, unknown> }>((resolve) => {
          resolveRead = resolve;
          resolves.push(resolve);
        }),
    );
    const broker = new PrivilegedCustomToolFetchBroker({ extensionId: "extension-id", readFile });
    const grant = broker.issue({
      runId,
      conversationId: "conv-fixture",
      target,
      connectOrigins: [],
    });
    const call = (fileRef: string) => ({
      type: PRIVILEGED_CUSTOM_TOOL_FILE_MESSAGE,
      token: grant.token,
      fileRef,
      offset: 0,
      limit: 2,
    });
    const one = broker.handleMessage(call("ref-1"), sender);
    const same = broker.handleMessage(call("ref-1"), sender);
    expect(readFile).toHaveBeenCalledOnce();
    const two = broker.handleMessage(call("ref-2"), sender);
    await expect(broker.handleMessage(call("ref-3"), sender)).resolves.toMatchObject({ ok: false });
    expect(readFile).toHaveBeenCalledTimes(2);
    resolveRead({ bytes: new Uint8Array([1, 2, 3]), file: { revision: "v1" } });
    await expect(two).resolves.toMatchObject({
      ok: true,
      value: { bytes: 3, nextOffset: 2, complete: false },
    });
    resolves[0]?.({ bytes: new Uint8Array([1, 2, 3]), file: { revision: "v1" } });
    await Promise.all([one, same]);
    grant.revoke();
    await expect(broker.handleMessage(call("ref-1"), sender)).resolves.toMatchObject({ ok: false });
    void one.catch(() => {});
    void same.catch(() => {});
  });

  it("authorizes stat/path reads and suppresses results after revocation", async () => {
    let finish!: (value: unknown) => void;
    const statFile = vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          finish = resolve;
        }),
    );
    const readFile = vi.fn(async () => ({
      bytes: new Uint8Array([65, 66]),
      file: { path: "notes/a.txt" },
    }));
    const broker = new PrivilegedCustomToolFetchBroker({
      extensionId: "extension-id",
      statFile,
      readFile,
    });
    const grant = broker.issue({
      runId,
      conversationId: "conv-fixture",
      target,
      connectOrigins: [],
    });
    const message = {
      type: PRIVILEGED_CUSTOM_TOOL_FILE_MESSAGE,
      token: grant.token,
      action: "stat",
      path: "notes/a.txt",
      offset: 0,
      limit: 2,
    };
    await expect(
      broker.handleMessage({ ...message, fileRef: "also-ref" }, sender),
    ).resolves.toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    await expect(
      broker.handleMessage(message, { ...sender, documentId: "other-document" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });
    expect(statFile).not.toHaveBeenCalled();
    const pending = broker.handleMessage(message, sender);
    expect(statFile).toHaveBeenCalledWith(
      { path: "notes/a.txt" },
      "conv-fixture",
      target.origin,
      expect.any(AbortSignal),
    );
    finish({ path: "notes/a.txt", bytes: 2 });
    await expect(pending).resolves.toMatchObject({ ok: true, value: { bytes: 2 } });
    await expect(
      broker.handleMessage({ ...message, action: "read", release: true }, sender),
    ).resolves.toMatchObject({ ok: true, value: { base64: "QUI=", complete: true } });
    expect(readFile).toHaveBeenCalledWith(
      { path: "notes/a.txt" },
      "conv-fixture",
      target.origin,
      expect.any(AbortSignal),
    );
    const revoked = broker.handleMessage(message, sender);
    grant.revoke();
    finish({ bytes: 2 });
    await expect(revoked).resolves.toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });
  });

  it("invokes the default fetch with the worker global receiver", async () => {
    const nativeFetch = vi.fn(function (this: unknown) {
      if (this !== globalThis) throw new TypeError("Illegal invocation");
      return Promise.resolve(new Response("bound"));
    });
    vi.stubGlobal("fetch", nativeFetch);
    try {
      const broker = new PrivilegedCustomToolFetchBroker({ extensionId: "extension-id" });
      const grant = broker.issue({
        runId,
        target,
        connectOrigins: ["https://api.example"],
      });

      await expect(
        broker.handleMessage(request(grant.token, "https://api.example/data"), sender),
      ).resolves.toMatchObject({ ok: true, response: { status: 200 } });
      expect(nativeFetch).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("performs an approved request only for the exact user-script document", async () => {
    const fetch_ = vi.fn(
      async () =>
        new Response("world", {
          status: 201,
          headers: { "content-type": "text/plain", "x-result": "fixture" },
        }),
    );
    const broker = new PrivilegedCustomToolFetchBroker({
      extensionId: "extension-id",
      fetch: fetch_,
    });
    const grant = broker.issue({
      runId,
      target,
      connectOrigins: ["https://api.example"],
    });

    await expect(
      broker.handleMessage(request(grant.token, "https://api.example/data"), sender),
    ).resolves.toEqual({
      ok: true,
      response: {
        body: { encoding: "base64", data: "d29ybGQ=" },
        headers: [
          ["content-type", "text/plain"],
          ["x-result", "fixture"],
        ],
        status: 201,
        statusText: "",
        url: "",
      },
    });
    expect(fetch_).toHaveBeenCalledWith(
      "https://api.example/data",
      expect.objectContaining({
        body: "hello",
        credentials: "omit",
        method: "POST",
        redirect: "error",
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("rejects undeclared origins before starting a request", async () => {
    const fetch_ = vi.fn();
    const broker = new PrivilegedCustomToolFetchBroker({
      extensionId: "extension-id",
      fetch: fetch_,
    });
    const grant = broker.issue({
      runId,
      target,
      connectOrigins: ["https://api.example"],
    });

    await expect(
      broker.handleMessage(request(grant.token, "https://other.example/data"), sender),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });
    expect(fetch_).not.toHaveBeenCalled();
  });

  it("rejects a token replayed from another document", async () => {
    const fetch_ = vi.fn();
    const broker = new PrivilegedCustomToolFetchBroker({
      extensionId: "extension-id",
      fetch: fetch_,
    });
    const grant = broker.issue({
      runId,
      target,
      connectOrigins: ["https://api.example"],
    });

    await expect(
      broker.handleMessage(request(grant.token, "https://api.example/data"), {
        ...sender,
        documentId: "document-replaced",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });
    expect(fetch_).not.toHaveBeenCalled();
  });

  it("settles a tool result only from the exact granted document", async () => {
    const broker = new PrivilegedCustomToolFetchBroker({ extensionId: "extension-id" });
    const grant = broker.issue({
      runId,
      target,
      connectOrigins: ["https://api.example"],
    });

    await expect(
      broker.handleMessage(result(grant.token, '"wrong-document"'), {
        ...sender,
        documentId: "document-replaced",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });
    await expect(
      broker.handleMessage(result(grant.token, '{"fixture":"privileged-network"}'), sender),
    ).resolves.toEqual({ ok: true });
    await expect(grant.result).resolves.toEqual({
      observation: '{"fixture":"privileged-network"}',
    });
  });

  it("rejects a pending tool result when its grant is revoked", async () => {
    const broker = new PrivilegedCustomToolFetchBroker({ extensionId: "extension-id" });
    const grant = broker.issue({
      runId,
      target,
      connectOrigins: ["https://api.example"],
    });

    grant.revoke();

    await expect(grant.result).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("aborts active requests when the run ends", async () => {
    let observedSignal: AbortSignal | undefined;
    const fetch_ = vi.fn(async (_url: string, init?: RequestInit) => {
      observedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        observedSignal?.addEventListener("abort", () => reject(observedSignal?.reason), {
          once: true,
        });
      });
    });
    const broker = new PrivilegedCustomToolFetchBroker({
      extensionId: "extension-id",
      fetch: fetch_,
    });
    const grant = broker.issue({
      runId,
      target,
      connectOrigins: ["https://api.example"],
    });
    const pending = broker.handleMessage(request(grant.token, "https://api.example/data"), sender);
    await vi.waitFor(() => expect(observedSignal).toBeDefined());

    broker.revokeRun(runId);

    expect(observedSignal?.aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED" },
    });
  });

  it("aborts only the matching in-flight request when a Hook cancels GM XHR", async () => {
    let observedSignal: AbortSignal | undefined;
    const fetch_ = vi.fn(async (_url: string, init?: RequestInit) => {
      observedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        observedSignal?.addEventListener("abort", () => reject(observedSignal?.reason), {
          once: true,
        });
      });
    });
    const broker = new PrivilegedCustomToolFetchBroker({
      extensionId: "extension-id",
      fetch: fetch_,
    });
    const grant = broker.issue({
      runId,
      target,
      connectOrigins: ["https://api.example"],
    });
    const requestId = "hook-fetch-1";
    const pending = broker.handleMessage(
      { ...request(grant.token, "https://api.example/data"), requestId },
      sender,
    );
    await vi.waitFor(() => expect(observedSignal).toBeDefined());

    await expect(
      broker.handleMessage(
        {
          type: PRIVILEGED_CUSTOM_TOOL_FETCH_CANCEL_MESSAGE,
          token: grant.token,
          requestId,
        },
        sender,
      ),
    ).resolves.toEqual({ ok: true });
    expect(observedSignal?.aborted).toBe(true);
    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { code: "ABORTED" },
    });
  });
});
