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

- `--extension-id`: Chrome extension ID (for official unpacked builds, `jckbjahfnkccjblakbdfcpbbdllbdoga`).
- `--root <name>=<path>`: Repeatable named directory root accessible by Companion file tools.
- `--backup-root <path>`: Optional directory for encrypted local backups.
- `--browser <chrome|chromium|canary|cft>`: Target browser profile (defaults to `chrome`).

## Uninstall

```bash
node scripts/install-companion.mjs --uninstall
```

Uninstalling removes only the Native Messaging host manifest and launcher script; it **never** deletes your allowed directories or backup files.
