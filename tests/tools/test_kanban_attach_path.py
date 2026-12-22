"""kanban_attach ``path=``: a dispatcher worker attaches a file from its own task workspace.

Workers produce artifacts (rendered images, exports) in ``$HERMES_KANBAN_WORKSPACE``; passing a
170 KB PNG inline as ``content_base64`` is not something a model can do, so the tool reads the
file itself — but only for the worker's own task and only inside that task's workspace.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path

import pytest


@pytest.fixture
def worker(monkeypatch, tmp_path):
    """A dispatcher-shaped worker on a running task whose scratch workspace is resolved and
    persisted exactly like the dispatcher does (``resolve_workspace`` + ``set_workspace_path``)."""
    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("HERMES_PROFILE", "test-worker")
    for var in ("HERMES_SESSION_ID", "HERMES_KANBAN_DB", "HERMES_KANBAN_BOARD",
                "HERMES_KANBAN_WORKSPACES_ROOT", "HERMES_KANBAN_ATTACHMENTS_ROOT"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)

    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc
    from hermes_cli import kanban_db_workspace as kbw
    kb._INITIALIZED_PATHS.clear()
    kb.init_db()
    conn = kbc.connect()
    try:
        tid = kb.create_task(conn, title="post", assignee="test-worker")
        other = kb.create_task(conn, title="sibling", assignee="test-worker")
        kb.claim_task(conn, tid)
        run_id = kb._current_run_id(conn, tid)
        ws = kbw.resolve_workspace(kb.get_task(conn, tid))
        kbw.set_workspace_path(conn, tid, ws)
        other_ws = kbw.resolve_workspace(kb.get_task(conn, other))
    finally:
        conn.close()
    monkeypatch.setenv("HERMES_KANBAN_TASK", tid)
    monkeypatch.setenv("HERMES_KANBAN_RUN_ID", str(run_id))
    return {"tid": tid, "ws": Path(ws), "other": other, "other_ws": Path(other_ws), "tmp": tmp_path}


def _attachments(tid):
    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc
    conn = kbc.connect()
    try:
        return kb.list_attachments(conn, tid)
    finally:
        conn.close()


def _attach(args):
    from tools import kanban_tools as kt
    return json.loads(kt._handle_attach(args))


def _png(size: int) -> bytes:
    head = b"\x89PNG\r\n\x1a\n"
    return head + bytes((i * 7) % 251 for i in range(size - len(head)))


def _assert_refused(out, needle, tid):
    assert "error" in out and out.get("ok") is not True, out
    assert needle in out["error"], out
    assert _attachments(tid) == []


def test_path_attaches_workspace_png_with_sha_and_worker_author(worker):
    from hermes_cli import kanban_db as kb
    from hermes_cli import kanban_db_connect as kbc

    data = _png(170 * 1024)
    (worker["ws"] / "out").mkdir()
    (worker["ws"] / "out" / "fb-post.png").write_bytes(data)

    out = _attach({"path": "out/fb-post.png"})  # relative to the workspace
    assert out.get("ok") is True, out
    assert out["size"] == len(data)
    assert out["sha256"] == hashlib.sha256(data).hexdigest()
    assert out["filename"] == "fb-post.png"
    assert out["content_type"] == "image/png"

    [att] = _attachments(worker["tid"])
    assert att.id == out["attachment_id"]
    assert (att.filename, att.size, att.uploaded_by) == ("fb-post.png", len(data), "test-worker")
    assert Path(att.stored_path).read_bytes() == data
    # Stored in the attachments dir, not referenced in place in the (disposable) workspace.
    assert worker["ws"] not in Path(att.stored_path).parents
    conn = kbc.connect()
    try:
        events = [e for e in kb.list_events(conn, worker["tid"]) if e.kind == "attached"]
    finally:
        conn.close()
    assert [e.payload for e in events] == [
        {"filename": "fb-post.png", "size": len(data), "by": "test-worker"}]


def test_path_absolute_case_insensitive_and_filename_override(worker):
    data = b"%PDF-1.4 report"
    target = worker["ws"] / "Report.PDF"
    target.write_bytes(data)
    spelled = str(target)
    if os.name == "nt":
        spelled = spelled.upper()  # Windows paths compare case-insensitively
    out = _attach({"path": spelled, "filename": "bao-cao.pdf"})
    assert out.get("ok") is True, out
    assert out["filename"] == "bao-cao.pdf"
    assert out["content_type"] == "application/pdf"
    assert out["sha256"] == hashlib.sha256(data).hexdigest()


def test_path_outside_workspace_refused(worker):
    secret = worker["tmp"] / "secret.txt"
    secret.write_text("nope")
    _assert_refused(_attach({"path": str(secret)}), "outside", worker["tid"])
    # Another task's workspace is outside too.
    (worker["other_ws"] / "x.png").write_bytes(b"x")
    _assert_refused(_attach({"path": str(worker["other_ws"] / "x.png")}), "outside", worker["tid"])


def test_dotdot_traversal_refused(worker):
    (worker["other_ws"] / "x.png").write_bytes(b"x")
    rel = os.path.join("..", worker["other_ws"].name, "x.png")
    _assert_refused(_attach({"path": rel}), "outside", worker["tid"])
    abs_dotdot = str(worker["ws"] / ".." / worker["other_ws"].name / "x.png")
    _assert_refused(_attach({"path": abs_dotdot}), "outside", worker["tid"])
    # The workspace directory itself is not a file inside it.
    _assert_refused(_attach({"path": "."}), "outside", worker["tid"])


def test_symlink_escape_refused(worker):
    secret = worker["tmp"] / "secret.txt"
    secret.write_text("nope")
    link = worker["ws"] / "innocent.png"
    try:
        os.symlink(secret, link)
    except (OSError, NotImplementedError) as exc:
        pytest.skip(f"cannot create a file symlink here: {exc}")
    _assert_refused(_attach({"path": "innocent.png"}), "outside", worker["tid"])


def test_directory_link_escape_refused(worker):
    """A directory symlink, or on Windows an NTFS junction (no privilege needed), that points out
    of the workspace must not let a file 'inside' it through."""
    outside = worker["tmp"] / "outside-dir"
    outside.mkdir()
    (outside / "secret.png").write_bytes(b"nope")
    link = worker["ws"] / "assets"
    made = False
    if os.name == "nt":
        try:
            import _winapi
            _winapi.CreateJunction(str(outside), str(link))
            made = True
        except (ImportError, OSError):
            made = False
    if not made:
        try:
            os.symlink(outside, link, target_is_directory=True)
            made = True
        except (OSError, NotImplementedError) as exc:
            pytest.skip(f"cannot create a directory link here: {exc}")
    _assert_refused(_attach({"path": "assets/secret.png"}), "outside", worker["tid"])


def test_too_large_refused(worker, monkeypatch):
    from hermes_cli import kanban_db as kb
    monkeypatch.setattr(kb, "KANBAN_ATTACHMENT_MAX_BYTES", 1024)
    (worker["ws"] / "big.png").write_bytes(b"x" * 1025)
    _assert_refused(_attach({"path": "big.png"}), "limit", worker["tid"])
    (worker["ws"] / "ok.png").write_bytes(b"x" * 1024)
    assert _attach({"path": "ok.png"}).get("ok") is True


def test_path_and_base64_together_refused(worker):
    (worker["ws"] / "a.png").write_bytes(b"a")
    out = _attach({"path": "a.png", "filename": "a.png",
                   "content_base64": base64.b64encode(b"a").decode()})
    _assert_refused(out, "not both", worker["tid"])


def test_missing_file_and_directory_refused(worker):
    _assert_refused(_attach({"path": "nope.png"}), "no such file", worker["tid"])
    (worker["ws"] / "sub").mkdir()
    out = _attach({"path": "sub"})
    assert "error" in out and _attachments(worker["tid"]) == [], out


def test_worker_cannot_path_attach_to_another_task(worker):
    (worker["ws"] / "a.png").write_bytes(b"a")
    out = _attach({"task_id": worker["other"], "path": "a.png"})
    assert "error" in out and "scoped to task" in out["error"], out
    assert _attachments(worker["other"]) == []


def test_orchestrator_path_refused_base64_unchanged(worker, monkeypatch):
    """No dispatcher task in scope (orchestrator / chat with the kanban toolset): ``path`` is
    refused; the inline form keeps its old behaviour (filename required, uploader ``agent``)."""
    (worker["ws"] / "a.png").write_bytes(b"a")
    monkeypatch.delenv("HERMES_KANBAN_TASK", raising=False)
    monkeypatch.delenv("HERMES_KANBAN_RUN_ID", raising=False)
    out = _attach({"task_id": worker["tid"], "path": str(worker["ws"] / "a.png")})
    _assert_refused(out, "dispatcher-spawned worker", worker["tid"])

    missing = _attach({"task_id": worker["tid"], "content_base64": base64.b64encode(b"hi").decode()})
    assert "error" in missing and "filename" in missing["error"], missing

    out = _attach({"task_id": worker["tid"], "filename": "note.txt",
                   "content_base64": base64.b64encode(b"hi").decode()})
    assert out.get("ok") is True, out
    assert out["size"] == 2 and out["sha256"] == hashlib.sha256(b"hi").hexdigest()
    [att] = _attachments(worker["tid"])
    assert (att.filename, att.uploaded_by) == ("note.txt", "agent")


def test_worker_base64_still_works(worker):
    out = _attach({"filename": "n.txt", "content_base64": base64.b64encode(b"hello").decode()})
    assert out.get("ok") is True, out
    [att] = _attachments(worker["tid"])
    assert att.uploaded_by == "agent"


def test_schema_offers_path_and_requires_neither_source():
    from tools.kanban_tools_schemas import KANBAN_ATTACH_SCHEMA
    params = KANBAN_ATTACH_SCHEMA["parameters"]
    assert "path" in params["properties"]
    assert params["required"] == []
    assert "workspace" in params["properties"]["path"]["description"]
