# Web Assist Architecture

Date: 2026-08-20

## Product Definition

Web Assist is an experimental, browser-level AI agent for informed users. It is
installed as a Chrome Manifest V3 extension, injects a lightweight executor on
all supported pages by default, and can read, reason about, and operate across
tabs, frames, navigation, and browser restarts.

The agent belongs to the browser extension, not to a page. Page executors and
user interfaces may be destroyed and recreated without destroying the logical
agent run.

## Goals

1. Provide a browser-level Agent Supervisor that survives page refreshes,
   cross-origin navigation, new tabs, content-script replacement, and service
   worker termination.
2. Combine fast DOM execution with an on-demand Chrome DevTools Protocol (CDP)
   controller for frames, native input, screenshots, network events, and hard
   pages.
3. Keep the page-visible UI, page executor, trusted extension contexts, model
   credentials, and optional native process behind explicit interfaces.
4. Support multi-session chat, multiple concurrent agents, steering, forks,
   context projection, checkpoint recovery, artifacts, annotations,
   translation, memories, and research helpers.
5. Make page modification, arbitrary user scripts, local file access, and
   external writes visible and controllable through code-enforced grants.
6. Keep the extension useful without a native component, while allowing a
   Native Messaging companion to add filesystem, high-quality TTS, local
   models, large artifacts, and long-running tasks.
7. Use a clean TypeScript codebase with focused modules, typed contracts,
   deterministic tests, and no secret-bearing fixtures.

## Non-Goals

- Chrome Web Store acceptance is not a first-release constraint.
- Firefox, Safari, and mobile browser support are not first-release targets.
- Chrome-internal pages and the Chrome Web Store are not controllable because
  Chrome does not permit ordinary extension injection there.
- The first release does not continue work after Chrome has fully exited.
- The first release does not reproduce Google Drive backup.
- The extension does not import storage created by the earlier prototype.

## Technology

- Package manager: pnpm workspace.
- Extension framework: WXT, Manifest V3, minimum Chrome 138.
- Language: TypeScript with `strict`, `noUncheckedIndexedAccess`, and
  `exactOptionalPropertyTypes`.
- UI: React 19, Zustand, React Hook Form, Zod, CSS Modules/design tokens,
  Radix primitives where native controls are insufficient, and Lucide icons.
- Rich text: react-markdown, remark-gfm, and rehype-sanitize.
- Persistence: Dexie over extension-origin IndexedDB.
- Formatting and linting: Biome.
- Tests: Vitest, Testing Library, and Playwright against a built unpacked
  extension.
- Companion: Node.js and TypeScript over Chrome Native Messaging.

Exact dependency versions are locked only after the initial build succeeds.

## Workspace Layout

```text
apps/
  extension/              WXT extension and Chrome-facing implementations
  companion/              optional Native Messaging host
packages/
  agent-core/             provider-neutral run loop and context projection
  contracts/              Zod schemas and shared TypeScript contracts
docs/
  architecture.md
  security.md
```

The extension groups code by behavior under `features/` and keeps Chrome API
adapters under `platform/`. Entry points contain composition code only.

## Runtime Architecture

```text
Injected panel  Side Panel  Options
       \           |          /
        +------ typed RPC ----+
                    |
          Browser Agent Supervisor
          - run state machines
          - provider dispatch
          - grants and audit
          - tab/document registry
          - tool routing
                    |
       +------------+-------------+
       |            |             |
 Content executor  CDP adapter  Native Companion
```

### Browser Agent Supervisor

The Manifest V3 service worker is an event-driven supervisor, not a presumed
resident process. It reconstructs in-memory indexes from persisted state and
owns all authoritative writes.

Responsibilities:

- create, pause, resume, stop, and recover agent runs;
- map runs to tabs, frames, and documents;
- stream model and tool events to any connected UI;
- enforce capability grants before dispatch;
- route tool calls to content, CDP, user-script, background, or companion
  executors;
- commit run checkpoints and tool outcomes transactionally;
- reconcile uncertain work after termination.

### Page Executors

Two content entry points are statically registered on `<all_urls>` at
`document_start`:

- a top-frame shell that mounts the page UI, selection tools, annotations, and
  the primary executor;
- a minimal all-frame executor that registers frame identity and exposes DOM
  and accessibility operations without mounting UI.

Executors identify themselves by `tabId`, `frameId`, `documentId`, and URL. A
snapshot produces a revision. Element operations must present the current
revision; stale operations fail instead of acting on a replacement document.

### Navigation Recovery

The run is independent of the current document:

1. Persist the tool intent and the run checkpoint.
2. Navigate through `chrome.tabs` or the page executor.
3. Mark the run `waiting_document`.
4. Receive the new executor registration.
5. Bind the run to the new `documentId` and obtain a fresh snapshot.
6. Commit the navigation tool result and continue the next model turn.

After Chrome restarts, old numeric tab identifiers are not trusted. Runs return
as paused and are rebound only when a restored tab is uniquely identifiable or
the user chooses a target.

### Service Worker Recovery

The service worker may be terminated after inactivity, during a long request,
or during an extension update. Each step is persisted with this lifecycle:

```text
planned -> approved -> dispatched -> acknowledged -> committed
                                   -> failed
                                   -> uncertain
```

- committed work is never replayed;
- safe read operations may be retried;
- dispatched page writes are reconciled against observable page state;
- external writes that cannot be reconciled become uncertain and require user
  direction;
- incomplete model streams are discarded and retried from the last committed
  transcript boundary.

## Page Control

### Content Controller

The default controller provides low-latency DOM snapshots, text extraction,
click, input, keyboard events, selection, scrolling, upload, annotation, and
reversible page modification. It excludes Web Assist UI and redacts password
values and credential-like fields.

### CDP Controller

The manifest declares the non-optional `debugger` permission. The controller
attaches only when a tool needs a CDP domain and detaches after the run or an
idle timeout.

CDP is used for:

- cross-origin and out-of-process frames;
- native input dispatch;
- DOMSnapshot and Accessibility data;
- viewport and full-page capture;
- Network, Console, Page, Performance, and Target events;
- hard interactions that cannot be represented safely through DOM events.

Opening DevTools may detach the debugger session. The controller reports the
detach reason and falls back to the content controller when possible.

### Enhanced Page Control

The user-facing term is "Enhanced Page Control", not "CSP bypass". The setting
explains that extension execution worlds, user scripts, and CDP can operate
outside restrictions that ordinary page JavaScript encounters.

The feature requires an explicit acknowledgement checkbox. Enabling it allows:

- `USER_SCRIPT` world scripts supplied by the user;
- MAIN world scripts for a specifically granted run and site;
- CDP attachment and advanced page inspection;
- network and console observation with default secret redaction.

Packaged content scripts remain enabled independently because they are core to
the product. Arbitrary strings are never evaluated by extension pages or the
service worker. Dynamic user code runs only through `chrome.userScripts`.

## Tool Model

Each tool declares its operational contract:

```ts
interface ToolCapability {
  scope: "page" | "browser" | "network" | "local";
  effect: "read" | "reversible-write" | "external-write";
  risk: "low" | "medium" | "high" | "critical";
  executor: "content" | "cdp" | "background" | "user-script" | "companion";
  replay: "safe" | "reconcile" | "never";
  permissions: string[];
}
```

Tool calls carry `runId`, `toolCallId`, target identity, snapshot revision, an
idempotency key, and an optional approval grant. Results separate the model
observation from artifact references and audit metadata.

### Initial Capability Domains

- Agent: sessions, forks, steering, stop, retry, compaction, usage, sub-agents.
- Browser: tabs, windows, frames, tab groups, downloads, notifications,
  history, and bookmarks.
- Page: snapshots, text, click, input, keys, select, hover, check, drag, upload,
  scroll, navigation, screenshot, wait, and network/console observation.
- Research: search, extraction, annotations, translation, inline questions,
  site/global memory, and read-only sub-agent research.
- Artifacts: generated text files, screenshots, safe preview, export, and
  download.
- Modification: structured UI presentation, element/style edits, CSS injection,
  and tracked reversible changes.
- Extensibility: declarative tools, user scripts, and companion-provided tools.

There is no direct tool for dumping cookies or password values.

## Authorization

The model cannot assert its own approval. A grant is generated by trusted UI
and binds a run, capability set or exact tool call, target site, expiration,
and replay policy.

Run modes:

- Observe: read-only.
- Autonomous: reads, navigation, normal input, and reversible changes run
  automatically; external submissions, deletion, purchase, account changes,
  and equivalent actions require confirmation.
- Full Control: a user grants high-risk capabilities for one run. MAIN world
  scripts, local writes, and critical operations remain visibly audited.

Child agents begin read-only. A parent must delegate specific write
capabilities and targets. Default child concurrency is three.

## Data Architecture

### Storage Ownership

- `chrome.storage.local`: compact settings, site policies, provider profiles,
  and feature acknowledgements. Access is restricted to trusted contexts.
- `chrome.storage.session`: decrypted session-only credentials, active
  connections, and short-lived grants.
- IndexedDB/Dexie: sessions, conversations, messages, runs, events, tool calls,
  annotations, memories, and artifact blobs.
- Companion storage: user-selected filesystem roots, large artifacts, optional
  native keychain records, and backups.

Content scripts never own persistent data and do not receive raw provider
credentials.

### Core Records

The data model includes `AgentSession`, `Conversation`, `Message`, `AgentRun`,
`RunEvent`, `RunStep`, `ToolCall`, `ApprovalGrant`, `PageTarget`,
`DocumentBinding`, `Artifact`, `Annotation`, `MemoryEntry`, and
`ProviderProfile`.

Identifiers use `crypto.randomUUID()`. Aggregates include a revision and
timestamps. Extension schema versions support future extension releases only.

### Transactions and Leases

Each run transition appends a `RunEvent` and updates the run snapshot and
related tool/message records in one IndexedDB transaction. The Supervisor is
the normal single writer. A companion that owns a background task obtains a
time-bounded lease with a fencing token so a stale owner cannot commit.

### Artifacts

Messages reference artifacts by ID. Blob data is stored separately and
deduplicated by SHA-256. Screenshots have independent thumbnails. The extension
requests `unlimitedStorage`, calls `navigator.storage.persist()`, exposes space
usage, and never silently removes conversations or artifacts.

### Credentials

Persistent credentials are stored only in trusted `chrome.storage.local`.
Users may choose session-only storage. When the Companion supports the system
keychain, provider profiles may reference a native secret ID. Credentials are
excluded from model messages, content-script messages, logs, exports, and
artifacts.

## Model Providers

`packages/agent-core` defines a provider-neutral streaming interface. Initial
adapters cover OpenAI-compatible, Anthropic, and Gemini APIs, including text,
vision, reasoning, tool calls, usage, aborts, and normalized errors.

The tool loop, checkpoint logic, context projection, and retry policy remain
owned by Web Assist rather than a provider SDK. SSE parsing uses a focused
parser rather than ad hoc line splitting.

Search is a separate provider interface. Initial adapters cover AnySearch and a
generic HTTP/MCP connector. The extension includes no service keys.

## User Experience

### Surfaces

- Page FAB and floating panel: primary current-page conversation and controls.
- Selection toolbar and Inline Agent: translate, annotate, highlight, and ask
  against selected content.
- Side Panel: browser-level runs, tabs, conversations, artifacts, and recovery.
- Options Page: providers, site policies, enhanced control, tools, data,
  Companion, and diagnostics.
- Toolbar action: toggle or focus the page panel.
- Context menus and commands: selection actions and primary panel access.

There is no popup application.

### UI Behavior

React components are shared across page and side-panel shells, while their
layout remains context-specific. The page UI is mounted in a Shadow Root. UI
state is not stored in the page global namespace.

The interface defaults to Chinese, follows system theme and reduced-motion
settings, supports keyboard and IME input, and keeps touch targets and text
within responsive bounds. Strings are centralized for future localization.

### Status

Each tab displays agent state in its page panel. The extension action badge and
Side Panel show browser-level run counts and outcomes. Page title/favicon
changes are not the primary extension channel and are avoided unless a later
user setting explicitly enables them.

## Research and Knowledge Features

- Annotations use resilient text quotes plus structural context and are scoped
  by normalized page identity.
- Inline conversations reference annotations or selections without duplicating
  the full page.
- Translation can use a dedicated model profile and optional search grounding.
- Conversation projection can compact model context while preserving the full
  canonical transcript.
- Site and global memories are typed records with provenance and explicit
  management UI.
- Sub-agents publish findings to the parent run and cannot silently inherit
  write grants.

## Native Companion

The optional Node.js host uses Chrome Native Messaging over length-prefixed
JSON. All messages are validated by shared Zod contracts. Standard output is
reserved for protocol frames; diagnostics use standard error.

Capabilities include filesystem access within user-selected roots, high-quality
TTS, local model adapters, large artifact handling, backup, and background
tasks. The extension remains functional when the host is absent.

Messages from the host to Chrome are limited to one megabyte, so large data is
chunked or represented by an artifact reference. The first installer targets
macOS user-level registration; protocol and paths remain portable.

The first release pauses runs after Chrome exits. A separately resident
Companion is a later capability, not an implicit daemon.

## Backup and Portability

The first release provides encrypted export/import and Companion filesystem
backup. Export is versioned, excludes persistent credentials by default, and
uses a user passphrase when private content is included. Cloud synchronization
is not included until the local data model and recovery behavior are stable.

## Error Handling and Observability

All public operations return typed success or error envelopes. Domain errors
include provider, permission, stale target, detached debugger, unavailable
companion, uncertain side effect, quota, invalid configuration, and unsupported
page errors. UI responses never expose stack traces or credentials.

Run events form the durable audit trail. Diagnostic export redacts secrets and
large page content. Logs include correlation IDs for run, tool call, tab,
document, and companion request.

## Testing

- Unit tests: contracts, context projection, provider parsing, grants, state
  transitions, recovery, selectors, redaction, and artifact handling.
- Integration tests: IndexedDB transactions, Supervisor RPC, executor routing,
  provider fixtures, user scripts, CDP adapters, and native framing.
- Extension E2E: real built extension in Chromium, top/all-frame injection,
  cross-origin navigation, tab creation, worker termination, debugger detach,
  OOPIF, restart recovery, selection tools, UI states, and settings.
- Companion E2E: install manifest generation, handshake, filesystem root
  enforcement, chunking, TTS failure paths, and disconnect recovery.

Paid or external APIs use deterministic local fixtures by default. Optional
manual smoke tests read existing local environment configuration without
persisting or printing credentials.

Final verification includes typecheck, Biome, all tests, production build,
unpacked-extension smoke tests, screenshot review at desktop and narrow widths,
artifact/process cleanup, and a clean Git status.

## Completion Criteria

1. A run continues across refresh, navigation, and agent-created tabs while
   Chrome remains open.
2. Service worker termination cannot lose committed messages or repeat a
   non-replayable action silently.
3. Content and CDP controllers pass the same page-operation contracts, with CDP
   covering cross-origin frames and native input.
4. Page UI, Side Panel, Options, annotations, translation, artifacts, memories,
   multi-agent controls, and provider setup work in a real extension build.
5. Enhanced control, MAIN world scripts, local writes, and external writes are
   governed by trusted grants and visible audit state.
6. The extension remains useful without the Companion and gains the documented
   capabilities when it connects.
7. No credential reaches page globals, model transcripts, logs, fixtures, build
   output, or Git history.
8. Automated and browser verification pass, temporary resources are removed,
   and the final repository structure matches this specification.
