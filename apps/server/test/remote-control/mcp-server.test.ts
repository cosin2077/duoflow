import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DUOFLOW_MCP_TOOLS, handleJsonRpcMessage } from "../../src/mcp.js";

describe("duoflow-mcp stdio server", () => {
  const config = {
    baseUrl: "http://127.0.0.1:8787/duoflow/api",
    token: "test-token",
    takeoverUrl: "http://127.0.0.1:6080/vnc.html",
  };

  it("advertises protocol capabilities and all tools", async () => {
    const init = await handleJsonRpcMessage(
      { jsonrpc: "2.0", id: 1, method: "initialize" },
      config,
    );
    assert.ok(init);
    assert.equal(init.id, 1);
    assert.equal((init.result as Record<string, unknown>).protocolVersion, "2024-11-05");

    const listed = await handleJsonRpcMessage(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      config,
    );
    assert.ok(listed);
    const tools = (listed.result as { tools: unknown[] }).tools;
    assert.equal(tools.length, DUOFLOW_MCP_TOOLS.length);
  });

  it("lists clients and attaches takeoverUrl", async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      assert.equal(String(input), "http://127.0.0.1:8787/duoflow/api/remote-control/clients");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("Authorization"), "Bearer test-token");
      return new Response(JSON.stringify({ clients: [{ clientId: "c1", tabs: [] }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const reply = await handleJsonRpcMessage(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "duoflow_list_clients", arguments: {} },
      },
      config,
      mockFetch,
    );
    assert.ok(reply);
    const content = (reply.result as { content: Array<{ text: string }> }).content[0]?.text ?? "";
    const parsed = JSON.parse(content) as Record<string, unknown>;
    assert.equal(parsed.takeoverUrl, "http://127.0.0.1:6080/vnc.html");
    assert.equal((parsed.clients as unknown[]).length, 1);
  });

  it("dispatches agent.run and resolves from SSE stream", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/remote-control/tasks")) {
        return new Response(JSON.stringify({ task: { taskId: "t-123", status: "queued" } }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/remote-control/tasks/t-123/stream")) {
        const sse = [
          'event: delta\ndata: {"type":"text","text":"working..."}\n\n',
          'event: task\ndata: {"task":{"taskId":"t-123","status":"completed","result":{"text":"done"}}}\n\n',
        ].join("");
        return new Response(sse, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const reply = await handleJsonRpcMessage(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "duoflow_run_task",
          arguments: { clientId: "c1", tabId: "42", text: "Check timeline" },
        },
      },
      config,
      mockFetch,
    );
    assert.ok(reply);
    const content = (reply.result as { content: Array<{ text: string }> }).content[0]?.text ?? "";
    const parsed = JSON.parse(content) as {
      taskId: string;
      status: string;
      result: { text: string };
    };
    assert.equal(parsed.taskId, "t-123");
    assert.equal(parsed.status, "completed");
    assert.equal(parsed.result.text, "done");
  });

  it("returns takeover info without hitting network", async () => {
    const reply = await handleJsonRpcMessage(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "duoflow_get_takeover_info",
          arguments: { reason: "Please complete X 2FA login" },
        },
      },
      config,
    );
    assert.ok(reply);
    const content = (reply.result as { content: Array<{ text: string }> }).content[0]?.text ?? "";
    const parsed = JSON.parse(content) as { takeoverUrl: string; reason: string };
    assert.equal(parsed.takeoverUrl, "http://127.0.0.1:6080/vnc.html");
    assert.equal(parsed.reason, "Please complete X 2FA login");
  });

  it("calls Fast Path tab content, screenshot, and close endpoints", async () => {
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/tabs/42/content")) {
        return new Response(
          JSON.stringify({ ok: true, tabId: "42", items: [{ text: "hello" }], text: "" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/tabs/42/screenshot")) {
        return new Response(
          JSON.stringify({
            ok: true,
            tabId: "42",
            format: "jpeg",
            dataUrl: "data:image/jpeg;base64,AA==",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/tabs/42")) {
        return new Response(JSON.stringify({ ok: true, closed: true, tabId: "42" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const r1 = await handleJsonRpcMessage(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "duoflow_read_tab_content",
          arguments: { clientId: "c1", tabId: "42", selector: 'article[data-testid="tweet"]' },
        },
      },
      config,
      mockFetch,
    );
    assert.ok(r1);
    const r2 = await handleJsonRpcMessage(
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "duoflow_screenshot_tab", arguments: { clientId: "c1", tabId: "42" } },
      },
      config,
      mockFetch,
    );
    assert.ok(r2);
    const r3 = await handleJsonRpcMessage(
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "duoflow_close_tab", arguments: { clientId: "c1", tabId: "42" } },
      },
      config,
      mockFetch,
    );
    assert.ok(r3);
    assert.equal(calls.length, 3);
    assert.ok(calls[2]?.startsWith("DELETE "));
  });
});
