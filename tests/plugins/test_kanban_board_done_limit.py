"""Kanban dashboard plugin: ``GET /board?done_limit=N`` pages the history columns.

A long-lived board accumulates hundreds of finished cards; shipping all of them
on every load made the Webapp board slow. ``done_limit`` keeps the newest N
done (and archived) cards, every column reports its full ``total``, and the
queue lanes are never trimmed.
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from hermes_cli import kanban_db as kb
from hermes_cli import kanban_db_connect as kbc


def _load_plugin_router():
    repo_root = Path(__file__).resolve().parents[2]
    plugin_file = repo_root / "plugins" / "kanban" / "dashboard" / "plugin_api.py"
    spec = importlib.util.spec_from_file_location("hermes_kanban_plugin_done_limit_test", plugin_file)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod.router


@pytest.fixture
def client(tmp_path, monkeypatch):
    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    kb.init_db()

    app = FastAPI()
    app.include_router(_load_plugin_router(), prefix="/api/plugins/kanban")
    return TestClient(app)


def _seed(client, done: int, archived: int, ready: int):
    ids: dict[str, list[str]] = {"done": [], "archived": [], "ready": []}
    for status, n in (("done", done), ("archived", archived), ("ready", ready)):
        for i in range(n):
            ids[status].append(client.post("/api/plugins/kanban/tasks", json={"title": f"{status} {i}"}).json()["task"]["id"])
    with kbc.connect() as conn:
        for status in ("done", "archived"):
            for i, tid in enumerate(ids[status]):  # later index = finished later
                conn.execute("UPDATE tasks SET status = ?, completed_at = ? WHERE id = ?", (status, 1000 + i, tid))
        conn.commit()
    return ids


def _columns(client, **params):
    r = client.get("/api/plugins/kanban/board", params=params)
    assert r.status_code == 200, r.text
    return {c["name"]: c for c in r.json()["columns"]}


def test_done_limit_keeps_newest_and_reports_total(client):
    ids = _seed(client, done=7, archived=0, ready=4)
    cols = _columns(client, done_limit=3)
    assert [t["id"] for t in cols["done"]["tasks"]] == ids["done"][::-1][:3]
    assert cols["done"]["total"] == 7
    # Queue lanes are never trimmed.
    assert len(cols["ready"]["tasks"]) == cols["ready"]["total"] == 4


def test_no_limit_returns_everything_with_totals(client):
    _seed(client, done=5, archived=0, ready=2)
    cols = _columns(client)
    assert len(cols["done"]["tasks"]) == cols["done"]["total"] == 5
    assert all("total" in c for c in cols.values())


def test_done_limit_trims_archived_newest_first(client):
    ids = _seed(client, done=2, archived=5, ready=0)
    cols = _columns(client, done_limit=2, include_archived="true")
    assert [t["id"] for t in cols["archived"]["tasks"]] == ids["archived"][::-1][:2]
    assert cols["archived"]["total"] == 5


@pytest.mark.parametrize("bad", ["0", "-1", "abc"])
def test_done_limit_rejects_invalid_values(client, bad):
    assert client.get("/api/plugins/kanban/board", params={"done_limit": bad}).status_code == 422


def test_direct_call_without_done_limit_is_unlimited(client):
    """In-process callers that omit done_limit get the Query() default object, not None."""
    _seed(client, done=3, archived=0, ready=0)
    mod = sys.modules["hermes_kanban_plugin_done_limit_test"]
    board = mod.get_board(tenant=None, include_archived=False, board=None, workflow_template_id=None, current_step_key=None)
    done = next(c for c in board["columns"] if c["name"] == "done")
    assert len(done["tasks"]) == done["total"] == 3
