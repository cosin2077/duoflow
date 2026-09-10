#!/usr/bin/env python3
"""Apply review-agent mapped entries to docs/upstream-source-ledger.json.

Usage: python3 scripts/apply-ledger-mapped.mjs <entries.json>
Each entry: {id, upstreamSymbols[], extensionPaths[], testPaths[], reviewNotes}
sourceSha256 is recomputed from the current upstream source (client slice or
whole server file), so a stale entry is rejected rather than silently applied.
"""
import hashlib
import json
import sys
import time
from pathlib import Path

LEDGER = "docs/upstream-source-ledger.json"
CLIENT = "../web-assist-server/userscript/tampermonkey.web-assist.js"
SERVER_ROOT = "../web-assist-server/src"


def sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def source_lines(source: str) -> list[str]:
    lines = source.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    return lines


def read_stable_text(path: str, attempts: int = 10) -> str:
    previous: str | None = None
    for attempt in range(attempts):
        current = Path(path).read_text(encoding="utf-8")
        if current == previous:
            return current
        previous = current
        if attempt + 1 < attempts:
            time.sleep(0.02)
    raise RuntimeError(f"{path} did not stabilize after {attempts} reads")


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: python3 scripts/apply-ledger-mapped.py <entries.json>")
    entries = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    ledger = json.loads(Path(LEDGER).read_text(encoding="utf-8"))
    client_lines = read_stable_text(CLIENT).split("\n")
    server_cache: dict[str, str] = {}
    by_id = {r["id"]: r for r in ledger["regions"]}

    changed = 0
    for entry in entries:
        region = by_id.get(entry["id"])
        if region is None:
            print(f"  !! missing region: {entry['id']}")
            continue
        if region["file"] == "client":
            source = "\n".join(
                client_lines[region["startLine"] - 1 : region["endLine"]]
            )
        else:
            relative = region["file"].removeprefix("server/") + ".ts"
            path = f"{SERVER_ROOT}/{relative}"
            if path not in server_cache:
                server_cache[path] = read_stable_text(path)
            source = "\n".join(source_lines(server_cache[path]))
        expected_sha = sha256(source)
        if region.get("sourceSha256") != expected_sha:
            print(
                f"  !! stale sha for {region['id']}: expected {expected_sha[:12]}, "
                f"found {region.get('sourceSha256','')[:12]}"
            )
            continue
        region["status"] = "mapped"
        region["upstreamSymbols"] = entry.get("upstreamSymbols", [])
        region["extensionPaths"] = entry.get("extensionPaths", [])
        region["testPaths"] = entry.get("testPaths", [])
        region["reviewNotes"] = entry.get("reviewNotes", "")
        changed += 1

    Path(LEDGER).write_text(
        json.dumps(ledger, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"applied {changed}/{len(entries)} regions to mapped")


if __name__ == "__main__":
    main()
