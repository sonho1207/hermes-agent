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


FILE = "file_0123456789ab"
MEDIA = f"/api/aura/workflows/{WF}/media/{FILE}"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + bytes(range(64))
JPEG = b"\xff\xd8\xff\xe0" + bytes(range(64))
WEBP = b"RIFF\x24\x00\x00\x00WEBPVP8 " + bytes(range(64))


@contextmanager
def _media(tmp_path, reply):
    """Founder client whose wf_call is replaced: records calls, returns/raises ``reply``."""
    from hermes_cli.web_routers import aura

    calls = []

    def fake_wf_call(op, **params):
        calls.append({"op": op, **params})
        if isinstance(reply, Exception):
            raise reply
        return reply

    Path(tmp_path).mkdir(parents=True, exist_ok=True)
    saved = aura.wf_call
    aura.wf_call = fake_wf_call
    try:
        with _client(tmp_path) as (client, session, _cli):
            yield client, session, calls
    finally:
        aura.wf_call = saved


def _b64(blob):
    import base64

    return base64.b64encode(blob).decode("ascii")


def test_workflow_media_serves_only_verified_images(tmp_path):
    for kind, blob in (("image/png", PNG), ("image/jpeg", JPEG), ("image/webp", WEBP)):
        with _media(tmp_path / kind.split("/")[1], {"content_type": kind, "data_b64": _b64(blob)}) as (c, _, calls):
            r = c.get(MEDIA)
            assert r.status_code == 200, (kind, r.status_code, r.text)
            assert r.content == blob
            assert r.headers["content-type"] == kind
            assert r.headers["cache-control"] == "no-store"
            assert r.headers["x-content-type-options"] == "nosniff"
            assert r.headers["content-disposition"] == "inline"
            assert calls == [{"op": "media_get", "wf_id": WF, "file_id": FILE}]


def test_workflow_media_refuses_non_images_and_errors(tmp_path):
    from fastapi import HTTPException

    from hermes_cli.web_routers import aura

    cases = [
        ({"content_type": "text/html", "data_b64": _b64(b"<script>alert(1)</script>")}, "không phải ảnh"),
        ({"content_type": "image/svg+xml", "data_b64": _b64(b"<svg onload=alert(1)>")}, "không phải ảnh"),
        ({"content_type": "image/gif", "data_b64": _b64(b"GIF89a....")}, "không phải ảnh"),
        ({"content_type": "application/pdf", "data_b64": _b64(b"%PDF-1.7")}, "không phải ảnh"),
        ({"data_b64": _b64(PNG)}, "không phải ảnh"),
        ({"content_type": "image/png"}, "không phải ảnh"),
        ({"content_type": "image/png", "data_b64": _b64(b"<html>not a png</html>")}, "không khớp"),
        ({"content_type": "image/jpeg", "data_b64": _b64(PNG)}, "không khớp"),
        ({"content_type": "image/png", "data_b64": "@@not base64@@"}, "hỏng"),
        (HTTPException(400, "Không có tệp file_0123456789ab"), "Không tìm thấy"),
        (HTTPException(502, "Luồng việc trả kết quả không hợp lệ"), "Không tìm thấy"),
    ]
    for i, (reply, detail) in enumerate(cases):
        with _media(tmp_path / str(i), reply) as (c, _, calls):
            r = c.get(MEDIA)
            assert r.status_code == 404, (reply, r.status_code, r.text)
            assert detail in r.json()["detail"], (reply, r.text)
            assert r.headers["content-type"].startswith("application/json")
            assert len(calls) == 1
    saved = aura.WF_MEDIA_MAX
    aura.WF_MEDIA_MAX = 32
    try:
        with _media(tmp_path / "big", {"content_type": "image/png", "data_b64": _b64(PNG)}) as (c, _, _calls):
            r = c.get(MEDIA)
            assert r.status_code == 404 and "quá lớn" in r.json()["detail"], r.text
    finally:
        aura.WF_MEDIA_MAX = saved
    assert aura.WF_MEDIA_MAX == 10 * 1024 * 1024
    with _media(tmp_path / "slow", HTTPException(504, "Luồng việc: quá thời gian xử lý")) as (c, _, _calls):
        assert c.get(MEDIA).status_code == 504


def test_workflow_media_rejects_bad_ids(tmp_path):
    with _media(tmp_path, {"content_type": "image/png", "data_b64": _b64(PNG)}) as (c, _, calls):
        base = "/api/aura/workflows"
        for wf in ("wf_XYZ", "..%2Fetc", "wf_0123456789abc", "t_0123456789ab"):
            assert c.get(f"{base}/{wf}/media/{FILE}").status_code in (404, 422), wf
        for fid in ("file_XYZ", "file_0123456789abc", "file_0123456789AB", "f_0123456789ab", "..%2F..%2Fx",
                    "file_0123456789ab.png", "wf_0123456789ab"):
            assert c.get(f"{base}/{WF}/media/{fid}").status_code in (404, 422), fid
        assert c.get(f"{base}/{WF}/media/").status_code in (404, 422)
        assert calls == []


def test_workflow_media_requires_login_and_founder(tmp_path):
    from fastapi import FastAPI

    from hermes_cli.dashboard_auth.middleware import gated_auth_middleware
    from hermes_cli.web_routers import aura

    with _media(tmp_path, {"content_type": "image/png", "data_b64": _b64(PNG)}) as (c, session, calls):
        app = FastAPI()
        app.state.auth_required = True
        app.include_router(aura.router)
        app.middleware("http")(gated_auth_middleware)  # the dashboard's real cookie gate
        r = TestClient(app).get(MEDIA)
        assert r.status_code == 401, (r.status_code, r.text)
        assert r.json()["error"] == "unauthenticated" and PNG not in r.content
        session.user_id = "other"  # logged in, but not the bound Founder
        r = c.get(MEDIA)
        assert r.status_code == 403 and PNG not in r.content
        session.user_id = "founder"
        assert c.get(MEDIA).status_code == 200
        assert len(calls) == 1


def test_workflow_static_routes_precede_wf_id():
    from hermes_cli.web_routers import aura

    paths = [getattr(r, "path", "") for r in aura.router.routes]
    first_dynamic = paths.index("/api/aura/workflows/{wf_id}")
    assert paths.index("/api/aura/workflows/tools") < first_dynamic
    assert paths.index("/api/aura/workflows/templates") < first_dynamic
    assert json.dumps(aura.WF_ID) and aura.WF_UPLOAD_MAX >= (10 * 1024 * 1024 + 2) // 3 * 4
