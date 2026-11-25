---
name: duoflow-remote-control
description: Control a user's live Chrome browser via DuoFlow Server's Remote Control HTTP/SSE API — inspect open tabs, manage conversations (list, read, create, rename, select, delete), run or steer page-level DuoFlow Agent tasks headlessly, and open new URLs on demand.
---

# DuoFlow Remote Control Skill

Use this skill when you need to observe or operate pages in a user's live Chrome browser through **DuoFlow Server** (`@duoflow/server`) and the **DuoFlow MV3 Chrome Extension**.

## 1. Prerequisites & Connection

Every request targets the DuoFlow Server API mount (`${WA_BASE_PATH}/api`, defaulting to `http://127.0.0.1:8787/duoflow/api`) with a Bearer token:

```bash
export DUOFLOW_BASE_URL="${DUOFLOW_BASE_URL:-http://127.0.0.1:8787/duoflow/api}"
export DUOFLOW_TOKEN="<your-bearer-token>"
```

Verify server reachability and discover online browser clients first:

```bash
curl -fsS "$DUOFLOW_BASE_URL/health"
curl -fsS -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  "$DUOFLOW_BASE_URL/remote-control/clients"
```

If `clients` is empty, the user's Chrome extension is either not running or Remote Control is not enabled/connected in DuoFlow Settings.

## 2. Headless Execution Model (No Manual Browser Clicks)

Remote Control represents explicit user authorization for an external Agent to operate browser tabs on their behalf:

- Tasks executed via Remote Control (`source: "server-remote"`) automatically run in **`autonomous` mode** unless the target conversation explicitly pinned an `executionMode` or the user's global execution mode is set to `read_only`.
- Regular page interactions (reading DOM, clicking, typing, submitting forms, scrolling, navigating, fetching) execute **headlessly without pausing for manual approval clicks** in the browser Side Panel.
- **Safety boundary**: Self-modification tools that alter DuoFlow's own security configuration or hooks (`manage_agent_config`, `manage_lifecycle_hooks`, `manage_page_automations`, extension management) still retain explicit confirmation requirements.
- **Prompt tip**: Because no human is watching the Side Panel, instruct DuoFlow clearly in `input.text` to complete the action and return the final result directly without asking unnecessary confirmation questions.

## 3. API Reference

All endpoints below are prefixed with `$DUOFLOW_BASE_URL` and require `Authorization: Bearer $DUOFLOW_TOKEN`.

### 3.1 Discover Browsers & Open Tabs

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/remote-control/clients` | List all online browser instances (`clientId`, `clientName`) and their registered HTTP(S) `tabs[]` (`tabId`, `host`, `url`, `title`, `state`, `activeConvId`, `recentConversations`). |

### 3.2 Conversation Management (WS RPC)

All conversation management endpoints execute over the active WebSocket tunnel to the target `clientId`:

| Method | Path | Body / Query | Purpose |
| --- | --- | --- | --- |
| `GET` | `/remote-control/clients/:clientId/conversations` | `?limit=50` (1–200) | List conversations sorted by `updatedAt` desc (`id`, `title`, `siteOrigin`, `messageCount`, `createdAt`, `updatedAt`). |
| `GET` | `/remote-control/clients/:clientId/conversations/:convId` | `?limit=100` (1–500) | Read conversation metadata and recent messages (bounded to ~192 KiB payload; returns `totalMessages` & `truncated`). |
| `POST` | `/remote-control/clients/:clientId/conversations` | `{ "tabId"?: "123", "title"?: "My Task" }` | Create a new draft conversation bound to `tabId` (or the active/first registered tab if omitted) and set it as that tab's latest conversation. Returns `201` with `{ ok, conversation, tabId, runId }`. |
| `PATCH` | `/remote-control/clients/:clientId/conversations/:convId` | `{ "title": "New Title" }` | Rename a conversation (1–200 chars, trimmed). Returns `{ ok, conversation }`. |
| `POST` | `/remote-control/clients/:clientId/conversations/:convId/select` | `{ "tabId"?: "123" }` | Switch/bind `convId` as the active conversation for `tabId` (or auto-resolve its matching tab). Subsequent `agent.run` calls with `conversation.mode: "last"` on that tab will use this conversation. |
| `DELETE` | `/remote-control/clients/:clientId/conversations/:convId` | — | Delete a conversation and its history. Rejects if the conversation currently has an active running task. |

### 3.3 Dispatch Agent Tasks

`POST /remote-control/tasks` creates a task and dispatches it immediately over WebSocket:

```json
{
  "idempotencyKey": "optional-unique-key",
  "action": "agent.run | tab.open_run | agent.steer",
  "target": {
    "clientId": "<clientId>",
    "tabId": "<tabId>",
    "host": "optional-lowercase-host",
    "conversation": {
      "mode": "last | new | id",
      "id": "<required-when-mode-is-id>"
    }
  },
  "input": {
    "text": "Instruction for DuoFlow Agent",
    "url": "https://example.com (required for tab.open_run)"
  },
  "expiresInMs": 600000
}
```

- **`agent.run`**: Runs `input.text` on an existing tab (`target.tabId` or `target.host`). Use `conversation.mode`:
  - `"new"` to start a fresh conversation.
  - `"last"` to continue the tab's currently active conversation.
  - `"id"` (with `conversation.id`) to continue a specific conversation.
- **`tab.open_run`**: Opens a new browser tab at `input.url` (`http://` or `https://` only, no embedded credentials), waits for page registration/handoff, creates a new conversation, and runs `input.text`.
- **`agent.steer`**: Injects mid-flight guidance into an already running conversation on `target.tabId`.

### 3.4 Observe Progress & Cancel

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/remote-control/tasks/:taskId/stream` | **Preferred.** Server-Sent Events (SSE) stream emitting `event: task` (task state snapshots) and `event: delta` (live `text` / `tool` / `status` updates) until a terminal state (`completed`, `failed`, `cancelled`, or any task with `finishedAt !== null` such as timed-out `uncertain`). |
| `GET` | `/remote-control/tasks/:taskId` | Fetch current task snapshot (`status`, `result`, `error`, `resolvedTabId`, `resolvedConvId`). |
| `POST` | `/remote-control/tasks/:taskId/cancel` | Request cancellation of a queued or running task. |

## 4. Standard Workflows

### Workflow A: Inspect Tabs → Run on Existing Tab → Stream Result

```bash
# 1. Discover online client and target tab
CLIENTS=$(curl -fsS -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  "$DUOFLOW_BASE_URL/remote-control/clients")
CLIENT_ID=$(echo "$CLIENTS" | jq -r '.clients[0].clientId')
TAB_ID=$(echo "$CLIENTS" | jq -r '.clients[0].tabs[0].tabId')

# 2. Dispatch agent.run on that tab
TASK_ID=$(curl -fsS -X POST "$DUOFLOW_BASE_URL/remote-control/tasks" \
  -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"action\": \"agent.run\",
    \"target\": {
      \"clientId\": \"$CLIENT_ID\",
      \"tabId\": \"$TAB_ID\",
      \"conversation\": { \"mode\": \"new\" }
    },
    \"input\": {
      \"text\": \"Extract the page title and top 5 links as JSON. Execute directly without asking for confirmation.\"
    }
  }" | jq -r '.task.taskId')

# 3. Stream SSE events until terminal state
curl -N -fsS -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  "$DUOFLOW_BASE_URL/remote-control/tasks/$TASK_ID/stream"
```

### Workflow B: Open a Fresh URL (`tab.open_run`)

```bash
TASK_ID=$(curl -fsS -X POST "$DUOFLOW_BASE_URL/remote-control/tasks" \
  -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"action\": \"tab.open_run\",
    \"target\": { \"clientId\": \"$CLIENT_ID\" },
    \"input\": {
      \"url\": \"https://news.ycombinator.com\",
      \"text\": \"List the top 5 front-page stories with titles and URLs.\"
    }
  }" | jq -r '.task.taskId')

curl -N -fsS -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  "$DUOFLOW_BASE_URL/remote-control/tasks/$TASK_ID/stream"
```

### Workflow C: Manage Conversations (Create, Rename, Select, Read, Delete)

```bash
# Create a named conversation on a tab
CONV_ID=$(curl -fsS -X POST \
  "$DUOFLOW_BASE_URL/remote-control/clients/$CLIENT_ID/conversations" \
  -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"tabId\": \"$TAB_ID\", \"title\": \"Price Audit\"}" | jq -r '.conversation.id')

# Rename it
curl -fsS -X PATCH \
  "$DUOFLOW_BASE_URL/remote-control/clients/$CLIENT_ID/conversations/$CONV_ID" \
  -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title": "Q4 Price Audit"}'

# Switch active conversation on a tab
curl -fsS -X POST \
  "$DUOFLOW_BASE_URL/remote-control/clients/$CLIENT_ID/conversations/$CONV_ID/select" \
  -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"tabId\": \"$TAB_ID\"}"

# Read conversation transcript
curl -fsS -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  "$DUOFLOW_BASE_URL/remote-control/clients/$CLIENT_ID/conversations/$CONV_ID?limit=50"

# Delete conversation when done (must not have an active run)
curl -fsS -X DELETE -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  "$DUOFLOW_BASE_URL/remote-control/clients/$CLIENT_ID/conversations/$CONV_ID"
```

## 5. Error Handling & Operational Limits

- **`404 REMOTE_CLIENT_OFFLINE`**: The target `clientId` does not have an active WebSocket connection. Re-fetch `GET /remote-control/clients`.
- **`502 REMOTE_CLIENT_DISCONNECTED`**: The browser disconnected while an RPC was in flight.
- **`504 REMOTE_RPC_TIMEOUT`**: The extension did not respond within 10s (e.g., browser suspended or heavy tab load).
- **`REMOTE_RPC_FAILED`**: Check `error` in the JSON body (e.g., `"Conversation not found"`, `"Target tab is not registered"`, `"The active conversation cannot be deleted"`).
- **Restricted browser pages**: Chrome forbids extensions from injecting into `chrome://`, `chrome-extension://`, `edge://`, or Chrome Web Store pages; these tabs will not appear in `GET /remote-control/clients`.
- **Idempotency**: Pass a stable `idempotencyKey` on `POST /remote-control/tasks` whenever retrying task creation after a network error so you don't double-execute side effects.
