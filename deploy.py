#!/usr/bin/env python3
"""Generic chassis deploy: reads deploy.json beside this file
{script_name, vars: {NAME: value}} and uploads worker.js to that
workers.dev script via the Cloudflare API (registered custom.cloudflare
surrogate credential), enables the workers.dev subdomain, and sets the
ADMIN_SECRET worker secret from ~/.config/cah-api-tiers-admin-secret
(the fleet value; never printed, only its length).

Usage: python3 deploy.py   (run from the server project directory;
copy this file into the project first, with its deploy.json)
"""
import io
import json
import os
import sys
import urllib.request
import uuid

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request

BASE = "https://api.cloudflare.com/client/v4"
ACCOUNT_ID = "e8ad89a2576096f90b76be3f8f562dbf"
HERE = os.path.dirname(os.path.abspath(__file__))
ADMIN_SECRET_FILE = os.path.expanduser("~/.config/cah-api-tiers-admin-secret")

with open(os.path.join(HERE, "deploy.json")) as f:
    CFG = json.load(f)
SCRIPT_NAME = CFG["script_name"]
PLAIN_VARS = CFG.get("vars", {})


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused")


def api(method, path, data=None, content_type="application/json"):
    url = BASE + path
    if isinstance(data, (bytes, bytearray)):
        body = bytes(data)
    elif data is not None:
        body = json.dumps(data).encode()
    else:
        body = None
    req = urllib.request.Request(url, data=body, method=method)
    if body is not None and content_type:
        req.add_header("Content-Type", content_type)
    add_surrogate_to_request(req, "custom.cloudflare",
                             allowed_hosts=["api.cloudflare.com"])
    # Local adaptation (2026-12-28): this VM's egress proxy drops
    # Python-TLS connections to api.cloudflare.com (RemoteDisconnected
    # on every urllib call, GET included) while curl succeeds. Same
    # API, same surrogate credential, transported via curl. The
    # surrogate header travels in a curl config file, never argv.
    import subprocess, tempfile
    auth = req.get_header("Authorization")
    cfg_lines = []
    if auth:
        cfg_lines.append('header = "Authorization: %s"' % auth.replace('"', ""))
    if body is not None and content_type:
        cfg_lines.append('header = "Content-Type: %s"' % content_type)
    with tempfile.NamedTemporaryFile("w", suffix=".curlrc", delete=False) as cf:
        cf.write("\n".join(cfg_lines) + "\n")
        cfg_path = cf.name
    body_path = None
    try:
        cmd = ["curl", "-s", "-K", cfg_path, "-X", method, "-w", "\n%{http_code}"]
        if body is not None:
            with tempfile.NamedTemporaryFile("wb", delete=False) as bf:
                bf.write(body)
                body_path = bf.name
            cmd += ["--data-binary", "@" + body_path]
        cmd.append(url)
        out = subprocess.run(cmd, capture_output=True, timeout=180)
        text = out.stdout.decode("utf-8", "replace")
        payload, _, code = text.rpartition("\n")
        status = int(code) if code.strip().isdigit() else 0
        try:
            return status, json.loads(payload)
        except Exception:
            return status, {"raw": payload[:500]}
    finally:
        for p in (cfg_path, body_path):
            if p:
                try: os.unlink(p)
                except OSError: pass


def build_multipart(metadata, script_text):
    boundary = "----chassis" + uuid.uuid4().hex
    buf = io.BytesIO()

    def part(name, filename, ctype, content):
        buf.write(f"--{boundary}\r\n".encode())
        disp = f'Content-Disposition: form-data; name="{name}"'
        if filename:
            disp += f'; filename="{filename}"'
        buf.write(disp.encode() + b"\r\n")
        buf.write(f"Content-Type: {ctype}\r\n\r\n".encode())
        buf.write(content)
        buf.write(b"\r\n")

    part("metadata", None, "application/json", json.dumps(metadata).encode())
    part("worker.js", "worker.js", "application/javascript+module",
         script_text.encode())
    buf.write(f"--{boundary}--\r\n".encode())
    return buf.getvalue(), f"multipart/form-data; boundary={boundary}"


def step(msg):
    print("==", msg, flush=True)


def main():
    step("worker upload")
    with open(os.path.join(HERE, "worker.js")) as f:
        script_text = f.read()
    bindings = [
        {"type": "plain_text", "name": k, "text": v}
        for k, v in PLAIN_VARS.items()
    ]
    bindings.append({"type": "durable_object_namespace", "name": "TOOL_STATS",
                     "class_name": "ToolStats"})
    for d1 in CFG.get("d1", []):
        bindings.append({"type": "d1", "name": d1["binding"],
                         "database_name": d1.get("database_name", ""),
                         "database_id": d1["database_id"]})
    for svc in CFG.get("services", []):
        bindings.append({"type": "service", "name": svc["binding"],
                         "service": svc["service"]})
    metadata = {
        "main_module": "worker.js",
        "compatibility_date": "2025-01-01",
        "bindings": bindings,
        "migrations": {"new_sqlite_classes": ["ToolStats"]},
    }
    body, ctype = build_multipart(metadata, script_text)
    s, r = api("PUT", f"/accounts/{ACCOUNT_ID}/workers/scripts/{SCRIPT_NAME}",
               data=body, content_type=ctype)
    print("upload status", s, json.dumps(r)[:400])
    if not r.get("success") and "10074" in json.dumps(r):
        # Redeploy: the ToolStats DO class already exists, so the
        # new-class migration must be omitted on later uploads.
        print("retrying upload without DO migration (redeploy)")
        metadata.pop("migrations", None)
        body, ctype = build_multipart(metadata, script_text)
        s, r = api("PUT", f"/accounts/{ACCOUNT_ID}/workers/scripts/{SCRIPT_NAME}",
                   data=body, content_type=ctype)
        print("upload status", s, json.dumps(r)[:400])
    if not r.get("success"):
        sys.exit("worker upload failed")

    step("workers.dev subdomain")
    s, r = api("POST",
               f"/accounts/{ACCOUNT_ID}/workers/scripts/{SCRIPT_NAME}/subdomain",
               data={"enabled": True, "previews_enabled": False})
    print("subdomain status", s, json.dumps(r)[:400])
    if not r.get("success"):
        sys.exit("workers.dev enable failed")

    step("admin secret")
    with open(ADMIN_SECRET_FILE) as f:
        secret_value = f.read().strip()
    assert len(secret_value) >= 32, "admin secret file looks wrong"
    s, r = api("PUT",
               f"/accounts/{ACCOUNT_ID}/workers/scripts/{SCRIPT_NAME}/secrets",
               data={"name": "ADMIN_SECRET", "text": secret_value,
                     "type": "secret_text"})
    print("secret status", s, "name ADMIN_SECRET len", len(secret_value),
          "success", r.get("success"))
    if not r.get("success"):
        sys.exit("secret set failed")
    print(f"done — verify: curl https://{SCRIPT_NAME}.jzeichner.workers.dev/health")


if __name__ == "__main__":
    main()
