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

LEDGER = "docs/upstream-source-ledger.json"
CLIENT = "../wuji-bot/tampermonkey.web-assist.js"
SERVER_ROOT = "../wuji-bot/web-assist-server/src"


def sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def source_lines(source: str) -> list[str]:
    lines = source.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    return lines


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: python3 scripts/apply-ledger-mapped.py <entries.json>")
    entries = json.load(open(sys.argv[1], encoding="utf-8"))
    ledger = json.load(open(LEDGER, encoding="utf-8"))
    client_lines = open(CLIENT, encoding="utf-8").read().split("\n")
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
                server_cache[path] = open(path, encoding="utf-8").read()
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

    json.dump(ledger, open(LEDGER, "w"), ensure_ascii=False, indent=2)
    with open(LEDGER, "a", encoding="utf-8") as fh:
        fh.write("\n")
    print(f"applied {changed}/{len(entries)} regions to mapped")


if __name__ == "__main__":
    main()
