#!/usr/bin/env bash
set -euo pipefail

export DISPLAY="${DISPLAY:-:99}"
export SCREEN_WIDTH="${SCREEN_WIDTH:-1440}"
export SCREEN_HEIGHT="${SCREEN_HEIGHT:-900}"

if [[ -z "${VNC_PASSWORD:-}" ]]; then
  echo "[duoflow-browser] ERROR: VNC_PASSWORD must be set (fail-closed)." >&2
  exit 1
fi

# 1. Configure x11vnc password file
mkdir -p /home/browser/.vnc
if (( ${#VNC_PASSWORD} > 8 )); then
  echo "[duoflow-browser] WARNING: classic VNC RFB passwords are truncated to 8 characters by x11vnc." >&2
fi
x11vnc -storepasswd "${VNC_PASSWORD}" /home/browser/.vnc/passwd >/dev/null
chown -R browser:browser /home/browser/.vnc
chmod 600 /home/browser/.vnc/passwd

# 2. Ensure persistent Chrome profile directory permissions and clear stale locks
mkdir -p /data/chrome-profile /var/lib/duoflow-crx
rm -f /data/chrome-profile/SingletonLock /data/chrome-profile/SingletonSocket /data/chrome-profile/SingletonCookie
chown -R browser:browser /data/chrome-profile /var/lib/duoflow-crx

# 3. Auto-pack /opt/duoflow-extension into a CRX3 with a persistent signing key so
#    official Google Chrome Stable auto-installs it via ExtensionInstallForcelist
#    with zero manual clicks and zero developer-mode prompts.
EXT_ID=""
EXT_VERSION="0.0.0"
if [[ -f /opt/duoflow-extension/manifest.json ]]; then
  rm -rf /tmp/duoflow-ext-src /tmp/duoflow-ext-src.crx /tmp/duoflow-ext-src.pem
  cp -r /opt/duoflow-extension /tmp/duoflow-ext-src
  python3 - << 'PYEOF'
import json, pathlib
m_path = pathlib.Path("/tmp/duoflow-ext-src/manifest.json")
m = json.loads(m_path.read_text(encoding="utf-8"))
m.pop("key", None)
m_path.write_text(json.dumps(m, indent=2), encoding="utf-8")
PYEOF
  chown -R browser:browser /tmp/duoflow-ext-src

  PEM_PATH="/data/chrome-profile/.duoflow-crx-key.pem"
  if [[ -f "${PEM_PATH}" ]]; then
    su -s /bin/bash browser -c "google-chrome-stable --no-sandbox --pack-extension=/tmp/duoflow-ext-src --pack-extension-key=${PEM_PATH}" >/dev/null
  else
    su -s /bin/bash browser -c "google-chrome-stable --no-sandbox --pack-extension=/tmp/duoflow-ext-src" >/dev/null
    mv /tmp/duoflow-ext-src.pem "${PEM_PATH}"
    chmod 600 "${PEM_PATH}"
    chown browser:browser "${PEM_PATH}"
  fi

  mv /tmp/duoflow-ext-src.crx /var/lib/duoflow-crx/duoflow.crx
  chmod 644 /var/lib/duoflow-crx/duoflow.crx

  read -r EXT_ID EXT_VERSION < <(python3 - << 'PYEOF'
import json, pathlib, struct

def read_varint(buf, pos):
    val, shift = 0, 0
    while True:
        b = buf[pos]
        pos += 1
        val |= (b & 0x7F) << shift
        if not (b & 0x80):
            return val, pos
        shift += 7

def parse_fields(buf):
    pos, out = 0, {}
    while pos < len(buf):
        tag, pos = read_varint(buf, pos)
        field_num, wire_type = tag >> 3, tag & 7
        if wire_type == 0:
            v, pos = read_varint(buf, pos)
            out.setdefault(field_num, []).append(v)
        elif wire_type == 2:
            ln, pos = read_varint(buf, pos)
            out.setdefault(field_num, []).append(buf[pos:pos+ln])
            pos += ln
        else:
            break
    return out

crx = pathlib.Path("/var/lib/duoflow-crx/duoflow.crx").read_bytes()
assert crx[:4] == b"Cr24"
ver, hdr_len = struct.unpack("<II", crx[4:12])
assert ver == 3
hdr = parse_fields(crx[12:12+hdr_len])
signed = parse_fields(hdr[10000][0])
crx_id_bytes = signed[1][0]
ext_id = "".join(chr(ord("a") + ((b >> 4) & 0xF)) + chr(ord("a") + (b & 0xF)) for b in crx_id_bytes)
manifest = json.loads(pathlib.Path("/tmp/duoflow-ext-src/manifest.json").read_text(encoding="utf-8"))
print(ext_id, manifest.get("version", "0.0.0"))
PYEOF
  )

  cat > /var/lib/duoflow-crx/update.xml << XMLEOF
<?xml version='1.0' encoding='UTF-8'?>
<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>
  <app appid='${EXT_ID}'>
    <updatecheck codebase='http://127.0.0.1:8788/duoflow.crx' version='${EXT_VERSION}' />
  </app>
</gupdate>
XMLEOF
  chmod 644 /var/lib/duoflow-crx/update.xml
  rm -rf /tmp/duoflow-ext-src
  echo "[duoflow-browser] Packed DuoFlow CRX: id=${EXT_ID} version=${EXT_VERSION}"
else
  echo "[duoflow-browser] WARNING: /opt/duoflow-extension/manifest.json not found. Run 'pnpm --filter @duoflow/extension build' on the host before starting." >&2
fi

# 4. Generate Chrome Enterprise Managed Policy (ExtensionInstallForcelist + ProxySettings + chrome.storage.managed)
export DUOFLOW_RESOLVED_EXT_ID="${EXT_ID}"
python3 - << 'PYEOF'
import json, os, pathlib

PINNED_EXT_ID = "jckbjahfnkccjblakbdfcpbbdllbdoga"
RESOLVED_EXT_ID = os.environ.get("DUOFLOW_RESOLVED_EXT_ID", "").strip()

policy = {
    "DeveloperToolsAvailability": 1,
    "DefaultBrowserSettingEnabled": False,
    "PasswordManagerEnabled": False,
    "MetricsReportingEnabled": False,
    "TranslateEnabled": False,
}

if RESOLVED_EXT_ID:
    policy["ExtensionInstallForcelist"] = [
        f"{RESOLVED_EXT_ID};http://127.0.0.1:8788/update.xml"
    ]
    policy["ExtensionInstallAllowlist"] = [RESOLVED_EXT_ID, PINNED_EXT_ID]
    policy["ExtensionInstallSources"] = ["http://127.0.0.1/*"]

proxy_server = os.environ.get("CHROME_PROXY_SERVER", "").strip()
if proxy_server:
    policy["ProxySettings"] = {
        "ProxyMode": "fixed_servers",
        "ProxyServer": proxy_server,
        "ProxyBypassList": os.environ.get(
            "CHROME_PROXY_BYPASS_LIST",
            "localhost;127.0.0.1;duoflow-server",
        ).strip(),
    }

managed = {}
rev = os.environ.get("DUOFLOW_BOOTSTRAP_REVISION", "").strip()
if rev:
    managed["bootstrapRevision"] = rev

llm_url = os.environ.get("DUOFLOW_LLM_BASE_URL", "").strip()
llm_model = os.environ.get("DUOFLOW_LLM_MODEL", "").strip()
if llm_url and llm_model:
    provider = {
        "name": os.environ.get("DUOFLOW_LLM_NAME", "Managed Default").strip() or "Managed Default",
        "kind": os.environ.get("DUOFLOW_LLM_KIND", "openai-compatible").strip() or "openai-compatible",
        "baseUrl": llm_url,
        "model": llm_model,
    }
    api_key = os.environ.get("DUOFLOW_LLM_API_KEY", "").strip()
    if api_key:
        provider["apiKey"] = api_key
    managed["provider"] = provider

server_url = os.environ.get("DUOFLOW_SERVER_URL", "").strip()
token = os.environ.get("DUOFLOW_TOKEN", "").strip()
if server_url:
    managed["server"] = {
        "url": server_url,
        "authMode": "token",
        "token": token,
    }
    managed["remoteControl"] = {
        "enabled": True,
        "clientName": os.environ.get("DUOFLOW_CLIENT_NAME", "DuoFlow Browser Node").strip() or "DuoFlow Browser Node",
    }
    managed["agent"] = {
        "executionMode": "autonomous",
        "fullAccessEnabled": True,
    }
    managed["browserControlEnabled"] = True
    managed["pageSourceEnabled"] = True
    managed["enhancedControlEnabled"] = True
    managed["agentOperationPointerEnabled"] = (
        os.environ.get("DUOFLOW_AGENT_OPERATION_POINTER", "").strip().lower()
        in ("1", "true", "yes", "on")
    )

anysearch_key = os.environ.get("DUOFLOW_ANY_SEARCH_KEYS", "").strip()
if anysearch_key:
    managed["search"] = {
        "provider": "anysearch",
        "apiKey": anysearch_key,
    }

if managed:
    ext_map = {PINNED_EXT_ID: managed}
    if RESOLVED_EXT_ID:
        ext_map[RESOLVED_EXT_ID] = managed
    policy["3rdparty"] = {"extensions": ext_map}

out_dir = pathlib.Path("/etc/opt/chrome/policies/managed")
out_dir.mkdir(parents=True, exist_ok=True)
policy_path = out_dir / "duoflow.json"
policy_path.write_text(json.dumps(policy, indent=2), encoding="utf-8")
os.chmod(policy_path, 0o640)
try:
    import grp
    os.chown(policy_path, 0, grp.getgrnam("browser").gr_gid)
except KeyError:
    pass
PYEOF

# 5. Launch supervisord (Xvfb + crx-server + openbox + x11vnc + noVNC + Google Chrome Stable)
exec /usr/bin/supervisord -n -c /etc/supervisor/supervisord.conf
