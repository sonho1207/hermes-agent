"""Single-owner business inbox. No agent/control-plane authorization here."""

from typing import Annotated, Any, Literal
import base64
import json
import os
import sqlite3
import subprocess
from contextlib import closing
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi import Path as PathParam
from pydantic import BaseModel, Field, ValidationError
from starlette.concurrency import run_in_threadpool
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
                "SELECT id,title,assignee,status,CASE WHEN status='ready' AND coalesce(assignee,'')='' AND title LIKE '[Chờ thông tin]%' THEN substr(body,1,460) ELSE NULL END AS needed FROM tasks WHERE status NOT IN ('done','archived') ORDER BY priority DESC, created_at DESC"
            )
        ]

from hermes_cli import ama_studio as studio_api


@router.get('/studio/crm')
async def stats_studio():return await studio_api.stats()


@router.post('/studio/lead', dependencies=[Depends(studio_api.safe)])
async def founder_lead(b:studio_api.Lead):return await studio_api.lead(b)


@router.get('/studio/facebook')
def page_status():return studio_api.facebook()


@router.post('/studio/facebook', dependencies=[Depends(studio_api.safe)])
def page_manage(b:studio_api.PageCommand):
    if b.op=='profile':raise HTTPException(410,'Hướng dẫn thuộc KB')
    return studio_api.page_call(b.model_dump())


# ---------------------------------------------------------------- Luồng việc (workflows)
# Thin proxy: each route runs the private workflows CLI with one JSON object on stdin and
# returns the JSON object it prints. All business rules live in the CLI, not here.

WF_ID = r"^wf_[0-9a-f]{12}$"  # store._id('wf')
WF_TIMEOUT = 60
WF_UPLOAD_MAX = 14 * 1024 * 1024  # base64 of the CLI's 10 MB file limit + JSON envelope


def workflows_cli() -> Path:
    env = os.environ.get("AURA_WORKFLOWS_CLI", "").strip()
    return Path(env) if env else Path.home() / "workspace" / "kanban-ops" / "workflows" / "cli.py"


def workflows_python() -> str:
    env = os.environ.get("AURA_WORKFLOWS_PYTHON", "").strip()
    if env:
        return env
    venv = get_default_hermes_root() / "hermes-agent" / "venv"
    win = venv / "Scripts" / "python.exe"
    return str(win if os.name == "nt" or win.is_file() else venv / "bin" / "python")


# Ops that only read: if the persistent worker dies mid-request they are simply repeated one-shot.
WF_READ_OPS = frozenset({
    "list", "get", "tools", "templates_list", "notes_list", "files_list", "files_get", "media_get", "delete_preview",
})


def _wf_run(op: str, cli: Path, payload: str, env: dict) -> tuple[int, str]:
    """(exit code, stdout) of one CLI call: persistent worker when available (aura_wf_worker), else one-shot."""
    from hermes_cli import aura_wf_worker as worker

    argv = [workflows_python(), "-X", "utf8", str(cli)]
    try:
        got = worker.POOL.call(argv, env, cli, payload, WF_TIMEOUT, read_only=op in WF_READ_OPS)
    except worker.WorkerTimeout:
        raise HTTPException(504, "Luồng việc: quá thời gian xử lý") from None
    except worker.WorkerLost:
        raise HTTPException(502, "Luồng việc bị gián đoạn khi đang xử lý — tải lại trang để xem trạng thái") from None
    if got is not None:
        return got
    try:
        proc = subprocess.run(
            argv, input=payload, capture_output=True, text=True,
            encoding="utf-8", errors="replace", cwd=str(cli.parent), timeout=WF_TIMEOUT, env=env, check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired:
        raise HTTPException(504, "Luồng việc: quá thời gian xử lý") from None
    except OSError:
        raise HTTPException(503, "Không chạy được công cụ Luồng việc") from None
    return proc.returncode, proc.stdout or ""


def wf_call(op: str, **params) -> dict:
    cli = workflows_cli()
    payload = json.dumps({"op": op, **{k: v for k, v in params.items() if v is not None}}, ensure_ascii=False)
    # The gateway's PYTHONPATH/PYTHONHOME belong to its own interpreter; the CLI runs on the venv.
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONPATH", "PYTHONHOME")}
    env["PYTHONUTF8"] = "1"
    returncode, stdout = _wf_run(op, cli, payload, env)
    lines = (stdout or "").strip().splitlines()
    try:
        out = json.loads(lines[-1]) if lines else None
    except ValueError:
        out = None
    if not isinstance(out, dict):
        out = {"error": f"Luồng việc lỗi (mã {returncode})"} if returncode else None
        if out is None:
            raise HTTPException(502, "Luồng việc trả kết quả không hợp lệ")
    if returncode != 0 or "error" in out:
        raise HTTPException(400, str(out.get("error") or f"Luồng việc lỗi (mã {returncode})"))
    return out


def wf_write(request: Request):
    # Same CSRF guard as the decision route: same-origin fetch with an explicit header.
    if (
        request.headers.get("origin") != f"{request.url.scheme}://{request.url.netloc}"
        or request.headers.get("x-aura-workflow") != "1"
    ):
        raise HTTPException(403, "Origin")


WfId = Annotated[str, PathParam(pattern=WF_ID)]
_write = [Depends(wf_write)]


class WorkflowSave(BaseModel):
    id: str | None = Field(default=None, pattern=WF_ID)
    name: str | None = Field(default=None, max_length=200)
    campaign: str | None = Field(default=None, max_length=200)
    graph: dict[str, Any] | None = None
    template_id: str | None = Field(default=None, max_length=64)


class TemplateSave(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    graph: dict[str, Any]


class WorkflowControl(BaseModel):
    action: Literal["pause", "resume", "stop_node", "mark_done", "reschedule", "rerun_step"]
    run_id: str | None = Field(default=None, max_length=64)
    node_id: str | None = Field(default=None, max_length=64)
    at: str | float | None = None
    reason: str | None = Field(default=None, max_length=500)


class WorkflowNote(BaseModel):
    node_id: str | None = Field(default=None, max_length=64)
    text: str = Field(min_length=1, max_length=5000)


class WorkflowFile(BaseModel):
    node_id: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=255)
    data_b64: str
    source_note: str | None = Field(default=None, max_length=500)


class WorkflowDelete(BaseModel):
    mode: Literal["trash", "purge"] = "trash"


@router.get("/workflows")
def workflows_list(include_trashed: bool = False):
    return wf_call("list", include_trashed=include_trashed or None)


@router.get("/workflows/tools")
def workflows_tools():
    return wf_call("tools")


@router.get("/workflows/templates")
def workflows_templates():
    return wf_call("templates_list")


@router.post("/workflows/templates", dependencies=_write)
def workflows_template_save(b: TemplateSave):
    return wf_call("templates_save", name=b.name, graph=b.graph)


@router.post("/workflows", dependencies=_write)
def workflows_save(b: WorkflowSave):
    return wf_call("save", **b.model_dump())


@router.get("/workflows/{wf_id}")
def workflows_get(wf_id: WfId):
    return wf_call("get", id=wf_id)


@router.post("/workflows/{wf_id}/start", dependencies=_write)
def workflows_start(wf_id: WfId):
    return wf_call("start", id=wf_id)


@router.post("/workflows/{wf_id}/control", dependencies=_write)
def workflows_control(b: WorkflowControl, wf_id: WfId):
    # The CLI acts on the latest run of the workflow and names the step "node".
    return wf_call("control", id=wf_id, action=b.action, run_id=b.run_id, node=b.node_id, at=b.at, reason=b.reason)


@router.post("/workflows/{wf_id}/notes", dependencies=_write)
def workflows_note_add(b: WorkflowNote, wf_id: WfId):
    return wf_call("notes_add", id=wf_id, node=b.node_id, text=b.text)


@router.get("/workflows/{wf_id}/notes")
def workflows_notes(wf_id: WfId, node_id: str | None = None):
    return wf_call("notes_list", id=wf_id, node=node_id)


@router.post("/workflows/{wf_id}/files", dependencies=_write)
async def workflows_file_put(request: Request, wf_id: WfId):
    try:
        declared = int(request.headers.get("content-length") or 0)
    except ValueError:
        declared = 0
    if declared > WF_UPLOAD_MAX:
        raise HTTPException(413, "Tệp quá lớn")
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > WF_UPLOAD_MAX:
            raise HTTPException(413, "Tệp quá lớn")
    try:
        b = WorkflowFile.model_validate_json(bytes(body))
    except ValidationError as exc:
        from fastapi.exceptions import RequestValidationError

        raise RequestValidationError(exc.errors(include_url=False, include_input=False)) from None
    return await run_in_threadpool(
        wf_call, "files_put", wf_id=wf_id, node_id=b.node_id, name=b.name, data_b64=b.data_b64,
        source_note=b.source_note,
    )


@router.get("/workflows/{wf_id}/files")
def workflows_files(wf_id: WfId):
    return wf_call("files_list", wf_id=wf_id)


FILE_ID = r"^file_[0-9a-f]{12}$"  # store._id('file')
WF_MEDIA_MAX = 10 * 1024 * 1024
# Only raster images the page previews; each must start with its own signature so a stored
# HTML/SVG/script can never be served under an image type.
WF_MEDIA_TYPES = {
    "image/png": lambda b: b.startswith(b"\x89PNG\r\n\x1a\n"),
    "image/jpeg": lambda b: b.startswith(b"\xff\xd8\xff"),
    "image/webp": lambda b: len(b) >= 12 and b[:4] == b"RIFF" and b[8:12] == b"WEBP",
}
FileId = Annotated[str, PathParam(pattern=FILE_ID)]


@router.get("/workflows/{wf_id}/media/{file_id}")
def workflows_media(wf_id: WfId, file_id: FileId):
    try:
        out = wf_call("media_get", wf_id=wf_id, file_id=file_id)
    except HTTPException as exc:
        if exc.status_code in (503, 504):  # tool not runnable / timed out: not "missing"
            raise
        raise HTTPException(404, "Không tìm thấy ảnh này") from None
    kind = str(out.get("content_type") or "").split(";")[0].strip().lower()
    data = out.get("data_b64")
    if kind not in WF_MEDIA_TYPES or not isinstance(data, str):
        raise HTTPException(404, "Tệp này không phải ảnh xem được (chỉ PNG, JPEG, WebP)")
    if len(data) > (WF_MEDIA_MAX + 2) // 3 * 4:
        raise HTTPException(404, "Ảnh quá lớn (tối đa 10 MB)")
    try:
        blob = base64.b64decode(data, validate=True)
    except (ValueError, TypeError):
        raise HTTPException(404, "Ảnh bị hỏng, không đọc được") from None
    if len(blob) > WF_MEDIA_MAX:
        raise HTTPException(404, "Ảnh quá lớn (tối đa 10 MB)")
    if not WF_MEDIA_TYPES[kind](blob):
        raise HTTPException(404, "Nội dung tệp không khớp định dạng ảnh")
    return Response(
        blob,
        media_type=kind,
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": "inline",
            "Cross-Origin-Resource-Policy": "same-origin",
        },
    )


@router.get("/workflows/{wf_id}/delete-preview")
def workflows_delete_preview(wf_id: WfId):
    return wf_call("delete_preview", id=wf_id)


@router.post("/workflows/{wf_id}/delete", dependencies=_write)
def workflows_delete(b: WorkflowDelete, wf_id: WfId):
    return wf_call("delete", id=wf_id, mode=b.mode)


@router.post("/workflows/{wf_id}/restore", dependencies=_write)
def workflows_restore(wf_id: WfId):
    return wf_call("restore", id=wf_id)