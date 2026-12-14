"""Single-owner business inbox. No agent/control-plane authorization here."""

from typing import Literal
import sqlite3
from contextlib import closing
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from hermes_constants import get_default_hermes_root


def owner():
    # Explicit binding: changing the dashboard login must not transfer authority.
    path = get_default_hermes_root() / "state" / "aura-web-owner.txt"
    return path.read_text(encoding="utf-8-sig").strip() if path.is_file() else ""


def founder(request: Request, response: Response):
    s = getattr(request.state, "session", None)
    if not (
        getattr(request.app.state, "auth_required", False)
        and s
        and s.provider == "basic"
        and s.user_id
        and s.user_id == owner()
    ):
        raise HTTPException(403, "Founder login required")
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(prefix="/api/aura", dependencies=[Depends(founder)])


def ledger():
    from hermes_cli import aura_ledger

    return aura_ledger


FIELDS = "id title body profile status created version filename sha256 decision_note channel decided_at supersedes".split()


def public(row):
    return {key: row.get(key) for key in FIELDS}


@router.get("/requests")
def requests():
    return [public(row) for row in ledger().list_requests()]


@router.get("/requests/{rid}/pdf")
def pdf(rid: str):
    try:
        blob = ledger().read_pdf(rid)
    except (ValueError, KeyError, OSError):
        raise HTTPException(409, "Cannot verify this file") from None
    return Response(
        blob,
        media_type="application/pdf",
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": 'inline; filename="review.pdf"',
            "Cross-Origin-Resource-Policy": "same-origin",
            "X-Frame-Options": "SAMEORIGIN",
        },
    )


class Decision(BaseModel):
    version: int
    sha256: str | None
    action: Literal["approved", "rejected", "revision"]
    note: str = Field(default="", max_length=500)


@router.post("/requests/{rid}")
def decide(request: Request, rid: str, payload: Decision):
    if (
        request.headers.get("origin") != f"{request.url.scheme}://{request.url.netloc}"
        or request.headers.get("x-aura-decision") != "1"
    ):
        raise HTTPException(403)
    store = ledger()
    try:
        row = store.get_request(rid)
        if (
            not row
            or row["status"] != "pending"
            or row["version"] != payload.version
            or row.get("sha256") != payload.sha256
        ):
            raise ValueError
        if payload.action == "approved" and row.get("sha256"):
            store.read_pdf(rid)
        store.decide(rid, payload.action, payload.note.strip(), "web")
        return public(store.get_request(rid))
    except (ValueError, KeyError, OSError):
        raise HTTPException(409, "Check current version and decision") from None


@router.get("/work")
def work():
    from hermes_cli.kanban_db import kanban_db_path

    path = kanban_db_path("default")
    with closing(
        sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    ) as conn:
        conn.row_factory = sqlite3.Row
        return [
            dict(r)
            for r in conn.execute(
                "SELECT id,title,assignee,status FROM tasks WHERE status NOT IN ('done','archived') ORDER BY priority DESC, created_at DESC"
            )
        ]
