# Web Assist 6ce2dc2 Realignment Design

## Status and baseline

- Approved continuation of the existing Chrome MV3 alignment architecture.
- Upstream repository revision: `6ce2dc2de933035d52beb8793036dc5bc221d922` (the Client behavior increment remains from ancestor `a3e6a5c`).
- Client metadata/file: `0.23.1` / `bc744fc9cfdefa2d0af7faf16783e009df946ad733a03780719298f770b80a7a`.
- Server version/file: `0.7.0` / `91e410390b866978a3b3785e687cb93bbd862a1d1801d294416c2ffbd29d3fda`.
- UI reference: `tampermonkey.web-assist-ui.png` / `7bf62b5d575fafc3e5c25bceae7b1d642277e728bc1176097d744d22363f58df`.
- Upstream Web Assist behavior-test corpus: 38 files, including the current Server security contract. Its deterministic manifest digest is `dad329f2cce144b4dd3504e382e030aa91b7cf81b9194251ec1d91b23743f8a2`.
- The upstream client still declares internal `SCRIPT_VERSION=0.23.0`; this remains an explicit warning.

## Incremental findings

The Client file hash has not changed since the previous acceptance. Revision `a3e6a5c` commits the already-reviewed Client behavior increment: transactional clip rollback, stale bound-conversation state, canonical Inline draft restoration, pointer fallback for zero-size anchors, persistent notices, viewport clamping, collision avoidance, keyboard semantics and touch geometry. The extension already has focused implementations and tests for each behavior, so this pass must verify rather than duplicate them.

A new untracked upstream test, `test/tampermonkey.web-assist.server.security.test.mjs`, accompanies Server `0.7.0` and defines six acceptance cases:

1. every JSON API response, including authentication failures, declares `Cache-Control: no-store`;
2. authentication configuration files cannot be read or overwritten by file tools;
3. each authenticated user has an isolated file root;
4. symlinks cannot escape the authenticated user's file root;
5. fetch and fetch-batch reject localhost, private, link-local and reserved targets, including DNS resolution and every redirect hop;
6. request logging never includes file bodies or configuration secrets.

The live security corpus subsequently added fail-closed handling for an explicit empty or missing authentication file, dangling-symlink write rejection, an IPv6 global-unicast `2000::/3` allow boundary with IANA public exceptions, and an absolute deadline covering DNS plus continuously streaming bodies. These are part of the same pinned acceptance boundary.

The `0.7.0` implementation also changes fetch behavior: text responses are truncated to the requested byte cap with an explicit `truncated` flag, and up to five redirects are allowed only after the new target has passed the same URL, DNS and IP checks. The TypeScript Server reproduces this wire behavior while preserving DNS pinning, credential rejection, a 2 MiB hard cap and one timeout budget across the entire redirect chain.

## Design

### Provenance audit

The upstream audit will continue parsing Client/Server behavior, tools, settings, routes and hashes. It will additionally accept a UI reference path and upstream behavior-test directory, report their hashes, and reject drift against pinned values. The test-corpus digest is calculated from sorted relative paths plus the SHA-256 of each file, so adding, removing or editing a Web Assist behavior test changes the baseline without exposing test contents or secrets.

Repository HEAD is reported in documentation but is not the only gate: dirty Web Assist files and tests are intentionally part of the current product baseline. The file and corpus hashes remain authoritative.

### Server security parity

The TypeScript Server remains stricter than the userscript Server. Existing root confinement, per-user storage roots, private-address validation, DNS pinning and redacted errors are reused. Focused integration tests reproduce the six security cases through real HTTP routes. Fetch redirects are handled in the owning HTTP module as a bounded, per-hop revalidation loop rather than delegated to an ambient fetch implementation. Sensitive authentication files are rejected before generic root-confinement errors so the HTTP status and user-facing contract match upstream without exposing the file path. No userscript compatibility branch is added.

### UI and Chrome-native upgrades

The UI reference hash becomes part of the audit, while real screenshot acceptance remains behavioral: same hierarchy, dimensions, responsive state, focus semantics and interaction model. Chrome-native sections may extend page height but must reuse the same tokens and layout grammar.

Existing native upgrades remain first-class: persistent browser supervisor, tabs/windows/groups control, Page Source Workspace, CDP capture, notifications, `chrome.userScripts`, Remote Control and Native Companion. Platform limits for protected Chrome pages remain explicit.

## Acceptance

- Upstream Client/Server/UI/test-corpus hashes are current at both start and finish.
- All five `a3e6a5c` Client behavior groups have focused extension evidence.
- All upstream Server security cases, global-unicast IPv6 policy, absolute fetch deadline, bounded redirect handling and byte-accurate text truncation pass against the TypeScript Server.
- Typecheck, Biome, all workspace tests, build, repository audit and `git diff --check` pass.
- Independent headless unpacked-extension E2E and screenshot review pass; no daily Chrome is used.
- Standards and Spec reviews report no unresolved Critical or High finding.
- Temporary profiles, hosts, servers, ports and ad hoc artifacts are removed; `todo.md` and `archived/` remain untouched.
