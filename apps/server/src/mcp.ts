#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { SERVER_VERSION } from "./version.js";

export interface DuoFlowMcpConfig {
  baseUrl: string;
  token: string;
  takeoverUrl?: string;
  sessionKey?: string;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const MCP_PROTOCOL_VERSION = "2024-11-05";

export const DUOFLOW_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "duoflow_list_clients",
    description:
      "List online DuoFlow Chrome browser nodes, their open tabs (tabId, url, title, activeConvId), and the human takeover URL if configured.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_run_task",
    description:
      "Dispatch an agent.run task to an existing tab in a live DuoFlow Chrome browser and wait via SSE until completion. Pass a stable sessionKey across steps of the same workflow to reuse one DuoFlow conversation across tabs (or ephemeral=true for one-off checks). Prefer Fast Path tools (duoflow_read_tab_content, duoflow_snapshot_tab, duoflow_screenshot_tab, duoflow_act_tab) for direct read/click ops without creating conversations.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: {
          type: "string",
          description: "Target browser clientId from duoflow_list_clients.",
        },
        tabId: { type: "string", description: "Target tabId (optional if host is provided)." },
        host: { type: "string", description: "Optional lowercase hostname match, e.g. x.com." },
        text: { type: "string", description: "Instruction for the DuoFlow browser agent." },
        conversationMode: {
          type: "string",
          enum: ["new", "last", "id", "session"],
          description:
            "Conversation binding mode. Defaults to 'session' when sessionKey is set, otherwise 'new'.",
        },
        conversationId: {
          type: "string",
          description: "Required when conversationMode is 'id'.",
        },
        sessionKey: {
          type: "string",
          description:
            "External workflow/session identifier (1-200 chars). Reuses the same client conversation across tabs and steps.",
        },
        ephemeral: {
          type: "boolean",
          description:
            "When true, hides a newly created remote conversation from the browser sidebar history.",
        },
        expiresInMs: {
          type: "integer",
          description: "Task timeout in milliseconds (default 300000).",
        },
      },
      required: ["clientId", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_open_and_run",
    description:
      "Open a fresh URL in a new tab on a DuoFlow Chrome browser node and run an agent instruction on it, waiting via SSE until completion. Pass sessionKey (or conversationMode='id' + conversationId) to continue an existing conversation on the newly opened tab instead of spawning a new one.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string", description: "Target browser clientId." },
        url: { type: "string", description: "HTTP(S) URL to open." },
        text: { type: "string", description: "Instruction to execute after the page loads." },
        conversationMode: {
          type: "string",
          enum: ["new", "id", "session"],
          description:
            "Optional conversation binding mode. Defaults to 'session' when sessionKey is set.",
        },
        conversationId: {
          type: "string",
          description: "Required when conversationMode is 'id'.",
        },
        sessionKey: {
          type: "string",
          description: "External session identifier to reuse one conversation across opened tabs.",
        },
        ephemeral: {
          type: "boolean",
          description: "When true, hides a newly created conversation from sidebar history.",
        },
        expiresInMs: {
          type: "integer",
          description: "Task timeout in milliseconds (default 300000).",
        },
      },
      required: ["clientId", "url", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_steer_task",
    description:
      "Inject mid-flight steering guidance into an already running conversation on a tab (agent.steer).",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        tabId: { type: "string" },
        text: { type: "string", description: "Steering message for the running agent." },
        conversationId: { type: "string" },
        sessionKey: { type: "string" },
      },
      required: ["clientId", "tabId", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_list_conversations",
    description: "List recent DuoFlow conversations stored on a browser client.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        limit: { type: "integer", description: "Max conversations to return (1-200, default 50)." },
      },
      required: ["clientId"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_read_conversation",
    description:
      "Read metadata and recent messages of a specific conversation on a browser client.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        convId: { type: "string" },
        limit: { type: "integer", description: "Max messages to return (1-500, default 100)." },
      },
      required: ["clientId", "convId"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_get_takeover_info",
    description:
      "Return the web-based Human Takeover URL (noVNC) for the managed Chrome browser node so a human can handle login, 2FA, CAPTCHA, or final review.",
    inputSchema: {
      type: "object",
      properties: {
        reason: {
          type: "string",
          description: "Optional short reason explaining why human intervention is needed.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_open_tab",
    description: "Fast Path: open a new HTTP(S) tab directly without invoking the extension LLM.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        url: { type: "string" },
        active: { type: "boolean" },
      },
      required: ["clientId", "url"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_close_tab",
    description: "Fast Path: close a browser tab directly to free memory.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        tabId: { type: "string" },
        force: { type: "boolean" },
      },
      required: ["clientId", "tabId"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_navigate_tab",
    description:
      "Fast Path: navigate an existing idle tab to a new HTTP(S) URL, optionally waiting for domcontentloaded/load without invoking the extension LLM.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        tabId: { type: "string" },
        url: { type: "string" },
        waitUntil: { type: "string", enum: ["none", "domcontentloaded", "load"] },
        timeoutMs: { type: "integer" },
      },
      required: ["clientId", "tabId", "url"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_screenshot_tab",
    description: "Fast Path: capture a live screenshot (dataUrl) of a browser tab in <1s.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        tabId: { type: "string" },
        format: { type: "string", enum: ["jpeg", "png"] },
        quality: { type: "integer" },
      },
      required: ["clientId", "tabId"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_read_tab_content",
    description:
      "Fast Path: extract page text, CSS-selector items, or clean readable Markdown (mode='readable') in <1s without invoking the extension LLM.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        tabId: { type: "string" },
        mode: {
          type: "string",
          enum: ["text", "readable"],
          description: "text (default) or readable (clean article/page Markdown extraction).",
        },
        scope: {
          type: "string",
          enum: ["article", "page", "selection", "selector", "element"],
          description: "Used when mode='readable'. Defaults to 'article'.",
        },
        selector: {
          type: "string",
          description: 'Optional CSS selector, e.g. article[data-testid="tweet"].',
        },
        index: {
          type: "integer",
          description: "Optional snapshot element index (for mode='readable', scope='element').",
        },
        revision: { type: "integer" },
        maxItems: { type: "integer" },
        maxChars: { type: "integer" },
        includeLinks: { type: "boolean" },
        includeAria: { type: "boolean" },
        scrollBy: { type: "number" },
      },
      required: ["clientId", "tabId"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_snapshot_tab",
    description:
      "Fast Path (Recommended before acting): capture a structured DOM snapshot with interactive element indices (index + revision), outline, and alerts in <200ms without invoking the extension LLM.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        tabId: { type: "string" },
        viewportOnly: { type: "boolean" },
        selector: { type: "string" },
        maxNodes: { type: "integer" },
        includeOutline: { type: "boolean" },
      },
      required: ["clientId", "tabId"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_act_tab",
    description:
      "Fast Path: perform a direct atomic browser action (click, clickAt, input, pressKey, selectOption, check, hover, hoverAt, scroll) using snapshot index/revision without invoking the extension LLM. Prefer this over duoflow_run_task for deterministic UI steps.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        tabId: { type: "string" },
        action: {
          type: "string",
          enum: [
            "click",
            "clickAt",
            "input",
            "pressKey",
            "selectOption",
            "check",
            "hover",
            "hoverAt",
            "scroll",
          ],
        },
        index: { type: "integer" },
        revision: { type: "integer" },
        value: { type: "string" },
        mode: { type: "string", enum: ["replace", "append"] },
        key: { type: "string" },
        values: { type: "array", items: { type: "string" } },
        checked: { type: "boolean" },
        button: { type: "string", enum: ["left", "right", "middle"] },
        clickCount: { type: "integer" },
        modifiers: {
          type: "array",
          items: { type: "string", enum: ["shift", "ctrl", "alt", "meta"] },
        },
        direction: { type: "string", enum: ["up", "down", "left", "right", "top", "bottom"] },
        x: { type: "number" },
        y: { type: "number" },
        space: { type: "string", enum: ["viewport", "document", "element", "normalized"] },
        originX: { type: "number" },
        originY: { type: "number" },
        allowCommit: {
          type: "boolean",
          description:
            "Set true to explicitly authorize submit/send/delete commit actions (default false).",
        },
      },
      required: ["clientId", "tabId", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_batch_tab",
    description:
      "Fast Path: execute 1-16 page actions (input, select, check, click, pressKey, hover, scroll, wait, waitFor, waitNetwork) in a single round-trip without invoking the extension LLM.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        tabId: { type: "string" },
        revision: { type: "integer" },
        steps: {
          type: "array",
          items: { type: "object" },
          description:
            "Ordered list of 1-16 batch steps (e.g. { action: 'input', idx: 3, text: 'hello' }).",
        },
        onError: { type: "string", enum: ["abort", "skip"] },
        stopOnUrlChange: { type: "boolean" },
        settleMs: { type: "integer" },
        allowCommit: { type: "boolean" },
      },
      required: ["clientId", "tabId", "steps"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_wait_tab",
    description:
      "Fast Path: wait deterministically for a CSS selector state, page text, textGone, URL substring, page load, or fixed delay without polling from the caller.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        tabId: { type: "string" },
        selector: { type: "string" },
        state: { type: "string", enum: ["present", "visible", "hidden", "gone", "clickable"] },
        text: { type: "string" },
        textGone: { type: "string" },
        urlIncludes: { type: "string" },
        load: { type: "string", enum: ["domcontentloaded", "load"] },
        ms: { type: "integer" },
        timeoutMs: { type: "integer" },
        pollMs: { type: "integer" },
      },
      required: ["clientId", "tabId"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_control_tab",
    description:
      "Fast Path: control tab history and focus (back, forward, reload, activate) with optional waitUntil.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        tabId: { type: "string" },
        action: { type: "string", enum: ["back", "forward", "reload", "activate"] },
        bypassCache: { type: "boolean" },
        waitUntil: { type: "string", enum: ["none", "domcontentloaded", "load"] },
        timeoutMs: { type: "integer" },
      },
      required: ["clientId", "tabId", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_inspect_tab",
    description:
      "Fast Path: inspect observed page network requests (kind='network') or captured console logs (kind='console') directly without invoking the extension LLM.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        tabId: { type: "string" },
        kind: { type: "string", enum: ["network", "console"] },
        action: { type: "string", enum: ["snapshot", "inspect", "clear"] },
        entryType: {
          type: "string",
          enum: ["resource", "fetch", "xhr", "ws", "sse", "click", "dom"],
        },
        urlIncludes: { type: "string" },
        method: { type: "string" },
        statusRange: { type: "string", enum: ["2xx", "3xx", "4xx", "5xx", "4xx-5xx"] },
        sinceMs: { type: "integer" },
        hasJsonBody: { type: "boolean" },
        networkId: { type: "string" },
        jsonPath: { type: "string" },
        fields: { type: "array", items: { type: "string" } },
        sampleLimit: { type: "integer" },
        includeFullProjected: { type: "boolean" },
        level: { type: "string", enum: ["all", "error", "warn", "info", "log"] },
        limit: { type: "integer" },
        clear: { type: "boolean" },
      },
      required: ["clientId", "tabId", "kind"],
      additionalProperties: false,
    },
  },
  {
    name: "duoflow_eval_tab",
    description:
      "Fast Path: evaluate a JS expression inside a tab (requires enhancedControl permission) and return its JSON value.",
    inputSchema: {
      type: "object",
      properties: {
        clientId: { type: "string" },
        tabId: { type: "string" },
        expression: { type: "string" },
      },
      required: ["clientId", "tabId", "expression"],
      additionalProperties: false,
    },
  },
];

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/u, "");
}

async function apiJson(
  config: DuoFlowMcpConfig,
  path: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const url = `${trimTrailingSlash(config.baseUrl)}${path}`;
  const headers = new Headers(init.headers);
  if (config.token) headers.set("Authorization", `Bearer ${config.token}`);
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetchImpl(url, { ...init, headers });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    // keep raw text
  }
  if (!response.ok) {
    throw new Error(
      `DuoFlow Server ${response.status} on ${path}: ${
        typeof parsed === "string" ? parsed : JSON.stringify(parsed)
      }`,
    );
  }
  return parsed;
}

async function waitForTaskCompletion(
  config: DuoFlowMcpConfig,
  taskId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  const url = `${trimTrailingSlash(config.baseUrl)}/remote-control/tasks/${encodeURIComponent(taskId)}/stream`;
  const headers: Record<string, string> = { Accept: "text/event-stream" };
  if (config.token) headers.Authorization = `Bearer ${config.token}`;

  const response = await fetchImpl(url, { headers });
  if (!response.ok || !response.body) {
    const fallback = (await apiJson(
      config,
      `/remote-control/tasks/${encodeURIComponent(taskId)}`,
      {},
      fetchImpl,
    )) as Record<string, unknown>;
    return fallback;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let latestTask: Record<string, unknown> | undefined;
  let eventName = "";

  const processBlock = (block: string) => {
    eventName = "";
    const dataLines: string[] = [];
    for (const rawLine of block.split(/\r?\n/u)) {
      if (rawLine.startsWith("event:")) {
        eventName = rawLine.slice(6).trim();
      } else if (rawLine.startsWith("data:")) {
        dataLines.push(rawLine.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return false;
    try {
      const payload = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
      if (eventName === "task" || (!eventName && "status" in payload)) {
        const taskObj =
          payload.task && typeof payload.task === "object"
            ? (payload.task as Record<string, unknown>)
            : payload;
        latestTask = taskObj;
        const status = String(taskObj.status ?? "");
        if (
          status === "completed" ||
          status === "failed" ||
          status === "cancelled" ||
          (taskObj.finishedAt !== undefined && taskObj.finishedAt !== null)
        ) {
          return true;
        }
      }
    } catch {
      // ignore non-JSON heartbeat frames
    }
    return false;
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let separatorIdx = buffer.indexOf("\n\n");
    while (separatorIdx !== -1) {
      const block = buffer.slice(0, separatorIdx);
      buffer = buffer.slice(separatorIdx + 2);
      if (processBlock(block)) {
        await reader.cancel().catch(() => undefined);
        return latestTask ?? { taskId, status: "completed" };
      }
      separatorIdx = buffer.indexOf("\n\n");
    }
  }

  if (latestTask) return latestTask;
  return (await apiJson(
    config,
    `/remote-control/tasks/${encodeURIComponent(taskId)}`,
    {},
    fetchImpl,
  )) as Record<string, unknown>;
}

export async function executeMcpTool(
  name: string,
  args: Record<string, unknown>,
  config: DuoFlowMcpConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  switch (name) {
    case "duoflow_list_clients": {
      const data = (await apiJson(config, "/remote-control/clients", {}, fetchImpl)) as Record<
        string,
        unknown
      >;
      return {
        ...data,
        ...(config.takeoverUrl ? { takeoverUrl: config.takeoverUrl } : {}),
      };
    }

    case "duoflow_run_task": {
      const clientId = String(args.clientId ?? "");
      const text = String(args.text ?? "");
      const sessionKey = String(args.sessionKey ?? config.sessionKey ?? "").trim();
      const mode = String(args.conversationMode ?? (sessionKey ? "session" : "new"));
      const conversation: Record<string, unknown> =
        mode === "id" ? { mode: "id", id: String(args.conversationId ?? "") } : { mode };
      if (sessionKey) conversation.sessionKey = sessionKey;
      if (args.ephemeral === true) conversation.ephemeral = true;
      const target: Record<string, unknown> = {
        clientId,
        conversation,
      };
      if (args.tabId) target.tabId = String(args.tabId);
      if (args.host) target.host = String(args.host).toLowerCase();

      const created = (await apiJson(
        config,
        "/remote-control/tasks",
        {
          method: "POST",
          body: JSON.stringify({
            action: "agent.run",
            target,
            input: { text },
            expiresInMs: typeof args.expiresInMs === "number" ? args.expiresInMs : 300_000,
          }),
        },
        fetchImpl,
      )) as { task?: { taskId?: string } };

      const taskId = created.task?.taskId;
      if (!taskId) return created;
      return waitForTaskCompletion(config, taskId, fetchImpl);
    }

    case "duoflow_open_and_run": {
      const clientId = String(args.clientId ?? "");
      const url = String(args.url ?? "");
      const text = String(args.text ?? "");
      const sessionKey = String(args.sessionKey ?? config.sessionKey ?? "").trim();
      const explicitMode =
        args.conversationMode !== undefined ? String(args.conversationMode) : undefined;
      const mode = explicitMode ?? (sessionKey ? "session" : undefined);
      const target: Record<string, unknown> = { clientId };
      if (mode || sessionKey || args.ephemeral === true) {
        const conversation: Record<string, unknown> = {
          ...(mode ? { mode } : {}),
          ...(mode === "id" ? { id: String(args.conversationId ?? "") } : {}),
          ...(sessionKey ? { sessionKey } : {}),
          ...(args.ephemeral === true ? { ephemeral: true } : {}),
        };
        target.conversation = conversation;
      }
      const created = (await apiJson(
        config,
        "/remote-control/tasks",
        {
          method: "POST",
          body: JSON.stringify({
            action: "tab.open_run",
            target,
            input: { url, text },
            expiresInMs: typeof args.expiresInMs === "number" ? args.expiresInMs : 300_000,
          }),
        },
        fetchImpl,
      )) as { task?: { taskId?: string } };

      const taskId = created.task?.taskId;
      if (!taskId) return created;
      return waitForTaskCompletion(config, taskId, fetchImpl);
    }

    case "duoflow_steer_task": {
      const sessionKey = String(args.sessionKey ?? config.sessionKey ?? "").trim();
      const conversationId = String(args.conversationId ?? "").trim();
      const target: Record<string, unknown> = {
        clientId: String(args.clientId ?? ""),
        tabId: String(args.tabId ?? ""),
      };
      if (conversationId) {
        target.conversation = { mode: "id", id: conversationId };
      } else if (sessionKey) {
        target.conversation = { mode: "session", sessionKey };
      }
      return apiJson(
        config,
        "/remote-control/tasks",
        {
          method: "POST",
          body: JSON.stringify({
            action: "agent.steer",
            target,
            input: { text: String(args.text ?? "") },
          }),
        },
        fetchImpl,
      );
    }

    case "duoflow_list_conversations": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const limit = typeof args.limit === "number" ? args.limit : 50;
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/conversations?limit=${limit}`,
        {},
        fetchImpl,
      );
    }

    case "duoflow_read_conversation": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const convId = encodeURIComponent(String(args.convId ?? ""));
      const limit = typeof args.limit === "number" ? args.limit : 100;
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/conversations/${convId}?limit=${limit}`,
        {},
        fetchImpl,
      );
    }

    case "duoflow_get_takeover_info": {
      return {
        takeoverUrl: config.takeoverUrl ?? null,
        configured: Boolean(config.takeoverUrl),
        reason: args.reason ? String(args.reason) : undefined,
        instructions: config.takeoverUrl
          ? "Open takeoverUrl in your browser to interact directly with the managed Chrome session, then tell the agent when you are ready to hand control back."
          : "DUOFLOW_TAKEOVER_URL is not configured on this MCP server.",
      };
    }

    case "duoflow_open_tab": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/tabs`,
        {
          method: "POST",
          body: JSON.stringify({
            url: String(args.url ?? ""),
            ...(typeof args.active === "boolean" ? { active: args.active } : {}),
          }),
        },
        fetchImpl,
      );
    }

    case "duoflow_close_tab": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const tabId = encodeURIComponent(String(args.tabId ?? ""));
      const force = args.force === true ? "?force=true" : "";
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/tabs/${tabId}${force}`,
        { method: "DELETE" },
        fetchImpl,
      );
    }

    case "duoflow_navigate_tab": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const tabId = encodeURIComponent(String(args.tabId ?? ""));
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/tabs/${tabId}/navigate`,
        {
          method: "POST",
          body: JSON.stringify({
            url: String(args.url ?? ""),
            ...(args.waitUntil ? { waitUntil: String(args.waitUntil) } : {}),
            ...(typeof args.timeoutMs === "number" ? { timeoutMs: args.timeoutMs } : {}),
          }),
        },
        fetchImpl,
      );
    }

    case "duoflow_screenshot_tab": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const tabId = encodeURIComponent(String(args.tabId ?? ""));
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/tabs/${tabId}/screenshot`,
        {
          method: "POST",
          body: JSON.stringify({
            ...(args.format ? { format: String(args.format) } : {}),
            ...(typeof args.quality === "number" ? { quality: args.quality } : {}),
          }),
        },
        fetchImpl,
      );
    }

    case "duoflow_read_tab_content": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const tabId = encodeURIComponent(String(args.tabId ?? ""));
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/tabs/${tabId}/content`,
        {
          method: "POST",
          body: JSON.stringify({
            ...(args.mode ? { mode: String(args.mode) } : {}),
            ...(args.scope ? { scope: String(args.scope) } : {}),
            ...(args.selector ? { selector: String(args.selector) } : {}),
            ...(typeof args.index === "number" ? { index: args.index } : {}),
            ...(typeof args.revision === "number" ? { revision: args.revision } : {}),
            ...(typeof args.maxItems === "number" ? { maxItems: args.maxItems } : {}),
            ...(typeof args.maxChars === "number" ? { maxChars: args.maxChars } : {}),
            ...(typeof args.includeLinks === "boolean" ? { includeLinks: args.includeLinks } : {}),
            ...(typeof args.includeAria === "boolean" ? { includeAria: args.includeAria } : {}),
            ...(typeof args.scrollBy === "number" ? { scrollBy: args.scrollBy } : {}),
          }),
        },
        fetchImpl,
      );
    }

    case "duoflow_snapshot_tab": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const tabId = encodeURIComponent(String(args.tabId ?? ""));
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/tabs/${tabId}/snapshot`,
        {
          method: "POST",
          body: JSON.stringify({
            ...(typeof args.viewportOnly === "boolean" ? { viewportOnly: args.viewportOnly } : {}),
            ...(args.selector ? { selector: String(args.selector) } : {}),
            ...(typeof args.maxNodes === "number" ? { maxNodes: args.maxNodes } : {}),
            ...(typeof args.includeOutline === "boolean"
              ? { includeOutline: args.includeOutline }
              : {}),
          }),
        },
        fetchImpl,
      );
    }

    case "duoflow_act_tab": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const tabId = encodeURIComponent(String(args.tabId ?? ""));
      const { clientId: _c, tabId: _t, ...payload } = args;
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/tabs/${tabId}/act`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
        fetchImpl,
      );
    }

    case "duoflow_batch_tab": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const tabId = encodeURIComponent(String(args.tabId ?? ""));
      const { clientId: _c, tabId: _t, ...payload } = args;
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/tabs/${tabId}/batch`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
        fetchImpl,
      );
    }

    case "duoflow_wait_tab": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const tabId = encodeURIComponent(String(args.tabId ?? ""));
      const { clientId: _c, tabId: _t, ...payload } = args;
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/tabs/${tabId}/wait`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
        fetchImpl,
      );
    }

    case "duoflow_control_tab": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const tabId = encodeURIComponent(String(args.tabId ?? ""));
      const { clientId: _c, tabId: _t, ...payload } = args;
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/tabs/${tabId}/history`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
        fetchImpl,
      );
    }

    case "duoflow_inspect_tab": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const tabId = encodeURIComponent(String(args.tabId ?? ""));
      const kind = String(args.kind ?? "");
      if (kind !== "network" && kind !== "console") {
        throw new Error("duoflow_inspect_tab requires kind='network' or 'console'");
      }
      const { clientId: _c, tabId: _t, kind: _k, ...payload } = args;
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/tabs/${tabId}/${kind}`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
        fetchImpl,
      );
    }

    case "duoflow_eval_tab": {
      const clientId = encodeURIComponent(String(args.clientId ?? ""));
      const tabId = encodeURIComponent(String(args.tabId ?? ""));
      return apiJson(
        config,
        `/remote-control/clients/${clientId}/tabs/${tabId}/eval`,
        {
          method: "POST",
          body: JSON.stringify({ expression: String(args.expression ?? "") }),
        },
        fetchImpl,
      );
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export async function handleJsonRpcMessage(
  request: JsonRpcRequest,
  config: DuoFlowMcpConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, unknown> | null> {
  if (request.id === undefined || request.method.startsWith("notifications/")) {
    return null;
  }

  const id = request.id ?? null;

  if (request.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "duoflow-mcp", version: SERVER_VERSION },
      },
    };
  }

  if (request.method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (request.method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { tools: DUOFLOW_MCP_TOOLS },
    };
  }

  if (request.method === "tools/call") {
    const params = request.params ?? {};
    const toolName = String(params.name ?? "");
    const toolArgs =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};
    try {
      const output = await executeMcpTool(toolName, toolArgs, config, fetchImpl);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
        },
      };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: error instanceof Error ? error.message : String(error),
            },
          ],
        },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${request.method}` },
  };
}

function startStdioServer(): void {
  const config: DuoFlowMcpConfig = {
    baseUrl: process.env.DUOFLOW_BASE_URL ?? "http://127.0.0.1:8787/duoflow/api",
    token: process.env.DUOFLOW_TOKEN ?? "",
    ...(process.env.DUOFLOW_TAKEOVER_URL ? { takeoverUrl: process.env.DUOFLOW_TAKEOVER_URL } : {}),
    ...(process.env.DUOFLOW_SESSION_KEY ? { sessionKey: process.env.DUOFLOW_SESSION_KEY } : {}),
  };

  const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let request: JsonRpcRequest;
    try {
      request = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
      );
      return;
    }
    void handleJsonRpcMessage(request, config).then((response) => {
      if (response) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    });
  });
}

function isMainEntry(): boolean {
  if (typeof process === "undefined" || !process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  startStdioServer();
}
