"""Founder business decisions only. Trusted local submission; never expose paths over HTTP."""
import argparse
from contextlib import contextmanager
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import time
from uuid import uuid4

from hermes_constants import get_default_hermes_root

_FIELDS = "id,title,body,profile,status,created,version,filename,sha256,decision_note,channel,decided_at,parent AS supersedes"
_MAX_PDF = 32 * 1024 * 1024


def _path():
    return get_default_hermes_root() / "state" / "aura_ledger.sqlite3"


@contextmanager
def _db(*, write=False):
    path = _path()
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=10)
    try:
        db.row_factory = sqlite3.Row
        with db:
            db.execute("""CREATE TABLE IF NOT EXISTS requests (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, profile TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending', created REAL NOT NULL, version INTEGER NOT NULL,
                filename TEXT, sha256 TEXT, pdf BLOB, decision_note TEXT NOT NULL DEFAULT '',
                channel TEXT, decided_at REAL, parent TEXT UNIQUE REFERENCES requests(id),
                message_id INTEGER UNIQUE, notified TEXT, retry_at REAL NOT NULL DEFAULT 0,
                CHECK ((filename IS NULL) = (pdf IS NULL) AND (pdf IS NULL) = (sha256 IS NULL))
            )""")
            if write:
                db.execute("BEGIN IMMEDIATE")
            yield db
    finally:
        db.close()


def _row(db, id):
    row = db.execute(f"SELECT {_FIELDS} FROM requests WHERE id=?", (id,)).fetchone()
    return dict(row) if row else None


def list_requests() -> list[dict]:
    with _db() as db:
        return [dict(r) for r in db.execute(f"SELECT {_FIELDS} FROM requests ORDER BY created DESC,rowid DESC")]


def get_request(id):
    with _db() as db:
        return _row(db, id)


def _verified_pdf(db, id):
    row = db.execute("SELECT pdf,sha256 FROM requests WHERE id=?", (id,)).fetchone()
    if not row or row["pdf"] is None or sha256(row["pdf"]).hexdigest() != row["sha256"]:
        raise ValueError("Không có PDF hoặc SHA-256 không khớp")
    return row["pdf"]


def read_pdf(id) -> bytes:
    with _db() as db:
        return _verified_pdf(db, id)


def create_request(title, body, profile, pdf_path=None, *, supersedes=None):
    if not all(isinstance(v, str) and v.strip() and "\0" not in v for v in (title, body, profile)):
        raise ValueError("Thiếu tiêu đề, nội dung hoặc profile")
    filename = pdf = digest = None
    if pdf_path is not None:
        path = Path(pdf_path)
        if path.suffix.lower() != ".pdf" or not path.is_file() or not path.name.isprintable():
            raise ValueError("Cần tệp PDF")
        with path.open("rb") as stream:
            pdf = stream.read(_MAX_PDF + 1)
        if len(pdf) > _MAX_PDF or not pdf.startswith(b"%PDF-") or not pdf.rstrip().endswith(b"%%EOF"):
            raise ValueError("PDF không hợp lệ hoặc vượt 32 MiB")
        filename, digest = path.name, sha256(pdf).hexdigest()
    id = uuid4().hex
    with _db(write=True) as db:
        version = 1
        if supersedes is not None:
            old = _row(db, supersedes)
            if not old or old["profile"] != profile or db.execute(
                "SELECT 1 FROM requests WHERE parent=?", (supersedes,)
            ).fetchone():
                raise ValueError("Phiên bản gốc không hợp lệ hoặc đã được thay thế")
            if old["filename"] and not pdf:
                raise ValueError("Phải gửi PDF cho bản thay thế")
            if (title, body, digest) == (old["title"], old["body"], old["sha256"]):
                return old
            version = old["version"] + 1
            # Preserve past Founder decisions as historical evidence, never inherit them.
            db.execute("UPDATE requests SET status='superseded' WHERE id=? AND status='pending'", (supersedes,))
        db.execute("""INSERT INTO requests(id,title,body,profile,created,version,filename,sha256,pdf,parent)
                      VALUES(?,?,?,?,?,?,?,?,?,?)""",
                   (id, title, body, profile, time.time(), version, filename, digest, pdf, supersedes))
        return _row(db, id)


def decide(id, action, note, channel):
    """Caller authenticates Founder; channel is audit metadata, not an authorization token."""
    if (not isinstance(id, str) or action not in ("approved", "rejected", "revision")
            or not isinstance(note, str) or channel not in ("web", "dashboard", "telegram")):
        raise ValueError("Quyết định không hợp lệ")
    with _db(write=True) as db:
        row = _row(db, id)
        if not row or row["status"] != "pending":
            raise ValueError("Yêu cầu không còn chờ duyệt")
        if action == "approved" and row["filename"]:
            _verified_pdf(db, id)
        db.execute("UPDATE requests SET status=?,decision_note=?,channel=?,decided_at=? WHERE id=?",
                   (action, note, channel, time.time(), id))
        return _row(db, id)


def withdraw(id, note):
    """System retraction of a still-pending request (e.g. its workflow was stopped or deleted).

    Not a Founder decision: only 'pending' rows move to 'withdrawn', audited as channel 'system'.
    """
    if not isinstance(id, str) or not isinstance(note, str):
        raise ValueError("Yêu cầu rút không hợp lệ")
    with _db(write=True) as db:
        row = _row(db, id)
        if not row or row["status"] != "pending":
            raise ValueError("Yêu cầu không còn chờ duyệt")
        db.execute("UPDATE requests SET status='withdrawn',decision_note=?,channel='system',decided_at=? "
                   "WHERE id=? AND status='pending'", (note, time.time(), id))
        return _row(db, id)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Trình Founder duyệt nội bộ")
    for field in ("title", "body", "profile"):
        parser.add_argument("--" + field, required=True)
    parser.add_argument("--pdf", dest="pdf_path", type=Path)
    parser.add_argument("--supersedes")
    args = parser.parse_args(argv)
    print(json.dumps(create_request(**vars(args))))


if __name__ == "__main__":
    main()
