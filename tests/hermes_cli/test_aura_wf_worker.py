"""Persistent worker behind /api/aura/workflows* (hermes_cli/aura_wf_worker.py): reuse, restart on file change,
timeout, fallback to the one-shot path, kill switch, overflow.

No pytest import (only tmp_path) so the tests also run on the gateway interpreter, which has no pytest.
"""
import json
import os
import sys
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

WF = "wf_0123456789ab"
WRITE = {"Origin": "http://testserver", "X-Aura-Workflow": "1"}

# Speaks the real protocol of kanban-ops/workflows/cli.py: one-shot (stdin JSON → stdout) and --serve (JSON lines).
FAKE_SERVE_CLI = r'''
import json, os, sys, time
SERVE_PROTOCOL = 1
TAG = "@@aura-wf-serve@@ "
EXTRA = os.environ.get("FAKE_EXTRA_MODULE")


def handle(raw, mode):
    p = json.loads(raw)
    text = p.get("text") or ""
    if text == "slow":
        time.sleep(10)
    if text == "die" and mode == "serve":
        os._exit(3)
    out = "log line before the result\n"
    if text == "boom":
        return 1, out + json.dumps({"error": "boom"}) + "\n"
    if text == "garbage":
        return 0, out + "not json\n"
    if text == "crash":
        return 3, ""
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "calls.log"), "a", encoding="utf-8") as f:
        f.write(mode + " " + (p.get("op") or "") + "\n")
    return 0, out + json.dumps({"echo": p, "pid": os.getpid(), "mode": mode, "cwd": os.getcwd(),
                                "utf8": os.environ.get("PYTHONUTF8"), "pythonpath": os.environ.get("PYTHONPATH"),
                                "version": VERSION}, ensure_ascii=False) + "\n"


VERSION = 1


def main():
    if sys.argv[1:2] == ["--serve"]:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stdin.reconfigure(encoding="utf-8")
        mods = [EXTRA] if EXTRA else []
        print(TAG + json.dumps({"ready": True, "pid": os.getpid(), "protocol": 1, "modules": mods}), flush=True)
        for line in iter(sys.stdin.readline, ""):
            req = json.loads(line)
            rc, out = handle(req["stdin"], "serve")
            print("a stray print that is not part of the protocol", flush=True)
            print(TAG + json.dumps({"id": req["id"], "rc": rc, "stdout": out, "modules": mods}, ensure_ascii=False), flush=True)
        return 0
    rc, out = handle(sys.stdin.read(), "oneshot")
    sys.stdout.write(out)
    return rc


sys.exit(main())
'''


@contextmanager
def _client(tmp_path, source=FAKE_SERVE_CLI, env=None):
    from hermes_cli import aura_wf_worker as worker
    from hermes_cli.web_routers import aura

    keys = ("AURA_WORKFLOWS_CLI", "AURA_WORKFLOWS_PYTHON", "PYTHONPATH", "AURA_WORKFLOWS_WORKER", "FAKE_EXTRA_MODULE",
            "HERMES_HOME")
    saved_env = {k: os.environ.get(k) for k in keys}
    saved = (aura.owner, aura.WF_TIMEOUT)
    saved_pool = worker.POOL
    cli = Path(tmp_path) / "workflows" / "cli.py"
    cli.parent.mkdir(parents=True, exist_ok=True)
    cli.write_text(source, encoding="utf-8")
    home = Path(tmp_path) / "home"
    (home / "state").mkdir(parents=True, exist_ok=True)
    os.environ["HERMES_HOME"] = str(home)
    os.environ["AURA_WORKFLOWS_CLI"] = str(cli)
    os.environ["AURA_WORKFLOWS_PYTHON"] = sys.executable
    os.environ["PYTHONPATH"] = str(Path(tmp_path) / "gateway-only")  # must not leak into the CLI / worker
    os.environ.pop("AURA_WORKFLOWS_WORKER", None)
    for k, v in (env or {}).items():
        os.environ[k] = v
    aura.owner = lambda: "founder"
    worker.POOL = worker.Pool()
    try:
        app = FastAPI()
        app.state.auth_required = True
        app.include_router(aura.router)
        session = SimpleNamespace(user_id="founder", provider="basic")

        @app.middleware("http")
        async def auth(request, call_next):
            request.state.session = session
            return await call_next(request)

        yield TestClient(app), worker.POOL, cli
    finally:
        worker.POOL.shutdown()
        worker.POOL = saved_pool
        aura.owner, aura.WF_TIMEOUT = saved
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def _get(client, path="/api/aura/workflows"):
    r = client.get(path)
    assert r.status_code == 200, (r.status_code, r.text)
    return r.json()


def _touch_new(path: Path, text: str):
    # a deploy copies a new file over the old one (new content, new mtime)
    path.write_text(text, encoding="utf-8")
    st = path.stat()
    os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + 2_000_000_000))


def test_worker_serves_repeated_calls_from_one_process(tmp_path):
    with _client(tmp_path) as (client, pool, cli):
        a, b, c = _get(client), _get(client, f"/api/aura/workflows/{WF}"), _get(client, "/api/aura/workflows/tools")
        assert a["mode"] == b["mode"] == c["mode"] == "serve"
        assert a["pid"] == b["pid"] == c["pid"] != os.getpid()
        assert b["echo"] == {"op": "get", "id": WF}
        assert a["utf8"] == "1" and a["pythonpath"] is None
        assert Path(a["cwd"]).resolve() == cli.parent.resolve()
        assert pool.stats["spawned"] == 1 and pool.stats["worker"] == 3 and pool.stats["oneshot"] == 0


def test_worker_errors_map_like_the_one_shot_path(tmp_path):
    with _client(tmp_path) as (client, pool, _):
        cases = {"boom": (400, "boom"), "garbage": (502, "Luồng việc trả kết quả không hợp lệ"),
                 "crash": (400, "Luồng việc lỗi (mã 3)")}
        for text, (status, detail) in cases.items():
            r = client.post(f"/api/aura/workflows/{WF}/notes", json={"text": text}, headers=WRITE)
            assert (r.status_code, r.json()["detail"]) == (status, detail), (text, r.status_code, r.text)
        assert pool.stats["worker"] == 3 and pool.stats["oneshot"] == 0
        assert _get(client)["mode"] == "serve"


def test_worker_restarts_when_a_workflows_file_changes(tmp_path):
    with _client(tmp_path) as (client, pool, cli):
        first = _get(client)
        assert first["version"] == 1
        _touch_new(cli, FAKE_SERVE_CLI.replace("VERSION = 1", "VERSION = 2"))
        second = _get(client)
        assert second["version"] == 2 and second["pid"] != first["pid"] and second["mode"] == "serve"
        tool = cli.parent / "tools" / "x.py"
        tool.parent.mkdir()
        _touch_new(tool, "X = 1\n")
        third = _get(client)
        assert third["pid"] != second["pid"]
        assert _get(client)["pid"] == third["pid"]  # unchanged files → same worker
        assert pool.stats["restarts"] == 2


def test_worker_restarts_when_an_imported_module_outside_the_folder_changes(tmp_path):
    extra = Path(tmp_path) / "campaigns" / "wf_campaigns.py"
    extra.parent.mkdir()
    extra.write_text("A = 1\n", encoding="utf-8")
    with _client(tmp_path, env={"FAKE_EXTRA_MODULE": str(extra)}) as (client, _, _cli):
        first = _get(client)
        assert _get(client)["pid"] == first["pid"]
        _touch_new(extra, "A = 2\n")
        assert _get(client)["pid"] != first["pid"]


def test_worker_timeout_kills_and_respawns(tmp_path):
    from hermes_cli.web_routers import aura

    with _client(tmp_path) as (client, _, _cli):
        first = _get(client)
        aura.WF_TIMEOUT = 2
        t = time.monotonic()
        r = client.post(f"/api/aura/workflows/{WF}/notes", json={"text": "slow"}, headers=WRITE)
        assert r.status_code == 504 and time.monotonic() - t < 9, (r.status_code, r.text)
        after = _get(client)
        assert after["mode"] == "serve" and after["pid"] != first["pid"]


def test_worker_death_repeats_reads_one_shot_but_never_writes(tmp_path):
    from hermes_cli import aura_wf_worker as worker

    with _client(tmp_path) as (client, pool, cli):
        _get(client)
        # a read op whose worker dies after receiving it is answered by the one-shot path
        from hermes_cli.web_routers import aura
        out = aura.wf_call("notes_list", id=WF, text="die")
        assert out["mode"] == "oneshot"
        # a write op: not repeated (it may have run) → 502
        r = client.post(f"/api/aura/workflows/{WF}/notes", json={"text": "die"}, headers=WRITE)
        assert r.status_code == 502, (r.status_code, r.text)
        log = (cli.parent / "calls.log").read_text(encoding="utf-8").splitlines()
        assert log.count("oneshot notes_add") == 0 and log.count("oneshot notes_list") == 1
        assert _get(client)["mode"] == "serve"
        assert isinstance(pool, worker.Pool)


def test_cli_without_serve_protocol_uses_one_shot(tmp_path):
    old = FAKE_SERVE_CLI.replace("SERVE_PROTOCOL = 1", "SERVE_PROTOCOL_NOT_DECLARED = 0")
    with _client(tmp_path, source=old) as (client, pool, cli):
        a, b = _get(client), _get(client)
        assert a["mode"] == b["mode"] == "oneshot" and a["pid"] != b["pid"]
        assert pool.stats["spawned"] == 0
        # the engine is upgraded (cli.py now declares the protocol) → worker from the next call, no restart
        _touch_new(cli, FAKE_SERVE_CLI)
        assert _get(client)["mode"] == "serve"


def test_kill_switch_file_and_env(tmp_path):
    with _client(tmp_path) as (client, _, _cli):
        assert _get(client)["mode"] == "serve"
        flag = Path(os.environ["HERMES_HOME"]) / "state" / "aura-workflows-worker.off"
        flag.write_text("", encoding="utf-8")
        assert _get(client)["mode"] == "oneshot"
        flag.unlink()
        assert _get(client)["mode"] == "serve"
        os.environ["AURA_WORKFLOWS_WORKER"] = "0"
        assert _get(client)["mode"] == "oneshot"


def test_busy_pool_overflows_to_one_shot(tmp_path):
    with _client(tmp_path) as (client, pool, _cli):
        pool.size = 1
        _get(client)
        slow = threading.Thread(target=lambda: client.post(f"/api/aura/workflows/{WF}/notes", json={"text": "slow"},
                                                           headers=WRITE))
        slow.start()
        time.sleep(1.0)
        assert _get(client)["mode"] == "oneshot"  # did not wait 10 s behind the slow call
        slow.join(30)
        assert _get(client)["mode"] == "serve"


def test_worker_start_failure_falls_back_and_pauses(tmp_path):
    broken = "SERVE_PROTOCOL = 1\nimport sys\nif sys.argv[1:2] == ['--serve']:\n    sys.exit(2)\n" + \
             "import json\nprint(json.dumps({'mode': 'oneshot', 'pid': 0}))\n"
    with _client(tmp_path, source=broken) as (client, pool, _cli):
        assert _get(client)["mode"] == "oneshot"
        assert pool.paused_until > time.monotonic()
        assert _get(client)["mode"] == "oneshot" and pool.stats["spawned"] == 0


def test_real_style_payload_round_trip(tmp_path):
    with _client(tmp_path) as (client, _, _cli):
        text = ("Ghi chú có dấu — “ngoặc” 😀 \n" * 200)[:5000]
        r = client.post(f"/api/aura/workflows/{WF}/notes", json={"text": text}, headers=WRITE)
        assert r.status_code == 200 and r.json()["echo"]["text"] == text and r.json()["mode"] == "serve"
        big = "y" * 3_000_000  # media/file payloads are megabytes on one line
        out = __import__("hermes_cli.web_routers.aura", fromlist=["wf_call"]).wf_call("files_get", data=big)
        assert out["echo"]["data"] == big and out["mode"] == "serve"
        assert json.loads(json.dumps(out))
