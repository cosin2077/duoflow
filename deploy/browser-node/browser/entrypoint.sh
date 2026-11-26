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
x11vnc -storepasswd "${VNC_PASSWORD}" /home/browser/.vnc/passwd >/dev/null
chown -R browser:browser /home/browser/.vnc
chmod 600 /home/browser/.vnc/passwd

# 2. Ensure persistent Chrome profile directory permissions and clear stale locks
mkdir -p /data/chrome-profile
rm -f /data/chrome-profile/SingletonLock /data/chrome-profile/SingletonSocket /data/chrome-profile/SingletonCookie
chown -R browser:browser /data/chrome-profile

# 3. Generate Chrome Enterprise Managed Policy (chrome.storage.managed) for DuoFlow
# Extension ID is pinned by manifest.key in apps/extension/wxt.config.ts
python3 - << 'PYEOF'
import json, os, pathlib

EXT_ID = "jckbjahfnkccjblakbdfcpbbdllbdoga"
policy = {
    "DeveloperToolsAvailability": 1,
    "DefaultBrowserSettingEnabled": False,
    "PasswordManagerEnabled": False,
    "MetricsReportingEnabled": False,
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
    managed["browserControlEnabled"] = True

if managed:
    policy["3rdparty"] = {
        "extensions": {
            EXT_ID: managed
        }
    }

out_dir = pathlib.Path("/etc/opt/chrome/policies/managed")
out_dir.mkdir(parents=True, exist_ok=True)
(out_dir / "duoflow.json").write_text(json.dumps(policy, indent=2), encoding="utf-8")
os.chmod(out_dir / "duoflow.json", 0o644)
PYEOF

# 4. Launch supervisord (Xvfb + openbox + x11vnc + noVNC + Google Chrome Stable)
exec /usr/bin/supervisord -n -c /etc/supervisor/supervisord.conf
