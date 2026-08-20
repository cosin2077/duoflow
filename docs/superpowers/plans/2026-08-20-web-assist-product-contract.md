# Web Assist Product Contract Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a loadable Chrome MV3 extension whose toolbar, Side Panel, settings, injected Agent, tools, persistence, Companion, backup, and Google Drive flows satisfy the approved product contract and retained visual references.

**Architecture:** Preserve the existing WXT/React/Supervisor runtime and replace the incomplete product shell with shared, responsive settings and chat surfaces. Extend typed contracts and storage first, expose only redacted readiness data to content contexts, and route all privileged work through background-owned RPC, tool registries, `chrome.userScripts`, CDP, or Native Messaging.

**Tech Stack:** pnpm workspace, TypeScript strict, WXT Manifest V3, React 19, Zod, Dexie, React Hook Form, Radix, Lucide, Biome, Vitest, Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-08-20-web-assist-product-contract-design.md`

## Global Constraints

- Chrome is the only browser target; `minimum_chrome_version` remains 138 unless a required API proves a higher floor.
- `<all_urls>` injection is enabled by default; Chrome-restricted pages remain unsupported.
- No popup application and no earlier-storage import, aliases, dual writes, or compatibility branches.
- Provider secrets remain in trusted extension storage and never enter content-script responses, logs, diagnostics, artifacts, or screenshots.
- Dynamic user code executes only through `chrome.userScripts`; extension pages and the service worker do not use `eval` or `new Function`.
- UI copy is Chinese; internal error codes, raw English exceptions, and stack traces are not user-visible.
- `archived/` is reference-only and is never imported by runtime or test code.
- All Node package operations use pnpm; formatting and linting use Biome.
- Each behavior change follows red-green-refactor and each task ends with focused verification and a commit.

---

### Task 1: Toolbar, Side Panel, and Provider Readiness Mainline

**Files:**
- Modify: `apps/extension/entrypoints/background.ts`
- Modify: `apps/extension/src/app/SidePanelApp.tsx`
- Modify: `apps/extension/src/app/OptionsApp.tsx`
- Create: `apps/extension/src/app/ExtensionShell.tsx`
- Modify: `apps/extension/src/features/settings/routes.ts`
- Modify: `apps/extension/src/features/settings/source.ts`
- Modify: `apps/extension/src/features/agent/source.ts`
- Modify: `apps/extension/src/app/PageAgentApp.tsx`
- Modify: `apps/extension/tests/manifest.test.ts`
- Modify: `apps/extension/src/app/surfaces.test.tsx`
- Modify: `apps/extension/src/app/PageAgentApp.test.tsx`
- Modify: `apps/extension/e2e/page-shell.spec.ts`

**Interfaces:**
- Produces: `configureSidePanel(): Promise<void>` to register `openPanelOnActionClick`.
- Produces: `system.readiness` RPC returning `{ providerConfigured: boolean }` with no profile or secret fields.
- Produces: `openExtensionSurface(view: "settings" | "runs", tabId?: number): Promise<void>` background route.
- Produces: `<ExtensionShell defaultView="settings" | "runs" surface="sidepanel" | "options" />`.

- [ ] **Step 1: Write failing manifest/background tests** asserting Side Panel behavior registration and no popup.
- [ ] **Step 2: Run `pnpm --filter @web-assist/extension test -- tests/manifest.test.ts src/app/surfaces.test.tsx` and confirm failures identify missing toolbar behavior and shared shell.**
- [ ] **Step 3: Implement `configureSidePanel`, trusted open-surface routing, and the shared shell with Settings as Side Panel default.**
- [ ] **Step 4: Write failing Page Agent tests** asserting the unconfigured state retains the draft, shows Chinese configuration guidance, and calls the settings-opening route without creating a Run.
- [ ] **Step 5: Run `pnpm --filter @web-assist/extension test -- src/app/PageAgentApp.test.tsx` and confirm the current English provider error fails the test.**
- [ ] **Step 6: Implement redacted readiness and the configuration call to action, then run all Task 1 tests.**
- [ ] **Step 7: Add E2E coverage that queries `chrome.sidePanel.getPanelBehavior()`, opens `sidepanel.html`, and verifies Settings is the initial view.**
- [ ] **Step 8: Run the focused E2E against the production build and commit `fix: restore extension entry flow`.**

### Task 2: Typed Product Settings and Persistence

**Files:**
- Modify: `packages/contracts/src/providers.ts`
- Modify: `packages/contracts/src/settings.ts`
- Modify: `packages/contracts/src/contracts.test.ts`
- Modify: `apps/extension/src/platform/storage/settings.ts`
- Modify: `apps/extension/src/features/settings/routes.ts`
- Modify: `apps/extension/src/features/settings/source.ts`
- Create: `apps/extension/src/features/settings/model.ts`
- Create: `apps/extension/src/features/settings/model.test.ts`

**Interfaces:**
- Produces: `ProductSettingsSchema` containing provider, translation/vision models, context window, max turns, capability flags, shortcuts, annotation preferences, prompts, custom tools, memories, Companion, Drive, and automatic backup settings.
- Produces: `SettingsStore.getPublicStatus(): Promise<PublicSettingsStatus>` with no credential fields.
- Produces: atomic domain saves `saveModel`, `saveCapabilities`, `saveShortcuts`, `saveExtensions`, and `saveServices`.

- [ ] **Step 1: Add failing contract tests** for complete valid settings, malformed shortcuts, invalid custom tool JSON, and secret-free public status.
- [ ] **Step 2: Run `pnpm --filter @web-assist/contracts test` and confirm schema failures.**
- [ ] **Step 3: Implement strict shared schemas and inferred types without duplicate definitions.**
- [ ] **Step 4: Add failing SettingsStore tests** for empty first-run state, atomic domain writes, site-scoped values, and redacted status.
- [ ] **Step 5: Implement storage and RPC routes, preserving no earlier format branches.**
- [ ] **Step 6: Run contracts, settings, typecheck, and commit `feat: add complete product settings`.**

### Task 3: Reference-Aligned Responsive Settings UI

**Files:**
- Create: `apps/extension/src/features/settings/SettingsView.tsx`
- Create: `apps/extension/src/features/settings/SettingsHeader.tsx`
- Create: `apps/extension/src/features/settings/ConfigurationStatus.tsx`
- Replace: `apps/extension/src/features/settings/ProviderForm.tsx`
- Replace: `apps/extension/src/features/settings/PermissionsView.tsx`
- Create: `apps/extension/src/features/settings/ShortcutsView.tsx`
- Create: `apps/extension/src/features/settings/ExtensionsView.tsx`
- Replace: `apps/extension/src/features/settings/CompanionView.tsx`
- Replace: `apps/extension/src/features/settings/DataSettingsView.tsx`
- Create: `apps/extension/src/features/settings/DriveView.tsx`
- Replace: `apps/extension/src/styles/surfaces.css`
- Create: `apps/extension/src/features/settings/SettingsView.test.tsx`
- Modify: `apps/extension/src/app/surfaces.test.tsx`

**Interfaces:**
- Produces: `<SettingsView surface="sidepanel" | "options" focusSection?: SettingsSection />`.
- Consumes: Task 2 settings sources and typed domain save functions.
- Produces: stable `data-settings-section` and accessible labels used by E2E and visual checks.

- [ ] **Step 1: Write failing component tests** for exact section order, all approved fields, status derivation, tabs, save/test actions, narrow DOM order, and no example Provider masquerading as configured.
- [ ] **Step 2: Run focused settings tests and confirm failures reflect missing sections.**
- [ ] **Step 3: Implement semantic React sections and real save/test interactions.**
- [ ] **Step 4: Implement the light gray, white-card, indigo/green/yellow responsive visual system matching the two references at 360–600px and 805px+.**
- [ ] **Step 5: Run component tests, typecheck, Biome, and capture Side Panel/Options screenshots through the built extension.**
- [ ] **Step 6: Compare screenshots section-by-section, correct layout/color/typography deviations, rerun checks, and commit `feat: align extension settings interface`.**

### Task 4: Reference-Aligned Page Agent and Conversation UX

**Files:**
- Refactor: `apps/extension/src/app/PageAgentApp.tsx`
- Refactor: `apps/extension/src/features/chat/ChatShell.tsx`
- Modify: `apps/extension/src/features/chat/Composer.tsx`
- Modify: `apps/extension/src/features/chat/MessageList.tsx`
- Modify: `apps/extension/src/features/chat/RunControls.tsx`
- Modify: `apps/extension/src/features/chat/Trace.tsx`
- Create: `apps/extension/src/features/chat/ConversationMenu.tsx`
- Create: `apps/extension/src/features/chat/AgentEmptyState.tsx`
- Create: `apps/extension/src/features/chat/AttachmentTray.tsx`
- Replace: `apps/extension/src/styles/tokens.css`
- Modify: `apps/extension/src/features/chat/ChatShell.test.tsx`
- Modify: `apps/extension/src/app/PageAgentApp.test.tsx`
- Modify: `apps/extension/e2e/page-shell.spec.ts`
- Modify: `apps/extension/e2e/agent-workflows.spec.ts`

**Interfaces:**
- Produces: old-product-equivalent panel controls for conversations, tools, settings, close, drag, resize, send, steer, stop, edit, regenerate, fork, speak, and artifact actions.
- Consumes: Agent source, readiness source, research source, TTS, and open-surface route.

- [ ] **Step 1: Write failing chat tests** for empty/configured states, conversation menu, message actions, tool trace, attachment tray, settings opening, and Chinese error mapping.
- [ ] **Step 2: Run focused tests and confirm failures against the current editorial shell.**
- [ ] **Step 3: Implement the functional page shell and split stateful behavior into focused components.**
- [ ] **Step 4: Implement retained visual language, drag/resize bounds, mobile bottom sheet, dark mode, reduced motion, and host-page isolation.**
- [ ] **Step 5: Extend E2E for long messages, tool calls, narrow viewport, reload restoration, and provider failures.**
- [ ] **Step 6: Run focused tests and production extension screenshots, correct visual differences, and commit `feat: restore page agent experience`.**

### Task 5: Complete Page, Research, Modification, and State Tools

**Files:**
- Modify: `apps/extension/src/content/executor.ts`
- Modify: `apps/extension/src/content/dom-actions.ts`
- Modify: `apps/extension/src/content/dom-snapshot.ts`
- Create: `apps/extension/src/content/page-modifications.ts`
- Create: `apps/extension/src/content/network-observer.ts`
- Refactor: `apps/extension/src/features/agent/tools.ts`
- Create: `apps/extension/src/features/agent/page-tools.ts`
- Create: `apps/extension/src/features/agent/research-tools.ts`
- Create: `apps/extension/src/features/agent/state-tools.ts`
- Create: `apps/extension/src/features/agent/file-tools.ts`
- Modify: `apps/extension/src/features/enhanced-control/tool.ts`
- Modify: `apps/extension/src/features/search/provider.ts`
- Modify: `apps/extension/src/features/research/routes.ts`
- Modify: `apps/extension/src/features/artifacts/service.ts`
- Modify: relevant `*.test.ts` files under the same features
- Modify: `apps/extension/e2e/agent-workflows.spec.ts`
- Modify: `apps/extension/e2e/enhanced-control.spec.ts`

**Interfaces:**
- Produces the exact approved tool names from Spec section 7 with typed Zod arguments and `ToolCapability` metadata.
- Produces document-revision-bound targets and redacted observations.
- Produces run variables, global store, cross-page mailbox, artifacts, verification, memory, and custom-skill operations owned by background storage.

- [ ] **Step 1: Add a failing registry contract test** asserting the complete exact tool-name set and capability metadata.
- [ ] **Step 2: Add failing executor tests** for strict indices, actionability, Shadow DOM/open frames where supported, stale revisions, own-UI exclusion, password redaction, modification cleanup, and network secret masking.
- [ ] **Step 3: Run the focused tests and record the expected missing-tool and behavior failures.**
- [ ] **Step 4: Implement structured page and modification commands in the content executor.**
- [ ] **Step 5: Implement research/search/network/screenshot tools using existing provider, CDP, and Artifact services.**
- [ ] **Step 6: Implement run state, cross-page, file verification, memory, custom tool, and skill registries in background-owned storage.**
- [ ] **Step 7: Implement `run_js` only through `chrome.userScripts`, with setting and grant enforcement.**
- [ ] **Step 8: Run unit/integration tests and real tool-loop E2E, then commit `feat: complete browser agent tools`.**

### Task 6: Selection, Annotation, Translation, Attachments, and Artifacts

**Files:**
- Modify: `apps/extension/src/features/research/selection-toolbar.tsx`
- Modify: `apps/extension/src/features/research/annotation-editor.tsx`
- Modify: `apps/extension/src/features/research/annotation-renderer.ts`
- Modify: `apps/extension/src/features/research/inline-agent.tsx`
- Modify: `apps/extension/src/features/research/translation.ts`
- Modify: `apps/extension/src/features/research/memory.ts`
- Modify: `apps/extension/src/features/artifacts/ArtifactView.tsx`
- Modify: `apps/extension/src/features/artifacts/preview.tsx`
- Modify: `apps/extension/src/features/chat/MessageList.tsx`
- Modify: `apps/extension/src/features/research/research.test.tsx`
- Modify: `apps/extension/src/features/artifacts/artifacts.test.tsx`
- Create: `apps/extension/e2e/research.spec.ts`

**Interfaces:**
- Produces complete selection actions, persisted annotation management, inline translation/question cards, promotion to main chat, message attachments, and safe artifact preview/download.
- Consumes dedicated translation model when configured and main model otherwise.

- [ ] **Step 1: Write failing tests** for highlight, note edit/color/delete, translation model selection, inline promotion, reload restore, attachment references, and safe previews.
- [ ] **Step 2: Run focused tests and confirm each missing behavior fails.**
- [ ] **Step 3: Implement research interactions and resilient restoration without exposing sensitive selections.**
- [ ] **Step 4: Implement attachment persistence and artifact actions without duplicating Blob payloads in messages.**
- [ ] **Step 5: Run research/artifact E2E across reload and commit `feat: complete research and artifacts`.**

### Task 7: Companion, Encrypted Backup, Diagnostics, and Google Drive

**Files:**
- Modify: `packages/contracts/src/native.ts`
- Modify: `apps/companion/src/capabilities/filesystem.ts`
- Modify: `apps/companion/src/capabilities/tts.ts`
- Modify: `apps/companion/src/capabilities/backup.ts`
- Modify: `apps/extension/src/features/companion/client.ts`
- Modify: `apps/extension/src/features/backup/export.ts`
- Modify: `apps/extension/src/features/backup/import.ts`
- Create: `apps/extension/src/features/drive/auth.ts`
- Create: `apps/extension/src/features/drive/client.ts`
- Create: `apps/extension/src/features/drive/backup.ts`
- Create: `apps/extension/src/features/drive/routes.ts`
- Modify: `apps/extension/src/features/diagnostics/export.ts`
- Modify: relevant unit tests
- Modify: `apps/extension/e2e/companion.spec.ts`
- Create: `apps/extension/e2e/drive.spec.ts`

**Interfaces:**
- Produces capability-checked Native Messaging requests for filesystem, TTS, and backup roots.
- Produces encrypted, versioned backup export/import excluding credentials by default.
- Produces Drive connect/test/disconnect/backup/restore/auto-backup routes; OAuth tokens remain trusted and excluded from backups/diagnostics.

- [ ] **Step 1: Write failing tests** for Companion capability enforcement, backup encryption/authentication, diagnostic redaction, OAuth state validation, token refresh, Drive file selection, backup, restore, and disconnect.
- [ ] **Step 2: Run focused tests and confirm failures.**
- [ ] **Step 3: Complete Companion and browser fallback behavior.**
- [ ] **Step 4: Complete encrypted backup and diagnostic boundaries.**
- [ ] **Step 5: Implement Drive OAuth and backup routes with injectable HTTP/browser adapters for deterministic tests.**
- [ ] **Step 6: Run fixture-based E2E without real external accounts or host installation and commit `feat: complete backup and companion services`.**

### Task 8: Full Browser Validation, Visual Alignment, Documentation, and Cleanup

**Files:**
- Modify: `apps/extension/e2e/fixtures/extension.ts`
- Modify: `apps/extension/playwright.config.ts`
- Modify: `README.md`
- Modify: `docs/architecture.md`
- Modify: `docs/security.md`
- Move: `web-assist-settings.jpg` to `archived/web-assist-settings.jpg`
- Remove: root `web-assist-ui.png` duplicate
- Modify: tests only when a fresh failure reveals an untested product defect

**Interfaces:**
- Produces a documented unpacked-extension path, first-run flow, capability setup, and manual stable-Chrome checklist.
- Produces no runtime dependency on archived resources and no temporary browser artifacts.

- [ ] **Step 1: Run `pnpm audit:repo`, `pnpm check`, `pnpm typecheck`, `pnpm test`, and `pnpm build`; fix every scoped failure.**
- [ ] **Step 2: Run the full built-extension E2E suite, including action behavior, settings, Agent tools, navigation, Worker recovery, research, Companion fallback, and Drive fixtures.**
- [ ] **Step 3: Capture and inspect Side Panel at 360/480/600px, Options at 805/1280px, and Page Agent at 390×844/1280×900 in empty, running, tool, error, long-message, and dark states.**
- [ ] **Step 4: Use screenshot dimensions, DOM bounding boxes, overflow checks, and direct visual inspection to correct remaining differences from the references.**
- [ ] **Step 5: Manually load the production directory in stable Chrome, click the toolbar action, configure a test Provider, and complete a page-read plus navigation workflow without extension errors.**
- [ ] **Step 6: Update documentation to describe the final product only, with one short note that `archived/` contains reference resources.**
- [ ] **Step 7: Move the settings reference into `archived/`, remove the root duplicate, and verify no compatibility, migration, or archived runtime imports remain.**
- [ ] **Step 8: Remove Playwright output, traces, screenshots, temporary Profiles, fixture servers, and stale processes; verify filesystem, listeners, sessions, and Git status.**
- [ ] **Step 9: Run the entire verification matrix fresh, inspect `git diff --check` and repository audit, review the completed diff against every spec section, and commit `feat: deliver usable Web Assist extension`.**
