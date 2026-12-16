# DuoFlow Native Companion (`@duoflow/companion`)

Optional Chrome Native Messaging host that gives DuoFlow explicitly scoped access to named local directories, encrypted local backups, macOS system TTS, and non-shell allowlisted local tools.

> **Platform support**: The installer script (`scripts/install-companion.mjs`) currently supports **macOS** (`~/Library/Application Support/Google/Chrome/NativeMessagingHosts/`).

## Build

```bash
pnpm --filter @duoflow/companion build
```

## Install (macOS)

```bash
node scripts/install-companion.mjs \
  --extension-id <your-extension-id> \
  --root workspace=/path/to/allowed/folder \
  --backup-root /path/to/backups
```

- `--extension-id <id>`: Chrome extension ID (for official unpacked builds, `jckbjahfnkccjblakbdfcpbbdllbdoga`).
- `--root <id>=<absolute-path>`: Repeatable named directory root accessible by Companion file tools.
- `--backup-root <path>`: Optional directory for encrypted local backups.
- `--tools-file <path>`: Optional JSON file declaring allowlisted non-shell local executables.
- `--host-bundle <path>`: Optional path to a custom built Companion bundle (defaults to `apps/companion/dist/index.js`).
- `--browser <chrome|chrome-for-testing|chromium>`: Target browser profile (defaults to `chrome`).

## Uninstall

```bash
node scripts/uninstall-companion.mjs [--browser chrome|chrome-for-testing|chromium]
```

Uninstalling removes only the Native Messaging host manifest (and the shared launcher directory once no browser manifests remain); it **never** deletes your allowed directories or backup files.
