"""Reject retired brand bytes in files, embedded images and release archives."""

import argparse
import base64
import binascii
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sys
import tarfile
from urllib.parse import unquote
import zipfile

ROOT = Path(__file__).resolve().parent.parent
MAX_MEMBER = 64 * 1024 * 1024
MAX_ARCHIVE = 512 * 1024 * 1024
TEXT = {".js", ".mjs", ".cjs", ".ts", ".tsx", ".html", ".svg", ".css", ".md", ".json", ".py", ".txt", ".map"}
SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", ".cache", ".ssh", ".playwright-cli", "artifacts"}
SKIP_PREFIXES = (("deploy", "browser-node", "data"),)
PRIVATE = {"auth-users", "auth-users.json", "credentials", "credentials.json", "secrets", "secrets.json", ".npmrc"}


def private(name):
    parts = Path(name).parts
    if any(parts[: len(prefix)] == prefix for prefix in SKIP_PREFIXES):
        return True
    return any(part in SKIP_DIRS or part in PRIVATE or part.startswith(".env") or part.endswith((".key", ".pem")) for part in parts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("roots", nargs="*", type=Path, default=[ROOT])
    args = parser.parse_args()
    retired = {item["sha256"]: item["description"] for item in json.loads((ROOT / "scripts/retired-branding.json").read_text())}
    findings = []
    counters = {"files": 0, "archives": 0, "members": 0}

    def check_bytes(label, data):
        reason = retired.get(hashlib.sha256(data).hexdigest())
        if not reason and data.lstrip().startswith(b"<svg"):
            reason = retired.get(hashlib.sha256(data.strip()).hexdigest())
        if reason:
            findings.append({"path": label, "retired": reason})

    def inspect(label, name, data, depth=0):
        check_bytes(label, data)
        if depth > 4:
            raise ValueError("Archive nesting limit exceeded: " + label)
        if Path(name).suffix.lower() in TEXT:
            text = data.decode("utf-8", errors="replace")
            for match in re.finditer(r"data:image/[\w.+-]+(?:;[\w.+-]+=[\w.+-]+)*;base64,([A-Za-z0-9+/]+={0,2})", text):
                try:
                    decoded = base64.b64decode(match[1], validate=True)
                except binascii.Error:
                    continue  # Source fixtures may contain incomplete data URLs.
                check_bytes(label + "#embedded-image", decoded)
            for match in re.finditer(r"<svg\b.*?</svg>", text, re.S):
                check_bytes(label + "#inline-svg", unquote(match[0]).encode())
            for match in re.finditer(r'data:image/svg\+xml(?:;charset=[^,;\s]+)?,([^\s"`]+)', text):
                decoded = unquote(match[1])
                if decoded.startswith("<svg") and "</svg>" in decoded:
                    check_bytes(label + "#svg-url", decoded[:decoded.index("</svg>") + 6].encode())
        if data.startswith((b"PK\x03\x04", b"PK\x05\x06")):
            counters["archives"] += 1
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                total = 0
                for member in archive.infolist():
                    if member.is_dir() or private(member.filename):
                        continue
                    total += member.file_size
                    if member.file_size > MAX_MEMBER or total > MAX_ARCHIVE:
                        raise ValueError("Archive size limit exceeded: " + label)
                    counters["members"] += 1
                    inspect(label + "!" + member.filename, member.filename, archive.read(member), depth + 1)
        elif name.endswith((".tar", ".tar.gz", ".tgz", ".tar.xz", ".txz", ".tar.bz2", ".tbz2")) or data[257:262] == b"ustar":
            counters["archives"] += 1
            with tarfile.open(fileobj=io.BytesIO(data), mode="r:*") as archive:
                total = 0
                for member in archive:
                    if not member.isfile() or private(member.name):
                        continue
                    total += member.size
                    if member.size > MAX_MEMBER or total > MAX_ARCHIVE:
                        raise ValueError("Archive size limit exceeded: " + label)
                    counters["members"] += 1
                    with archive.extractfile(member) as payload:
                        inspect(label + "!" + member.name, member.name, payload.read(), depth + 1)

    for root in args.roots:
        root = root.resolve(strict=True)
        for directory, dirs, files in os.walk(root, followlinks=False):
            dirs[:] = [
                name
                for name in dirs
                if not private((Path(directory) / name).relative_to(root))
                and not (Path(directory) / name).is_symlink()
            ]
            for name in files:
                path = Path(directory) / name
                if private(path.relative_to(root)) or path.is_symlink():
                    continue
                counters["files"] += 1
                if path.stat().st_size > MAX_ARCHIVE:
                    raise ValueError("File size limit exceeded: " + str(path))
                inspect(str(path), name, path.read_bytes())
    print(json.dumps({"ok": not findings, **counters, "retiredMatches": findings}, ensure_ascii=False, indent=2))
    return 1 if findings else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, zipfile.BadZipFile, tarfile.TarError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
