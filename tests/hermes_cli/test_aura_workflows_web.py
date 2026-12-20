"""/api/aura/workflows/* are thin proxies to the private workflows CLI.

No pytest import (only the tmp_path fixture) so they also run on the gateway interpreter, which has no pytest.
"""
import json
import os
import sys
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

WF = "wf_0123456789ab"
WRITE = {"Origin": "http://testserver", "X-Aura-Workflow": "1"}

FAKE_CLI = r'''
import json, os, sys, time
p = json.loads(sys.stdin.read())
text = p.get("text") or ""
if text == "slow":
    time.sleep(10)
print("log line before the result")
if text == "boom":
    print(json.dumps({"error": "boom"}, ensure_ascii=False)); sys.exit(1)
if text == "soft":
    print(json.dumps({"error": "soft"})); sys.exit(0)
if text == "garbage":
    print("not json"); sys.exit(0)
if text == "crash":
    sys.exit(3)
print(json.dumps({"echo": p, "cwd": os.getcwd(), "utf8": os.environ.get("PYTHONUTF8"),
                  "pythonpath": os.environ.get("PYTHONPATH"), "flags": sys.flags.utf8_mode}, ensure_ascii=False))
'''


@contextmanager
def _client(tmp_path):
    from hermes_cli.web_routers import aura

    saved_env = {k: os.environ.get(k) for k in ("AURA_WORKFLOWS_CLI", "AURA_WORKFLOWS_PYTHON", "PYTHONPATH")}
    saved = (aura.owner, aura.WF_TIMEOUT, aura.WF_UPLOAD_MAX)
    cli = Path(tmp_path) / "workflows" / "cli.py"
    cli.parent.mkdir()
    cli.write_text(FAKE_CLI, encoding="utf-8")
    os.environ["AURA_WORKFLOWS_CLI"] = str(cli)
    os.environ["AURA_WORKFLOWS_PYTHON"] = sys.executable
    os.environ["PYTHONPATH"] = str(Path(tmp_path) / "gateway-only")  # must not leak into the CLI
    aura.owner = lambda: "founder"
    try:
        app = FastAPI()
        app.state.auth_required = True
        app.include_router(aura.router)
        session = SimpleNamespace(user_id="founder", provider="basic")

        @app.middleware("http")
        async def auth(request, call_next):
            request.state.session = session
            return await call_next(request)

        yield TestClient(app), session, cli
    finally:
        aura.owner, aura.WF_TIMEOUT, aura.WF_UPLOAD_MAX = saved
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def _ok(response):
    assert response.status_code == 200, (response.status_code, response.text)
    assert response.headers["cache-control"] == "private, no-store"
    return response.json()["echo"]


def test_workflow_routes_map_to_cli_ops(tmp_path):
    with _client(tmp_path) as (client, _, cli):
        base = "/api/aura/workflows"
        out = client.get(base).json()
        assert out["echo"] == {"op": "list"}
        assert Path(out["cwd"]).resolve() == cli.parent.resolve()
        assert out["utf8"] == "1" and out["flags"] == 1 and out["pythonpath"] is None
        assert _ok(client.get(base, params={"include_trashed": "true"})) == {"op": "list", "include_trashed": True}
        assert _ok(client.get(base + "/tools")) == {"op": "tools"}
        assert _ok(client.get(base + "/templates")) == {"op": "templates_list"}
        graph = {"nodes": [{"id": "n1", "tool": "flow.wait"}], "edges": []}
        assert _ok(client.post(base + "/templates", json={"name": "Mẫu", "graph": graph}, headers=WRITE)) == {
            "op": "templates_save", "name": "Mẫu", "graph": graph}
        assert _ok(client.get(f"{base}/{WF}")) == {"op": "get", "id": WF}
        assert _ok(client.post(base, json={"name": "Luồng", "campaign": "T1", "graph": graph}, headers=WRITE)) == {
            "op": "save", "name": "Luồng", "campaign": "T1", "graph": graph}
        assert _ok(client.post(base, json={"id": WF, "graph": graph}, headers=WRITE)) == {
            "op": "save", "id": WF, "graph": graph}
        assert _ok(client.post(base, json={"name": "L", "template_id": "tpl_1"}, headers=WRITE)) == {
            "op": "save", "name": "L", "template_id": "tpl_1"}
        assert _ok(client.post(f"{base}/{WF}/start", headers=WRITE)) == {"op": "start", "id": WF}
        body = {"action": "reschedule", "run_id": "run_1", "node_id": "n1", "at": "2026-12-21T09:00", "reason": "r"}
        assert _ok(client.post(f"{base}/{WF}/control", json=body, headers=WRITE)) == {
            "op": "control", "id": WF, "action": "reschedule", "run_id": "run_1", "node": "n1",
            "at": "2026-12-21T09:00", "reason": "r"}
        assert _ok(client.post(f"{base}/{WF}/control", json={"action": "pause"}, headers=WRITE)) == {
            "op": "control", "id": WF, "action": "pause"}
        assert client.post(f"{base}/{WF}/control", json={"action": "explode"}, headers=WRITE).status_code == 422
        assert _ok(client.post(f"{base}/{WF}/notes", json={"node_id": "n1", "text": "Ghi chú"}, headers=WRITE)) == {
            "op": "notes_add", "id": WF, "node": "n1", "text": "Ghi chú"}
        assert _ok(client.get(f"{base}/{WF}/notes")) == {"op": "notes_list", "id": WF}
        assert _ok(client.get(f"{base}/{WF}/notes", params={"node_id": "n1"})) == {
            "op": "notes_list", "id": WF, "node": "n1"}
        upload = {"node_id": "n1", "name": "ds.csv", "data_b64": "YSxi", "source_note": "Trang Vàng"}
        assert _ok(client.post(f"{base}/{WF}/files", json=upload, headers=WRITE)) == {
            "op": "files_put", "wf_id": WF, **upload}
        assert client.post(f"{base}/{WF}/files", json={"name": "x.csv"}, headers=WRITE).status_code == 422
        assert _ok(client.get(f"{base}/{WF}/files")) == {"op": "files_list", "wf_id": WF}
        assert _ok(client.get(f"{base}/{WF}/delete-preview")) == {"op": "delete_preview", "id": WF}
        assert _ok(client.post(f"{base}/{WF}/delete", json={"mode": "purge"}, headers=WRITE)) == {
            "op": "delete", "id": WF, "mode": "purge"}
        assert _ok(client.post(f"{base}/{WF}/delete", json={}, headers=WRITE)) == {
            "op": "delete", "id": WF, "mode": "trash"}
        assert client.post(f"{base}/{WF}/delete", json={"mode": "shred"}, headers=WRITE).status_code == 422
        assert _ok(client.post(f"{base}/{WF}/restore", headers=WRITE)) == {"op": "restore", "id": WF}
        for bad in ("wf_XYZ", "..%2Fetc", "wf_0123456789abc", "t_0123456789ab"):
            assert client.get(f"{base}/{bad}").status_code in (404, 422), bad
        assert client.post(base, json={"id": "../x", "graph": graph}, headers=WRITE).status_code == 422


def test_workflow_cli_errors_become_http_errors(tmp_path):
    from hermes_cli.web_routers import aura

    with _client(tmp_path) as (client, _, _cli):
        url = f"/api/aura/workflows/{WF}/notes"
        for text, status, detail in (("boom", 400, "boom"), ("soft", 400, "soft"),
                                     ("crash", 400, "Luồng việc lỗi (mã 3)"),
                                     ("garbage", 502, "Luồng việc trả kết quả không hợp lệ")):
            r = client.post(url, json={"text": text}, headers=WRITE)
            assert (r.status_code, r.json()["detail"]) == (status, detail), (text, r.text)
        aura.WF_TIMEOUT = 1
        assert client.post(url, json={"text": "slow"}, headers=WRITE).status_code == 504
        os.environ["AURA_WORKFLOWS_PYTHON"] = str(Path(_cli).parent / "missing-python.exe")
        assert client.get("/api/aura/workflows").status_code == 503


def test_workflow_routes_require_founder_and_same_origin(tmp_path):
    from hermes_cli.web_routers import aura

    with _client(tmp_path) as (client, session, _cli):
        base = "/api/aura/workflows"
        writes = [(base, {"name": "x", "graph": {}}), (base + "/templates", {"name": "x", "graph": {}}),
                  (f"{base}/{WF}/start", None), (f"{base}/{WF}/control", {"action": "pause"}),
                  (f"{base}/{WF}/notes", {"text": "x"}), (f"{base}/{WF}/delete", {"mode": "purge"}),
                  (f"{base}/{WF}/restore", None),
                  (f"{base}/{WF}/files", {"node_id": "n", "name": "a.csv", "data_b64": ""})]
        for url, body in writes:
            assert client.post(url, json=body).status_code == 403, url
            assert client.post(url, json=body, headers={"X-Aura-Workflow": "1"}).status_code == 403, url
            assert client.post(url, json=body, headers=dict(WRITE, Origin="http://evil.test")).status_code == 403
        session.user_id = "other"
        reads = [base, base + "/tools", base + "/templates", f"{base}/{WF}", f"{base}/{WF}/notes",
                 f"{base}/{WF}/files", f"{base}/{WF}/delete-preview"]
        for url in reads:
            r = client.get(url)
            assert r.status_code == 403 and "echo" not in r.text, url
        for url, body in writes:
            assert client.post(url, json=body, headers=WRITE).status_code == 403, url
        session.user_id = "founder"
        aura.WF_UPLOAD_MAX = 64
        big = {"node_id": "n1", "name": "a.csv", "data_b64": "A" * 100}
        assert client.post(f"{base}/{WF}/files", json=big, headers=WRITE).status_code == 413


def test_workflow_cli_defaults():
    from hermes_cli.web_routers import aura
    from hermes_constants import get_default_hermes_root

    saved = {k: os.environ.pop(k, None) for k in ("AURA_WORKFLOWS_CLI", "AURA_WORKFLOWS_PYTHON")}
    try:
        assert aura.workflows_cli() == Path.home() / "workspace" / "kanban-ops" / "workflows" / "cli.py"
        venv = get_default_hermes_root() / "hermes-agent" / "venv"
        assert aura.workflows_python() in (str(venv / "Scripts" / "python.exe"), str(venv / "bin" / "python"))
        os.environ["AURA_WORKFLOWS_CLI"] = "D:/x/cli.py"
        os.environ["AURA_WORKFLOWS_PYTHON"] = "D:/py/python.exe"
        assert aura.workflows_cli() == Path("D:/x/cli.py") and aura.workflows_python() == "D:/py/python.exe"
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def test_workflow_static_routes_precede_wf_id():
    from hermes_cli.web_routers import aura

    paths = [getattr(r, "path", "") for r in aura.router.routes]
    first_dynamic = paths.index("/api/aura/workflows/{wf_id}")
    assert paths.index("/api/aura/workflows/tools") < first_dynamic
    assert paths.index("/api/aura/workflows/templates") < first_dynamic
    assert json.dumps(aura.WF_ID) and aura.WF_UPLOAD_MAX >= (10 * 1024 * 1024 + 2) // 3 * 4
