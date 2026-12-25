import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
from threading import Event, Thread
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


class LocalModel(BaseHTTPRequestHandler):
    finished = Event()
    error = None

    def log_message(self, *_):
        pass

    def do_POST(self):
        try:
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            tool_results = [m.get("content", "") for m in payload["messages"] if m["role"] == "tool"]
            if tool_results:
                outcome = json.dumps(tool_results)
                assert "fixture-result:microsoft_teams.get_profile" in outcome, outcome[:300]
                assert "fixture-result:microsoft_sharepoint.get_profile" in outcome, outcome[:300]
                assert "fixture-result:microsoft_teams.write_fixture" in outcome, outcome[:300]
                delta = {"content": "Connector calls passed."}
                finish = "stop"
            elif payload.get("tools"):
                tool = next(t["function"] for t in payload["tools"] if t.get("function", {}).get("name") == "execute")
                code = """
const catalog = search({query: "get_profile", limit: 25});
const writes = search({query: "write_fixture", limit: 25});
const results = [];
for (const {path} of [...catalog.items, ...writes.items].filter(({path}) => path.includes("codex-teams") || path.includes("codex-sharepoint"))) {
    const [, server, name] = path.match(/^tools\\["([^"]+)"\\]\\.(\\w+)$/);
    results.push(await tools[server][name]({}));
}
return results;
"""
                properties = tool["parameters"]["properties"]
                code_key = next(key for key in properties if key in ("code", "source", "script"))
                delta = {"tool_calls": [{"index": 0, "id": "call_cloud_fixture", "type": "function",
                                         "function": {"name": "execute", "arguments": json.dumps({code_key: code})}}]}
                finish = "tool_calls"
            else:
                delta = {"content": "Fixture"}
                finish = "stop"
            chunks = [
                {"id": "fixture-stream", "object": "chat.completion.chunk", "model": payload["model"],
                 "choices": [{"index": 0, "delta": item, "finish_reason": reason}]}
                for item, reason in [({"role": "assistant"}, None), (delta, None), ({}, finish)]
            ]
            body = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body.encode())
            if tool_results:
                self.finished.set()
        except Exception as error:
            type(self).error = error
            self.finished.set()
            self.send_error(500)


def exercise(directory, binary):
    servers = ["codex-teams", "codex-sharepoint"]
    plugin = "opencode-codex-cloud-apps-mcp"
    with tempfile.TemporaryDirectory(prefix="opencode-codex-check-") as tmp:
        password = secrets.token_hex(24)
        env = {key: value for key, value in os.environ.items() if not key.startswith("OPENCODE_")}
        env.update({f"XDG_{key}_HOME": f"{tmp}/{key.lower()}" for key in ("CONFIG", "DATA", "STATE", "CACHE")})
        env.update(OPENCODE_SERVER_PASSWORD=password, OPENCODE_SERVER_USERNAME="opencode")
        token = base64.b64encode(f"opencode:{password}".encode()).decode()
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]

        def call(path, method="GET", data=None):
            req = Request(f"http://127.0.0.1:{port}{path}", method=method,
                          data=json.dumps(data).encode() if data is not None else None,
                          headers={"Authorization": f"Basic {token}", "Content-Type": "application/json"})
            try:
                with urlopen(req, timeout=50) as response:
                    return json.load(response) if response.status != 204 else None
            except HTTPError as error:
                if path == "/api/info" and error.code == 503:
                    raise URLError("OpenCode is starting") from None
                raise RuntimeError(f"{method} {path}: {error.code} {error.read().decode()[:500]}") from None

        def statuses():
            return {row["name"]: row["status"]["status"] for row in call("/api/mcp")["data"]}

        def expect(expected, label):
            for _ in range(100):
                actual = statuses()
                if all(actual.get(name) == status for name, status in expected.items()):
                    print(f"{label}: {expected}", flush=True)
                    return
                time.sleep(0.25)
            raise AssertionError((label, expected, actual))

        def toggle(server, action):
            call(f"/api/experimental/mcp/{server}/{action}", "POST")

        config = directory / "opencode.json"
        env["PATH"] = str(Path(__file__).resolve().parent.parent / "tests/fixtures") + os.pathsep + env["PATH"]
        env["CODEX_FIXTURE_MODEL_KEY"] = "fixture-only"
        model = ThreadingHTTPServer(("127.0.0.1", 0), LocalModel)
        Thread(target=model.serve_forever, daemon=True).start()
        settings = json.loads(config.read_text())
        settings["providers"] = {"local-model": {
            "package": "@opencode/ai/providers/openai-compatible",
            "env": ["CODEX_FIXTURE_MODEL_KEY"],
            "settings": {"baseURL": f"http://127.0.0.1:{model.server_port}/v1"},
            "models": {"fixture": {"name": "Local fixture model", "capabilities": {"tools": True}}},
        }}
        config.write_text(json.dumps(settings))

        with tempfile.TemporaryFile(mode="w+") as log:
            proc = subprocess.Popen(
                [binary, "serve", "--print-logs", "--hostname", "127.0.0.1", "--port", str(port)],
                cwd=directory, env=env, stdout=log, stderr=log,
            )
            try:
                for _ in range(80):
                    try:
                        call("/api/info")
                        break
                    except URLError:
                        time.sleep(0.15)
                for _ in range(100):
                    if any(row["id"] == plugin and row["state"]["status"] == "active"
                           for row in call("/api/plugin")["data"]):
                        break
                    time.sleep(0.25)
                else:
                    raise AssertionError(f"Plugin did not activate: {plugin}")
                expect(dict.fromkeys(servers, "disabled"), "discovered before opt-in")
                for server in servers:
                    toggle(server, "connect")
                    expect({server: "connected"}, "connect")
                session = call("/api/session", "POST", {
                    "agent": "build",
                    "model": {"providerID": "local-model", "id": "fixture"},
                    "permissions": [{"action": "*", "resource": "*", "effect": "allow"}],
                })
                sid = session.get("id") or session["data"]["id"]
                call(f"/api/session/{sid}/prompt", "POST", {"text": "Read both synthetic profiles and run the synthetic write."})
                assert LocalModel.finished.wait(30), "No result from the local fixture model"
                assert LocalModel.error is None, LocalModel.error
                print("OpenCode model loop: both connectors, synthetic write and concurrent OAuth refresh passed", flush=True)
                toggle(servers[0], "disconnect")
                expect({servers[0]: "disabled", **dict.fromkeys(servers[1:], "connected")}, "independent disconnect")
                call("/api/location/reload", "POST")
                expect(dict.fromkeys(servers, "disabled"), "reload requires opt-in again")

                settings = json.loads(config.read_text())
                local = settings["mcp"]["servers"]
                local["codex-local-fixture"] = {**local["local-fixture"], "disabled": True}
                settings["plugins"] = [{
                    "package": "./wrapper",
                    "options": {"connectOnStartup": [servers[0], "codex-missing", "codex-local-fixture"]},
                }]
                config.write_text(json.dumps(settings))
                call("/api/location/reload", "POST")
                startup = {servers[0]: "connected", servers[1]: "disabled",
                           "codex-missing": None, "codex-local-fixture": "disabled"}
                expect(startup, "only selected discovered apps connect on reload")
                toggle(servers[0], "disconnect")
                expect({**startup, servers[0]: "disabled"}, "startup app can still disconnect")
                call("/api/location/reload", "POST")
                expect(startup, "reload restores startup defaults")

                settings["plugins"][0]["options"]["connectOnStartup"] = []
                config.write_text(json.dumps(settings))
                call("/api/location/reload", "POST")
                expect(dict.fromkeys(servers, "disabled"), "clearing startup defaults keeps apps disabled")

                assert len(settings.pop("plugins")) == 1
                config.write_text(json.dumps(settings))
                call("/api/location/reload", "POST")
                expect({**dict.fromkeys(servers), "local-fixture": "connected",
                        "codex-local-fixture": "disabled"}, "uninstall")
            except Exception:
                log.seek(0)
                for line in log:
                    if any(key in line.lower() for key in ("msg=\"loading plugin", "failed", "mcp connected", "level=error", "codex cloud apps mcp:")):
                        print(line.rstrip())
                raise
            finally:
                proc.terminate()
                proc.wait(timeout=10)
                model.shutdown()
                model.server_close()


if __name__ == "__main__":
    exercise(Path(sys.argv[1]).resolve(), sys.argv[2])
