import { PRODUCT_NAME } from "@duoflow/brand";
import type { ExtensionHarness } from "./fixtures/extension";
import { expect, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, "playwright-live-wxt-dev");
  await check();
  // Opt into the MAIN-world fetch/XHR hook (off by default) for network-observer E2E coverage.
  const current = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...current.agent, pageNetworkHookEnabled: true },
  });
});

async function readNetwork(extension: ExtensionHarness, prompt: string) {
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(async () =>
      (await extension.toolCalls("network_log")).some(
        (call) =>
          call.status === "committed" && call.observation?.includes("network-fixture-response"),
      ),
    )
    .toBe(true);
  return (
    (await extension.toolCalls("network_log")).find((call) =>
      call.observation?.includes("network-fixture-response"),
    )?.observation ?? ""
  );
}

async function clearNetwork(extension: ExtensionHarness, prompt: string) {
  const previous = new Set((await extension.toolCalls("network_log")).map(({ id }) => id));
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(
      async () =>
        (await extension.toolCalls("network_log")).find((call) => !previous.has(call.id))?.status,
    )
    .toBe("committed");
}

test("observes parsing-time fetch/XHR/WS/SSE under CSP and keeps a streamed page response usable", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "NETWORK_OBSERVER_READ") return undefined;
    return messages.some(({ role }) => role === "tool")
      ? { content: "Network fixture read completed" }
      : { name: "network_log", args: { limit: 100, mask: false } };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.goto(`${providerServer.primaryUrl}/network-early`);
    await expect
      .poll(() => extension.page.evaluate(() => Reflect.get(window, "networkFixture")))
      .toMatchObject({ earlyDone: true, socketDone: true, sseDone: true });
    await extension.page.getByRole("button", { name: "Trigger network and DOM" }).click();
    await expect
      .poll(() =>
        extension.page.evaluate(() => Reflect.get(window, "networkFixture")?.fetchReturned),
      )
      .toBe(true);
    await expect(extension.page.getByText("network-dom-result", { exact: true })).toBeVisible();
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const observation = await readNetwork(extension, "NETWORK_OBSERVER_READ");
    const result = JSON.parse(observation) as {
      entries: Array<{
        type: string;
        phase?: string;
        url?: string;
        summary?: string;
        direction?: string;
      }>;
      nativeHttp?: {
        entries: Array<{
          phase: string;
          method: string;
          url: string;
          summary?: string;
          headers?: Record<string, string>;
        }>;
      };
    };
    expect(result.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "fetch",
          phase: "request",
          url: expect.stringContaining("network-data"),
        }),
        expect.objectContaining({
          type: "fetch",
          phase: "response",
          summary: expect.stringContaining("network-fixture-response"),
        }),
        expect.objectContaining({ type: "xhr", phase: "response" }),
        expect.objectContaining({
          type: "xhr",
          phase: "error",
          url: expect.stringContaining("network-open"),
        }),
        expect.objectContaining({
          type: "fetch",
          phase: "response",
          url: expect.stringContaining("network-malformed"),
          summary: "[incomplete JSON omitted]",
        }),
        expect.objectContaining({
          type: "ws",
          phase: "message",
          direction: "out",
          summary: "network-ws-out",
        }),
        expect.objectContaining({
          type: "ws",
          phase: "message",
          direction: "in",
          summary: expect.stringContaining("network-ws-in"),
        }),
        expect.objectContaining({
          type: "sse",
          phase: "message",
          summary: expect.stringContaining("network-sse-message"),
        }),
        expect.objectContaining({ type: "click" }),
        expect.objectContaining({
          type: "dom",
          summary: expect.stringContaining("network-dom-result"),
        }),
      ]),
    );
    const nativeHttpRequest = result.nativeHttp?.entries.find(
      (entry) =>
        entry.phase === "request" && entry.url.includes("network-data") && entry.method === "POST",
    );
    expect(nativeHttpRequest).toMatchObject({
      method: "POST",
    });
    expect(
      Object.entries(nativeHttpRequest?.headers ?? {}).find(
        ([name]) => name.toLowerCase() === "authorization",
      )?.[1],
    ).toBe("[redacted]");
    expect(nativeHttpRequest?.summary).toContain('"password":"[redacted]"');
    expect(observation).not.toMatch(
      /fixture-(?:query|header|body|response|ws|sse|incomplete)-secret/,
    );
    // The dev build registers MAIN-world scripts through WXT's runtime loader;
    // the CSP-blocked inline-script fixture above directly proves this hook ran
    // at document_start and observed parsing-time requests.
  } finally {
    delete providerServer.agentResponder;
  }
});

test("clears pre-boundary records and retains actual in-flight fetch/XHR completion without reissuing requests", async ({
  extension,
  providerServer,
}) => {
  const marker = crypto.randomUUID();
  const fetchMarker = `${marker}-fetch`;
  const xhrMarker = `${marker}-xhr`;
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (!prompt.startsWith("NETWORK_BARRIER_")) return undefined;
    const currentUserIndex = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    const currentTool = messages
      .slice(currentUserIndex + 1)
      .some((message) => message.role === "tool");
    if (currentTool) return { content: "Network barrier tool completed" };
    return {
      name: "network_log",
      args: prompt === "NETWORK_BARRIER_CLEAR" ? { clear: true } : { limit: 100 },
    };
  };
  const execute = async (prompt: string) => {
    const before = new Set((await extension.toolCalls("network_log")).map(({ id }) => id));
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect
      .poll(
        async () =>
          (await extension.toolCalls("network_log")).find((call) => !before.has(call.id))?.status,
      )
      .toBe("committed");
    await expect
      .poll(async () => (await extension.runStatuses()).every((status) => status === "completed"))
      .toBe(true);
    const call = (await extension.toolCalls("network_log")).find((call) => !before.has(call.id));
    if (!call?.observation)
      throw new Error("Network barrier did not return its actual tool observation");
    return JSON.parse(call.observation) as {
      cleared?: number;
      entries?: Array<{ type: string; phase?: string; url?: string; summary?: string }>;
    };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page.evaluate(
      ({ fetchMarker, xhrMarker }) => {
        Reflect.set(window, "networkBarrierDone", { fetch: false, xhr: false });
        void fetch(`/network-barrier-hold/${fetchMarker}`)
          .then((response) => response.text())
          .then(() => {
            Reflect.get(window, "networkBarrierDone").fetch = true;
          });
        const xhr = new XMLHttpRequest();
        xhr.open("GET", `/network-barrier-hold/${xhrMarker}`);
        xhr.onload = () => {
          Reflect.get(window, "networkBarrierDone").xhr = true;
        };
        xhr.send();
      },
      { fetchMarker, xhrMarker },
    );
    await expect.poll(() => providerServer.barrierRequests.get(fetchMarker)).toBe(1);
    await expect.poll(() => providerServer.barrierRequests.get(xhrMarker)).toBe(1);
    const before = await execute("NETWORK_BARRIER_BEFORE");
    expect(before.entries).toContainEqual(
      expect.objectContaining({ phase: "request", url: expect.stringContaining(fetchMarker) }),
    );
    const lateMarker = `${marker}-late`;
    await extension.page.evaluate(async (lateMarker) => {
      const original = window.postMessage;
      const messages: Array<Parameters<typeof window.postMessage>> = [];
      Reflect.set(window, "networkBarrierDelayedCount", 0);
      window.postMessage = function (...args: Parameters<typeof window.postMessage>) {
        const message = args[0];
        if (
          message?.channel === "duoflow-page-observer.v1" &&
          message.direction === "observation" &&
          typeof message.entry?.url === "string" &&
          message.entry.url.includes(lateMarker)
        ) {
          messages.push(args);
          Reflect.set(window, "networkBarrierDelayedCount", messages.length);
          return;
        }
        return Reflect.apply(original, this, args);
      };
      Reflect.set(window, "releaseDelayedNetworkMessages", () => {
        window.postMessage = original;
        for (const args of messages) Reflect.apply(original, window, args);
        Reflect.deleteProperty(window, "releaseDelayedNetworkMessages");
      });
      await fetch(`/network-data?marker=${lateMarker}`).then((response) => response.text());
    }, lateMarker);
    await expect
      .poll(() => extension.page.evaluate(() => Reflect.get(window, "networkBarrierDelayedCount")))
      .toBe(2);
    const cleared = await execute("NETWORK_BARRIER_CLEAR");
    expect(cleared.cleared).toBeGreaterThan(0);
    await extension.page.evaluate(() => Reflect.get(window, "releaseDelayedNetworkMessages")());
    const empty = await execute("NETWORK_BARRIER_EMPTY");
    expect(empty.entries?.some(({ url }) => url?.includes(marker))).toBe(false);
    providerServer.releaseBarrier(fetchMarker);
    providerServer.releaseBarrier(xhrMarker);
    await expect
      .poll(() => extension.page.evaluate(() => Reflect.get(window, "networkBarrierDone")))
      .toMatchObject({ fetch: true, xhr: true });
    const after = await execute("NETWORK_BARRIER_AFTER");
    expect(after.entries).toContainEqual(
      expect.objectContaining({
        phase: "response",
        url: expect.stringContaining(fetchMarker),
        summary: `barrier-response-${fetchMarker}`,
      }),
    );
    expect(after.entries).toContainEqual(
      expect.objectContaining({
        type: "xhr",
        phase: "response",
        url: expect.stringContaining(xhrMarker),
        summary: `barrier-response-${xhrMarker}`,
      }),
    );
    expect(
      after.entries?.some(({ phase, url }) => phase === "request" && url?.includes(marker)),
    ).toBe(false);
    expect(providerServer.barrierRequests.get(fetchMarker)).toBe(1);
    expect(providerServer.barrierRequests.get(xhrMarker)).toBe(1);
    await extension.page.reload();
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const navigated = await execute("NETWORK_BARRIER_NAVIGATED");
    expect(navigated.entries?.some(({ url }) => url?.includes(marker))).toBe(false);
  } finally {
    delete providerServer.agentResponder;
  }
});

test("retains accessible click text and XHR status when the original binary body is unreadable", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "NETWORK_ACCESSIBLE_METADATA") return undefined;
    const user = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    return messages.slice(user + 1).some(({ role }) => role === "tool")
      ? { content: "Accessible network metadata completed" }
      : { name: "network_log", args: { limit: 100 } };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.evaluate(() => {
      const button = document.createElement("button");
      button.id = 'quoted"action';
      button.setAttribute("aria-label", "Accessible fixture action");
      document.body.append(button);
      const xhr = new XMLHttpRequest();
      xhr.open("GET", "/network-xhr-binary");
      xhr.responseType = "arraybuffer";
      xhr.onload = () => Reflect.set(window, "binaryFixtureBytes", xhr.response.byteLength);
      xhr.send();
    });
    await extension.page.getByRole("button", { name: "Accessible fixture action" }).click();
    await expect
      .poll(() => extension.page.evaluate(() => Reflect.get(window, "binaryFixtureBytes")))
      .toBe(4);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const before = new Set((await extension.toolCalls("network_log")).map(({ id }) => id));
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("NETWORK_ACCESSIBLE_METADATA");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect
      .poll(
        async () =>
          (await extension.toolCalls("network_log")).find((call) => !before.has(call.id))?.status,
      )
      .toBe("committed");
    const observation = (await extension.toolCalls("network_log")).find(
      (call) => !before.has(call.id),
    )?.observation;
    if (!observation) throw new Error("Network metadata observation missing");
    const entries = (
      JSON.parse(observation) as {
        entries: Array<{
          type: string;
          phase?: string;
          text?: string;
          selector?: string;
          url?: string;
          status?: number;
          contentType?: string;
          summary?: string;
        }>;
      }
    ).entries;
    const clicked = entries.find(
      (entry) => entry.type === "click" && entry.text === "Accessible fixture action",
    );
    expect(clicked).toBeDefined();
    if (!clicked?.selector) throw new Error("Accessible click selector missing");
    expect(
      await extension.page.evaluate(
        (selector) => document.querySelector(selector)?.id,
        clicked.selector,
      ),
    ).toBe('quoted"action');
    expect(entries).toContainEqual(
      expect.objectContaining({
        type: "xhr",
        phase: "response",
        url: expect.stringContaining("network-xhr-binary"),
        status: 206,
        contentType: "application/octet-stream",
      }),
    );
    expect(
      entries.find(
        (entry) =>
          entry.type === "xhr" &&
          entry.phase === "response" &&
          entry.url?.includes("network-xhr-binary"),
      )?.summary,
    ).toBeUndefined();
  } finally {
    delete providerServer.agentResponder;
  }
});

test("attributes WebSocket prototype and borrowed sends to the actual connection exactly once", async ({
  extension,
  providerServer,
}) => {
  const marker = crypto.randomUUID();
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "NETWORK_SOCKET_RECEIVER") return undefined;
    const user = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    return messages.slice(user + 1).some(({ role }) => role === "tool")
      ? { content: "Socket receiver verified" }
      : { name: "network_log", args: { type: "ws", limit: 100 } };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.evaluate(async (marker) => {
      const base = location.origin.replace("http", "ws");
      const first = new WebSocket(`${base}/network-socket?marker=${marker}-first`);
      const second = new WebSocket(`${base}/network-socket?marker=${marker}-second`);
      const ready = (socket: WebSocket) =>
        new Promise<void>((resolve, reject) => {
          socket.addEventListener("open", () => resolve(), { once: true });
          socket.addEventListener("error", () => reject(new Error("Fixture socket failed")), {
            once: true,
          });
        });
      try {
        await Promise.all([ready(first), ready(second)]);
        WebSocket.prototype.send.call(first, `prototype-${marker}`);
        first.send.call(second, `borrowed-${marker}`);
      } finally {
        first.close();
        second.close();
      }
    }, marker);
    await expect
      .poll(() =>
        providerServer.observedSocketSends.filter(({ marker: connection }) =>
          connection?.includes(marker),
        ),
      )
      .toEqual([
        { marker: `${marker}-first`, body: `prototype-${marker}` },
        { marker: `${marker}-second`, body: `borrowed-${marker}` },
      ]);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const previous = new Set((await extension.toolCalls("network_log")).map(({ id }) => id));
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("NETWORK_SOCKET_RECEIVER");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect
      .poll(
        async () =>
          (await extension.toolCalls("network_log")).find((call) => !previous.has(call.id))?.status,
      )
      .toBe("committed");
    const observation = (await extension.toolCalls("network_log")).find(
      (call) => !previous.has(call.id),
    )?.observation;
    if (!observation) throw new Error("Socket observation missing");
    const entries = (
      JSON.parse(observation) as {
        entries: Array<{ type: string; direction?: string; summary?: string; url: string }>;
      }
    ).entries.filter(({ direction, summary }) => direction === "out" && summary?.includes(marker));
    expect(entries).toHaveLength(2);
    expect(entries).toContainEqual(
      expect.objectContaining({
        summary: `prototype-${marker}`,
        url: expect.stringContaining(`${marker}-first`),
      }),
    );
    expect(entries).toContainEqual(
      expect.objectContaining({
        summary: `borrowed-${marker}`,
        url: expect.stringContaining(`${marker}-second`),
      }),
    );
  } finally {
    delete providerServer.agentResponder;
  }
});

test("records visible DOM text and unambiguous selectors despite repeated page markers", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "NETWORK_VISIBLE_TARGET" && prompt !== "NETWORK_VISIBLE_TARGET_CLEAR")
      return undefined;
    const user = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    return messages.slice(user + 1).some(({ role }) => role === "tool")
      ? { content: "Visible target verified" }
      : {
          name: "network_log",
          args: prompt.endsWith("_CLEAR") ? { clear: true } : { limit: 100 },
        };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await clearNetwork(extension, "NETWORK_VISIBLE_TARGET_CLEAR");
    await extension.page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` }).click();
    await extension.page.evaluate(() => {
      const section = document.createElement("section");
      section.id = "duplicate-marker-fixture";
      section.innerHTML =
        '<button id="first-fixture" data-testid="shared-fixture">First fixture</button><button id="second-fixture" data-testid="shared-fixture">Visible target fixture<span hidden>Hidden target fixture</span></button>';
      document.body.append(section);
    });
    await extension.page
      .getByRole("button", { name: "Visible target fixture", exact: true })
      .click();
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const previous = new Set((await extension.toolCalls("network_log")).map(({ id }) => id));
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("NETWORK_VISIBLE_TARGET");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect
      .poll(
        async () =>
          (await extension.toolCalls("network_log")).find((call) => !previous.has(call.id))?.status,
      )
      .toBe("committed");
    const observation = (await extension.toolCalls("network_log")).find(
      (call) => !previous.has(call.id),
    )?.observation;
    if (!observation) throw new Error("Visible target observation missing");
    const entries = (
      JSON.parse(observation) as {
        entries: Array<{ type: string; text?: string; selector?: string; summary?: string }>;
      }
    ).entries;
    const click = entries.find(
      (entry) => entry.type === "click" && entry.text === "Visible target fixture",
    );
    if (!click?.selector) throw new Error("Visible target click missing");
    expect(
      await extension.page.evaluate(
        (selector) => ({
          count: document.querySelectorAll(selector).length,
          id: document.querySelector(selector)?.id,
        }),
        click.selector,
      ),
    ).toEqual({ count: 1, id: "second-fixture" });
    const dom = entries.filter(
      (entry) => entry.type === "dom" && entry.summary?.includes("Visible target fixture"),
    );
    expect(dom.length).toBeGreaterThan(0);
    expect(JSON.stringify([click, ...dom])).not.toContain("Hidden target fixture");
  } finally {
    delete providerServer.agentResponder;
  }
});

for (const apiDescriptor of ["data", "accessor"] as const) {
  test(`captures actual fetch when the original page API is writable but non-configurable (${apiDescriptor})`, async ({
    extension,
    providerServer,
  }) => {
    const marker = crypto.randomUUID();
    providerServer.agentResponder = ({ prompt, messages }) => {
      if (prompt !== "NETWORK_LOCKED_FETCH") return undefined;
      const user = messages.findLastIndex(
        (message) => message.role === "user" && message.content === prompt,
      );
      return messages.slice(user + 1).some(({ role }) => role === "tool")
        ? { content: "Locked fetch verified" }
        : { name: "network_log", args: { type: "fetch", limit: 100 } };
    };
    try {
      await extension.configureProvider(providerServer.primaryUrl);
      await extension.context.addInitScript((apiDescriptor) => {
        Reflect.set(
          window,
          "fetchBeforeLockedFixture",
          Function.prototype.toString.call(window.fetch),
        );
        let fetchValue = window.fetch;
        Object.defineProperty(
          window,
          "fetch",
          apiDescriptor === "accessor"
            ? {
                configurable: false,
                get() {
                  return fetchValue;
                },
                set(value: typeof window.fetch) {
                  fetchValue = value;
                },
              }
            : { configurable: false, writable: true, value: fetchValue },
        );
      }, apiDescriptor);
      await extension.page.reload();
      expect(
        await extension.page.evaluate(() => Reflect.get(window, "fetchBeforeLockedFixture")),
      ).toContain("[native code]");
      await extension.page.evaluate(async (marker) => {
        const response = await fetch(`/network-data?marker=${marker}`);
        Reflect.set(window, "lockedFixtureResponse", await response.text());
      }, marker);
      expect(
        await extension.page.evaluate(() => Reflect.get(window, "lockedFixtureResponse")),
      ).toContain("network-fixture-response");
      expect(
        await extension.page.evaluate(() => Object.getOwnPropertyDescriptor(window, "fetch")),
      ).toMatchObject({
        configurable: false,
        ...(apiDescriptor === "data" ? { writable: true } : {}),
      });
      await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
      const previous = new Set((await extension.toolCalls("network_log")).map(({ id }) => id));
      await extension.page
        .getByRole("combobox", { name: "给 Agent 的指令" })
        .fill("NETWORK_LOCKED_FETCH");
      await extension.page.getByRole("button", { name: "发送指令" }).click();
      await expect
        .poll(
          async () =>
            (await extension.toolCalls("network_log")).find((call) => !previous.has(call.id))
              ?.status,
        )
        .toBe("committed");
      const observation = (await extension.toolCalls("network_log")).find(
        (call) => !previous.has(call.id),
      )?.observation;
      if (!observation) throw new Error("Locked fetch observation missing");
      const entries = (
        JSON.parse(observation) as {
          entries: Array<{ type: string; phase?: string; url?: string }>;
        }
      ).entries;
      for (const phase of ["request", "response"])
        expect(
          entries.filter(
            (entry) =>
              entry.type === "fetch" && entry.phase === phase && entry.url?.includes(marker),
          ),
        ).toHaveLength(1);
      expect(providerServer.networkDataRequests.get(marker)).toBe(1);
    } finally {
      delete providerServer.agentResponder;
    }
  });
}

test("keeps real page responses usable when diagnostic headers, clone or sampling fail", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "NETWORK_DIAGNOSTIC_FAILURE") return undefined;
    return messages.some(({ role }) => role === "tool")
      ? { content: "Diagnostic failure verified" }
      : { name: "network_log", args: { type: "fetch", limit: 100 } };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.context.addInitScript(() => {
      const original = window.fetch;
      window.fetch = async function (...args) {
        const response = await Reflect.apply(original, this, args);
        const mode = new URL(String(args[0]), location.href).searchParams.get("diagnostic");
        if (mode === "headers-property")
          Object.defineProperty(response, "headers", {
            get() {
              throw Error("fixture headers unavailable");
            },
          });
        else if (mode === "content-type" || mode === "content-length") {
          const originalGet = response.headers.get.bind(response.headers);
          response.headers.get = (name) => {
            if (name === mode) throw Error("fixture header unavailable");
            return originalGet(name);
          };
        } else if (mode === "clone")
          response.clone = () => {
            throw Error("fixture clone unavailable");
          };
        else if (mode === "body-read")
          response.clone = () =>
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(Error("fixture sample unavailable"));
                },
              }),
            );
        return response;
      };
    });
    await extension.page.reload();
    const marker = crypto.randomUUID();
    const modes = [
      "headers-property",
      "content-type",
      "content-length",
      "clone",
      "body-read",
      "no-body",
    ];
    const results = await extension.page.evaluate(
      async ({ marker, modes }) => {
        const results = [];
        for (const mode of modes) {
          const response = await fetch(
            `/${mode === "no-body" ? "network-no-body" : "network-data"}?marker=${marker}-${mode}&diagnostic=${mode}`,
          );
          results.push({ mode, status: response.status, text: await response.text() });
        }
        return results;
      },
      { marker, modes },
    );
    for (const result of results) {
      expect(result.status).toBe(result.mode === "no-body" ? 204 : 200);
      if (result.mode === "no-body") expect(result.text).toBe("");
      else expect(result.text).toContain("network-fixture-response");
    }
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const observation = await readNetwork(extension, "NETWORK_DIAGNOSTIC_FAILURE");
    const entries = (
      JSON.parse(observation) as {
        entries: Array<{
          phase?: string;
          url?: string;
          summary?: string;
          status?: number;
          note?: string;
        }>;
      }
    ).entries;
    for (const mode of modes) {
      const matching = entries.filter(({ url }) => url?.includes(`${marker}-${mode}`));
      expect(matching.filter(({ phase }) => phase === "request")).toHaveLength(1);
      expect(matching.filter(({ phase }) => phase === "response")).toHaveLength(1);
      const response = matching.find(({ phase }) => phase === "response");
      // Captured intrinsics bypass page-defined diagnostic accessors/methods.
      if (mode === "no-body") expect(response?.summary).toBe("");
      else expect(response?.summary).toContain("network-fixture-response");
      expect(providerServer.networkDataRequests.get(`${marker}-${mode}`)).toBe(1);
    }
  } finally {
    delete providerServer.agentResponder;
  }
});

for (const failureKind of ["setter", "getter", "reentrant-setter"] as const) {
  test(`recovers an initially rejected XHR slot on readiness without stacking successful fetch hooks (${failureKind})`, async ({
    extension,
    providerServer,
  }) => {
    providerServer.agentResponder = ({ prompt, messages }) => {
      if (prompt !== "NETWORK_RETRY_READY") return undefined;
      return messages.some(({ role }) => role === "tool")
        ? { content: "Retry verified" }
        : { name: "network_log", args: { limit: 100 } };
    };
    try {
      await extension.configureProvider(providerServer.primaryUrl);
      await extension.context.addInitScript((failureKind) => {
        const state = {
          reject: true,
          accepted: 0,
          failed: 0,
          originalNative: Function.prototype.toString
            .call(XMLHttpRequest.prototype.send)
            .includes("[native code]"),
        };
        Reflect.set(window, "networkRetryFixture", state);
        const original = XMLHttpRequest.prototype.send;
        let current = original;
        Object.defineProperty(XMLHttpRequest.prototype, "send", {
          configurable: true,
          get() {
            if (state.reject && failureKind === "getter") {
              state.failed++;
              throw Error("fixture temporary XHR getter failure");
            }
            return current;
          },
          set(value: typeof original) {
            if (value !== original && state.reject && failureKind !== "getter") {
              state.failed++;
              throw Error("fixture temporary XHR install rejection");
            }
            if (value !== original) {
              state.accepted++;
              if (failureKind === "reentrant-setter" && state.accepted <= 4)
                window.dispatchEvent(
                  new MessageEvent("message", {
                    source: window,
                    origin: location.origin,
                    data: { channel: "duoflow-page-observer.v1", direction: "ready" },
                  }),
                );
            }
            current = value;
          },
        });
      }, failureKind);
      await extension.page.reload();
      await expect
        .poll(() =>
          extension.page.evaluate(() => Reflect.get(window, "networkRetryFixture").failed),
        )
        .toBeGreaterThan(0);
      const marker = crypto.randomUUID();
      await extension.page.evaluate(() => {
        Reflect.get(window, "networkRetryFixture").reject = false;
        window.postMessage({ channel: "duoflow-page-observer.v1", direction: "ready" }, "*");
      });
      await expect
        .poll(() =>
          extension.page.evaluate(() => Reflect.get(window, "networkRetryFixture").accepted),
        )
        .toBe(1);
      await extension.page.evaluate(async (marker) => {
        window.postMessage({ channel: "duoflow-page-observer.v1", direction: "ready" }, "*");
        await (await fetch(`/network-data?marker=${marker}-fetch`)).text();
        await new Promise<void>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("GET", `/network-data?marker=${marker}-xhr`);
          xhr.onload = () => {
            if (xhr.responseText.includes("network-fixture-response")) resolve();
            else reject(Error("fixture original XHR response missing"));
          };
          xhr.onerror = () => reject(Error("fixture XHR failed"));
          xhr.send();
        });
      }, marker);
      expect(
        await extension.page.evaluate(() => Reflect.get(window, "networkRetryFixture")),
      ).toMatchObject({ originalNative: true, accepted: 1 });
      await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
      const observation = await readNetwork(extension, "NETWORK_RETRY_READY");
      const entries = (
        JSON.parse(observation) as {
          entries: Array<{ type?: string; phase?: string; url?: string }>;
        }
      ).entries;
      for (const type of ["fetch", "xhr"]) {
        for (const phase of ["request", "response"])
          expect(
            entries.filter(
              (entry) =>
                entry.type === type &&
                entry.phase === phase &&
                entry.url?.includes(`${marker}-${type}`),
            ),
          ).toHaveLength(1);
        expect(providerServer.networkDataRequests.get(`${marker}-${type}`)).toBe(1);
      }
    } finally {
      delete providerServer.agentResponder;
    }
  });
}

test("rejects same-origin iframe diagnostic messages while retaining the top document record", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "NETWORK_IFRAME_BOUNDARY") return undefined;
    return messages.some(({ role }) => role === "tool")
      ? { content: "Iframe source verified" }
      : { name: "network_log", args: { limit: 100 } };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    const marker = crypto.randomUUID();
    await extension.page.evaluate(async () => {
      const frame = document.createElement("iframe");
      frame.name = "network-source-boundary-fixture";
      frame.src = "/basic";
      await new Promise<void>((resolve) => {
        frame.onload = () => resolve();
        document.body.append(frame);
      });
    });
    const frame = extension.page.frame({ name: "network-source-boundary-fixture" });
    if (!frame) throw Error("fixture iframe missing");
    await frame.evaluate((marker) => {
      window.parent.postMessage(
        {
          channel: "duoflow-page-observer.v1",
          direction: "observation",
          sequence: 999,
          entry: {
            type: "fetch",
            phase: "request",
            url: `/iframe-forged-${marker}`,
            timestamp: Date.now(),
          },
        },
        "*",
      );
    }, marker);
    await extension.page.evaluate(async (marker) => {
      await (await fetch(`/network-data?marker=${marker}-top`)).text();
    }, marker);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const observation = await readNetwork(extension, "NETWORK_IFRAME_BOUNDARY");
    expect(observation).not.toContain(`/iframe-forged-${marker}`);
    expect(observation).toContain(`${marker}-top`);
    expect(providerServer.networkDataRequests.get(`${marker}-top`)).toBe(1);
  } finally {
    delete providerServer.agentResponder;
  }
});

test("excludes real editable contents and owned pointer controls while retaining public DOM structure", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt === "POINTER_PRIVACY") return { hold: true, progress: "Reading" };
    if (prompt !== "NETWORK_EDITABLE_PRIVACY" && prompt !== "NETWORK_EDITABLE_PRIVACY_CLEAR")
      return undefined;
    const user = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    return messages.slice(user + 1).some(({ role }) => role === "tool")
      ? { content: "Editable diagnostics verified" }
      : {
          name: "network_log",
          args: prompt.endsWith("_CLEAR") ? { clear: true } : { limit: 100 },
        };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    // The initial fixture tab can load before the optional document_start hook registers.
    const worker = await extension.worker();
    await expect
      .poll(() =>
        worker.evaluate(async () =>
          (await chrome.scripting.getRegisteredContentScripts()).some(
            (script) => script.id === "duoflow-network-capture",
          ),
        ),
      )
      .toBe(true);
    await extension.page.reload();
    const panel = await extension.openExtensionPage("sidepanel.html");
    const submit = async (prompt: string) => {
      const input = panel.locator("textarea[role=combobox]").first();
      await input.fill(prompt);
      await input.press("Enter");
    };
    await submit("NETWORK_EDITABLE_PRIVACY_CLEAR");
    await expect.poll(() => extension.runStatuses(), { timeout: 25000 }).toContain("completed");
    await submit("POINTER_PRIVACY");
    await expect.poll(() => extension.runStatuses()).toContain("waiting_model");
    const pointerWorker = await extension.worker();
    const pointerTabId = await pointerWorker.evaluate(
      async ({ url }) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
      { url: extension.page.url() },
    );
    if (pointerTabId === undefined) throw Error("Missing tab for pointer privacy check");
    const pointerDoc = (await pointerWorker.evaluate(
      async ({ targetTabId }) =>
        chrome.tabs.sendMessage(
          targetTabId,
          {
            version: 1,
            id: `request_${crypto.randomUUID()}`,
            method: "document.identity",
            params: {},
          },
          { frameId: 0 },
        ),
      { targetTabId: pointerTabId },
    )) as { value?: { documentId?: string } };
    await pointerWorker.evaluate(
      async ({ targetTabId, documentId }) =>
        chrome.tabs.sendMessage(
          targetTabId,
          {
            version: 1,
            id: `request_${crypto.randomUUID()}`,
            method: "page.execute",
            params: {
              documentId,
              command: { type: "pointerCue", x: 300, y: 260, action: "点击", effect: "click" },
            },
          },
          { frameId: 0 },
        ),
      { targetTabId: pointerTabId, documentId: pointerDoc.value?.documentId },
    );
    const pointer = extension.page.locator("#webassist-agent-pointer");
    await expect(pointer).toHaveClass(/is-visible/);
    await extension.page.evaluate(() => {
      const article = document.createElement("article");
      article.setAttribute("aria-label", "Public card label");
      const editable = document.createElement("div");
      editable.setAttribute("contenteditable", "true");
      editable.setAttribute("role", "textbox");
      editable.setAttribute("aria-label", "Public editor label");
      editable.textContent = "fixture-private-initial-content";
      article.append(editable);
      document.body.append(article);
    });
    await extension.page
      .getByRole("textbox", { name: "Public editor label" })
      .fill("fixture-private-live-edited-content");
    await extension.page.getByRole("textbox", { name: "Public editor label" }).click();
    const arrow = await pointer.locator(".wa-agent-operation-pointer__icon").boundingBox();
    if (!arrow) throw Error("Missing operation pointer");
    await extension.page.mouse.move(arrow.x + 20, arrow.y + 22);
    await pointer.getByRole("button", { name: "隐藏 Agent 操作指针" }).click();
    const marker = crypto.randomUUID();
    await extension.page.evaluate(async (marker) => {
      const publicNode = document.createElement("p");
      publicNode.textContent = "network-public-after-edit";
      document.body.append(publicNode);
      await (await fetch(`/network-data?marker=${marker}`)).text();
    }, marker);
    await expect(pointer).toHaveCount(0);
    await panel.getByRole("button", { name: "停止任务", exact: true }).click();
    await panel.getByRole("button", { name: "确认停止", exact: true }).click();
    await expect.poll(() => extension.runStatuses()).toContain("aborted");
    await submit("NETWORK_EDITABLE_PRIVACY");
    const read = async () =>
      (await extension.toolCalls("network_log")).find((call) =>
        call.observation?.includes("network-fixture-response"),
      )?.observation ?? "";
    await expect.poll(read).toContain("network-fixture-response");
    const observation = await read();
    expect(observation).not.toContain("fixture-private-");
    expect(observation).toContain("Public card label");
    expect(observation).toContain("Public editor label");
    expect(observation).toContain("network-public-after-edit");
    const entries = (
      JSON.parse(observation) as { entries: Array<{ type?: string; selector?: string }> }
    ).entries;
    expect(
      entries.filter(
        ({ type, selector }) => type === "click" && selector?.includes("webassist-agent-pointer"),
      ),
    ).toHaveLength(0);
    expect(providerServer.networkDataRequests.get(marker)).toBe(1);
  } finally {
    delete providerServer.agentResponder;
  }
});
