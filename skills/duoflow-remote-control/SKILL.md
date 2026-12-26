---
name: duoflow-remote-control
description: Control a user's live Chrome browser via DuoFlow Server's Remote Control HTTP/SSE API — prefer Fast Path Tab RPCs for read-only inspection/direct actions, reuse one conversation per workflow via sessionKey (or ephemeral=true) for Agent tasks, and manage open tabs & conversations headlessly.
---

# DuoFlow Remote Control Skill

Use this skill when you need to observe or operate pages in a user's live Chrome browser through **DuoFlow Server** (`@duoflow/server`) and the **DuoFlow MV3 Chrome Extension**.

## 1. Prerequisites & Connection

Every request targets the DuoFlow Server API mount (`${WA_BASE_PATH}/api`, defaulting to `http://127.0.0.1:8787/duoflow/api`) with a Bearer token:

```bash
export DUOFLOW_BASE_URL="${DUOFLOW_BASE_URL:-http://127.0.0.1:8787/duoflow/api}"
export DUOFLOW_TOKEN="<your-bearer-token>"
# Generate ONE stable session key per workflow/process to keep browser history clean:
export DUOFLOW_SESSION_KEY="${DUOFLOW_SESSION_KEY:-proc-$(date +%s)-$$}"
```

Verify server reachability and discover online browser clients first:

```bash
curl -fsS "$DUOFLOW_BASE_URL/health"
curl -fsS -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  "$DUOFLOW_BASE_URL/remote-control/clients"
```

If `clients` is empty, the user's Chrome extension is either not running or Remote Control is not enabled/connected in DuoFlow Settings.

## 2. Choose the Right Execution Path (Avoid Conversation Sprawl)

Always pick the lightest primitive that gets the job done:

1. **Read-only checks, screenshots, simple clicks/navigation → Use Fast Path Tab RPCs (Section 3.2)**
   - Runs directly over WebSocket in <1s with **zero LLM cost** and **creates 0 conversations** in the user's Chrome sidebar.
   - Never call `agent.run` just to read a page's status, extract text, take a screenshot, or navigate a URL.
2. **Multi-step autonomous browsing within one workflow → Reuse ONE conversation via `sessionKey` (Section 3.4)**
   - Pass `-H "X-DuoFlow-Session: $DUOFLOW_SESSION_KEY"` (or `target.conversation: { "mode": "session", "sessionKey": "$DUOFLOW_SESSION_KEY" }`) on **every** `agent.run` and `tab.open_run` in the same workflow.
   - The extension automatically binds `sessionKey -> conversationId` and reuses that single conversation across tabs and subdomains (e.g. `apply.*` → `portal.*` → `your.*`), instead of creating a new sidebar entry for every step.
   - Only pass `conversation.mode: "new"` when you explicitly want a brand-new standalone conversation.
3. **One-off background checks that still need Agent reasoning → Pass `"ephemeral": true`**
   - Marks the newly created conversation as `ephemeralTask: true` so it does not clutter the user's main sidebar history while still returning the full `result` over SSE/HTTP.

### Headless Execution Model (No Manual Browser Clicks)

- Tasks executed via Remote Control (`source: "server-remote"`) automatically run in **`autonomous` mode** unless the target conversation explicitly pinned an `executionMode` or the user's global execution mode is set to `read_only`.
- Regular page interactions execute **headlessly without pausing for manual approval clicks** in the Side Panel.
- **Safety boundary**: Self-modification tools (`manage_agent_config`, `manage_lifecycle_hooks`, `manage_page_automations`, extension management) still retain explicit confirmation requirements.
- **Prompt tip**: Instruct DuoFlow clearly in `input.text` to complete the action and return the final result directly without asking unnecessary confirmation questions.

## 3. API Reference

All endpoints below are prefixed with `$DUOFLOW_BASE_URL` and require `Authorization: Bearer $DUOFLOW_TOKEN`.

### 3.1 Discover Browsers & Open Tabs

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/remote-control/clients` | List all online browser instances (`clientId`, `clientName`) and their registered HTTP(S) `tabs[]` (`tabId`, `host`, `url`, `title`, `state`, `activeConvId`, `recentConversations`). |

### 3.2 Fast Path Tab RPCs (Preferred for Read-Only Checks & Direct Actions — 0 Conversations)

All Fast Path endpoints run directly on the browser over WebSocket without invoking the extension LLM or creating sidebar conversations:

| Method | Path | Body / Query | Purpose |
| --- | --- | --- | --- |
| `POST` | `/remote-control/clients/:clientId/tabs` | `{ "url": "https://...", "active"?: true }` | Open a new HTTP(S) tab directly. |
| `DELETE` | `/remote-control/clients/:clientId/tabs/:tabId` | `?force=true` | Close a tab directly. |
| `POST` | `/remote-control/clients/:clientId/tabs/:tabId/navigate` | `{ "url": "https://...", "waitUntil"?: "domcontentloaded" \| "load" \| "none" }` | Navigate an existing tab directly. |
| `POST` | `/remote-control/clients/:clientId/tabs/:tabId/content` | `{ "mode"?: "readable" \| "text", "scope"?: "article" \| "page", "selector"?: "...", "maxChars"?: 12000 }` | Read clean page Markdown or text/selector items in <1s. |
| `POST` | `/remote-control/clients/:clientId/tabs/:tabId/snapshot` | `{ "includeHidden"?: false }` | Capture a structured DOM snapshot with interactive element indices (`index` + `revision`). |
| `POST` | `/remote-control/clients/:clientId/tabs/:tabId/screenshot` | `{ "format"?: "jpeg" \| "png", "quality"?: 80 }` | Capture a live tab screenshot (`dataUrl`). |
| `POST` | `/remote-control/clients/:clientId/tabs/:tabId/act` | `{ "kind": "click" \| "fill" \| "type" \| "press" \| "select" \| "scroll", "index": 12, "revision": 3, "value"?: "..." }` | Execute a deterministic DOM action against a snapshot element. |
| `POST` | `/remote-control/clients/:clientId/tabs/:tabId/wait` | `{ "selector"?: "...", "text"?: "...", "timeoutMs"?: 10000 }` | Wait for DOM/text readiness. |
| `POST` | `/remote-control/clients/:clientId/tabs/:tabId/batch` | `{ "steps": [...] }` | Run multiple Fast Path actions in one round-trip. |

### 3.3 Conversation Management (WS RPC)

| Method | Path | Body / Query | Purpose |
| --- | --- | --- | --- |
| `GET` | `/remote-control/clients/:clientId/conversations` | `?limit=50` (1–200) | List non-ephemeral conversations sorted by `updatedAt` desc. |
| `GET` | `/remote-control/clients/:clientId/conversations/:convId` | `?limit=100` (1–500) | Read conversation metadata and recent messages (~192 KiB bounded). |
| `POST` | `/remote-control/clients/:clientId/conversations` | `{ "tabId"?: "123", "title"?: "My Task" }` | Create a named draft conversation bound to `tabId`. |
| `PATCH` | `/remote-control/clients/:clientId/conversations/:convId` | `{ "title": "New Title" }` | Rename a conversation. |
| `POST` | `/remote-control/clients/:clientId/conversations/:convId/select` | `{ "tabId"?: "123" }` | Switch/bind `convId` as the active conversation for `tabId`. |
| `DELETE` | `/remote-control/clients/:clientId/conversations/:convId` | — | Delete a conversation (rejects if active run in flight). |

### 3.4 Dispatch Agent Tasks (Use `sessionKey` to Reuse One Conversation)

`POST /remote-control/tasks` creates an Agent task and dispatches it immediately over WebSocket. Pass `-H "X-DuoFlow-Session: $DUOFLOW_SESSION_KEY"` (or `sessionKey` / `target.conversation.sessionKey` in the JSON body):

```json
{
  "idempotencyKey": "optional-unique-key",
  "action": "agent.run | tab.open_run | agent.steer",
  "sessionKey": "optional-shorthand-for-target.conversation.sessionKey",
  "ephemeral": false,
  "target": {
    "clientId": "<clientId>",
    "tabId": "<tabId>",
    "host": "optional-lowercase-host",
    "conversation": {
      "mode": "session | last | new | id",
      "id": "<required-when-mode-is-id>",
      "sessionKey": "<required-when-mode-is-session>",
      "ephemeral": false
    }
  },
  "input": {
    "text": "Instruction for DuoFlow Agent",
    "url": "https://example.com (required for tab.open_run)"
  },
  "expiresInMs": 600000
}
```

- **`conversation.mode: "session"` (Recommended for multi-step workflows)**:
  - Automatically inferred whenever `sessionKey` is provided (via body or `X-DuoFlow-Session` header) and `mode` is omitted.
  - Reuses the same client conversation across multiple `agent.run` and `tab.open_run` calls, even across different tabs/subdomains.
  - To start a fresh conversation under the same `sessionKey` (rotating the session), pass `{ "mode": "new", "sessionKey": "..." }`.
- **`conversation.ephemeral: true` (or top-level `"ephemeral": true`)**:
  - Hides a newly created conversation from the user's sidebar history (`ephemeralTask: true`). Ideal for one-off autonomous probes.
- **`agent.run`**: Runs `input.text` on an existing tab (`target.tabId` or `target.host`).
- **`tab.open_run`**: Opens a new browser tab at `input.url` (`http://` or `https://` only, no embedded credentials), waits for page registration/handoff, and runs `input.text` — reusing the session/target conversation when `sessionKey` or `mode: "id"` is provided.
- **`agent.steer`**: Injects mid-flight guidance into an already running conversation (supports `mode: "session"` or `"id"`).

### 3.5 Observe Progress & Cancel

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/remote-control/tasks/:taskId/stream` | **Preferred.** SSE stream emitting `event: task` and `event: delta` until a terminal state (`completed`, `failed`, `cancelled`, or `finishedAt !== null`). |
| `GET` | `/remote-control/tasks/:taskId` | Fetch current task snapshot (`status`, `result`, `error`, `resolvedTabId`, `resolvedConvId`). |
| `POST` | `/remote-control/tasks/:taskId/cancel` | Request cancellation of a queued or running task. |

## 4. Standard Workflows

### Workflow A: Fast Read-Only Check (Zero Conversations Created)

```bash
CLIENTS=$(curl -fsS -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  "$DUOFLOW_BASE_URL/remote-control/clients")
CLIENT_ID=$(echo "$CLIENTS" | jq -r '.clients[0].clientId')
TAB_ID=$(echo "$CLIENTS" | jq -r '.clients[0].tabs[0].tabId')

# Extract clean Markdown directly without spawning an LLM conversation
curl -fsS -X POST "$DUOFLOW_BASE_URL/remote-control/clients/$CLIENT_ID/tabs/$TAB_ID/content" \
  -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"mode":"readable","scope":"page","maxChars":12000}'
```

### Workflow B: Multi-Step Autonomous Workflow (Reusing ONE Conversation Across Tabs)

```bash
SESSION_KEY="workflow-$(date +%s)-$$"

# Step 1: Open initial URL and run Agent (creates 1 conversation bound to SESSION_KEY)
TASK_1=$(curl -fsS -X POST "$DUOFLOW_BASE_URL/remote-control/tasks" \
  -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  -H "X-DuoFlow-Session: $SESSION_KEY" \
  -H "Content-Type: application/json" \
  -d "{
    \"action\": \"tab.open_run\",
    \"target\": { \"clientId\": \"$CLIENT_ID\" },
    \"input\": {
      \"url\": \"https://apply.example.edu\",
      \"text\": \"Check current application step and return a JSON summary.\"
    }
  }" | jq -r '.task.taskId')

curl -N -fsS -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  "$DUOFLOW_BASE_URL/remote-control/tasks/$TASK_1/stream"

# Step 2: Follow-up on another tab or URL — same X-DuoFlow-Session reuses the SAME conversation
TASK_2=$(curl -fsS -X POST "$DUOFLOW_BASE_URL/remote-control/tasks" \
  -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  -H "X-DuoFlow-Session: $SESSION_KEY" \
  -H "Content-Type: application/json" \
  -d "{
    \"action\": \"tab.open_run\",
    \"target\": { \"clientId\": \"$CLIENT_ID\" },
    \"input\": {
      \"url\": \"https://portal.example.edu\",
      \"text\": \"Open the fee waiver menu and verify eligibility status.\"
    }
  }" | jq -r '.task.taskId')

curl -N -fsS -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  "$DUOFLOW_BASE_URL/remote-control/tasks/$TASK_2/stream"
```

### Workflow C: One-Off Ephemeral Agent Check (Hidden From Sidebar History)

```bash
TASK_ID=$(curl -fsS -X POST "$DUOFLOW_BASE_URL/remote-control/tasks" \
  -H "Authorization: Bearer $DUOFLOW_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{
    \"action\": \"agent.run\",
    \"ephemeral\": true,
    \"target\": {
      \"clientId\": \"$CLIENT_ID\",
      \"tabId\": \"$TAB_ID\",
      \"conversation\": { \"mode\": \"new\" }
    },
    \"input\": {
      \"text\": \"Check whether the submit button is enabled and return true/false.\"
    }
  }" | jq -r '.task.taskId')
```

## 5. Error Handling & Operational Limits

- **`404 REMOTE_CLIENT_OFFLINE`**: The target `clientId` does not have an active WebSocket connection. Re-fetch `GET /remote-control/clients`.
- **`502 REMOTE_CLIENT_DISCONNECTED`**: The browser disconnected while an RPC was in flight.
- **`504 REMOTE_RPC_TIMEOUT`**: The extension did not respond within 10s (e.g., browser suspended or heavy tab load).
- **`REMOTE_RPC_FAILED`**: Check `error` in the JSON body (e.g., `"Conversation not found"`, `"Target tab is not registered"`, `"The active conversation cannot be deleted"`).
- **Restricted browser pages**: Chrome forbids extensions from injecting into `chrome://`, `chrome-extension://`, `edge://`, or Chrome Web Store pages; these tabs will not appear in `GET /remote-control/clients`.
- **Idempotency**: Pass a stable `idempotencyKey` on `POST /remote-control/tasks` whenever retrying task creation after a network error so you don't double-execute side effects.
