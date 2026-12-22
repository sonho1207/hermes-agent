"""Persistent worker for the AuraSoft workflows CLI (``cli.py --serve``), used by ``web_routers/aura.py``.

Why: every /api/aura/workflows* request used to start a fresh Python (``python cli.py``) — 0.3–0.8 s per call on the
server, several calls per page load. A long-lived child running the CLI's JSON-lines loop answers in ~20–60 ms.

Same isolation as the one-shot path: a separate child process on the workflows venv, same argv, env (PYTHONPATH /
PYTHONHOME dropped), cwd and CREATE_NO_WINDOW; the CLI runs every request exactly like a one-shot call (fresh Store,
pages re-read) and returns the stdout + exit code the one-shot call would have produced, so callers parse it unchanged.

Rules:
- Used only when cli.py declares ``SERVE_PROTOCOL = 1`` (an older cli.py — e.g. after an engine rollback — silently
  gets the one-shot path). Kill switches: env ``AURA_WORKFLOWS_WORKER=0`` or the file
  ``<hermes>/state/aura-workflows-worker.off`` (checked per call, no restart needed).
- At most ``POOL_SIZE`` workers; a request that finds them all busy runs one-shot instead of waiting.
- Before every call the files the worker runs are compared (inode, mtime, size): every *.py / *.json under the CLI's
  folder plus every kanban-ops module the worker reported as loaded. Any change → all workers are replaced, so engine
  deploys without a gateway restart keep working. Workers are also recycled after ``MAX_CALLS`` calls / ``MAX_AGE``.
- Per-call timeout → the worker is killed (respawned on the next call) and ``WorkerTimeout`` is raised (route: 504,
  as before). Worker cannot start / request not delivered → ``None`` (caller uses the one-shot path; a failed start
  also pauses the worker for ``RETRY_AFTER`` s). Worker died after the request was delivered → read-only ops return
  ``None`` (safe to repeat one-shot); other ops raise ``WorkerLost`` — they may have run, never run them twice.
"""

from __future__ import annotations

import itertools
import json
import os
import queue
import subprocess
import threading
import time
from pathlib import Path

PROTOCOL_MARK = "SERVE_PROTOCOL = 1"
TAG = b"@@aura-wf-serve@@ "
POOL_SIZE = 2
HELLO_TIMEOUT = 20.0
MAX_CALLS = 500
MAX_AGE = 30 * 60.0
RETRY_AFTER = 60.0


class WorkerTimeout(Exception):
    """The request ran longer than the timeout; the worker was killed."""


class WorkerLost(Exception):
    """The worker died after receiving a non-read-only request (it may have run)."""


class _Unavailable(Exception):
    """The request never reached a worker (start failed / pipe closed): safe to run one-shot."""


def _off_flag() -> Path:
    from hermes_constants import get_default_hermes_root

    return get_default_hermes_root() / "state" / "aura-workflows-worker.off"


def _stat(path: str):
    try:
        st = os.stat(path)
    except OSError:
        return (path, None)
    return (path, st.st_ino, st.st_mtime_ns, st.st_size)


def watch_signature(cli: Path, extra=()) -> tuple:
    """(inode, mtime, size) of every *.py/*.json under the CLI folder + the extra module files."""
    files = set(str(p) for p in extra)
    for dirpath, dirnames, filenames in os.walk(cli.parent):
        dirnames[:] = [d for d in dirnames if d != "__pycache__" and not d.startswith(".")]
        for name in filenames:
            if name.endswith((".py", ".json")) and not name.startswith("."):
                files.add(os.path.join(dirpath, name))
    return tuple(_stat(p) for p in sorted(files))


def supports_serve(cli: Path) -> bool:
    try:
        return PROTOCOL_MARK in cli.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False


class _Worker:
    def __init__(self, argv, env, cwd, gen):
        self.gen = gen
        self.calls = 0
        self.born = time.monotonic()
        self.ids = itertools.count(1)
        self.q: queue.Queue = queue.Queue()
        try:
            self.proc = subprocess.Popen(
                list(argv) + ["--serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, cwd=cwd, env=env,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError as exc:
            raise _Unavailable(f"start: {exc}") from None
        threading.Thread(target=self._reader, name="aura-wf-worker-reader", daemon=True).start()
        hello = self._next(HELLO_TIMEOUT)
        if not isinstance(hello, dict) or not hello.get("ready"):
            self.kill()
            raise _Unavailable("no hello")
        self.pid = hello.get("pid")
        self.modules = list(hello.get("modules") or [])

    def _reader(self):
        out = self.proc.stdout
        assert out is not None
        try:
            for line in iter(out.readline, b""):
                if line.startswith(TAG):  # anything else (a stray print) is not part of the protocol
                    try:
                        self.q.put(json.loads(line[len(TAG):].decode("utf-8", "replace")))
                    except ValueError:
                        self.q.put({"garbled": True})
        except (OSError, ValueError):
            pass
        self.q.put(None)

    def _next(self, timeout):
        try:
            return self.q.get(timeout=max(0.0, timeout))
        except queue.Empty:
            return "timeout"

    def alive(self) -> bool:
        return self.proc.poll() is None

    def fresh(self) -> bool:
        return self.alive() and self.calls < MAX_CALLS and time.monotonic() - self.born < MAX_AGE

    def call(self, payload: str, timeout: float):
        rid = next(self.ids)
        line = json.dumps({"id": rid, "stdin": payload}, ensure_ascii=False).encode("utf-8") + b"\n"
        stdin = self.proc.stdin
        try:
            assert stdin is not None
            stdin.write(line)
            stdin.flush()
        except (OSError, ValueError):
            self.kill()
            raise _Unavailable("write") from None
        deadline = time.monotonic() + timeout
        while True:
            msg = self._next(deadline - time.monotonic())
            if msg == "timeout":
                self.kill()
                raise WorkerTimeout()
            if msg is None or msg.get("garbled"):
                self.kill()
                raise WorkerLost()
            if msg.get("id") == rid:
                self.calls += 1
                self.modules = list(msg.get("modules") or self.modules)
                rc = msg.get("rc")
                return (rc if isinstance(rc, int) else 1), str(msg.get("stdout") or "")

    def kill(self):
        try:
            if self.proc.poll() is None:
                self.proc.kill()
            self.proc.wait(timeout=5)
        except Exception:  # best effort
            pass
        for f in (self.proc.stdin, self.proc.stdout):
            try:
                if f is not None:
                    f.close()
            except Exception:
                pass


class Pool:
    def __init__(self, size: int = POOL_SIZE):
        self.size = size
        self.lock = threading.Lock()
        self.idle: list[_Worker] = []
        self.busy = 0
        self.key = None
        self.sig = None
        self.supported = False
        self.gen = 0
        self.modules: set[str] = set()
        self.paused_until = 0.0
        self.stats = {"worker": 0, "oneshot": 0, "spawned": 0, "restarts": 0}

    def enabled(self) -> bool:
        if os.environ.get("AURA_WORKFLOWS_WORKER", "").strip() == "0":
            return False
        try:
            return not _off_flag().exists()
        except Exception:
            return True

    def _retire_locked(self):
        old, self.idle = self.idle, []
        for w in old:
            w.kill()
        self.gen += 1

    def shutdown(self):
        with self.lock:
            self._retire_locked()
            self.key = self.sig = None

    def call(self, argv, env, cli: Path, payload: str, timeout: float, read_only: bool):
        """(rc, stdout) from a worker, or None → caller runs the one-shot path."""
        if not self.enabled() or time.monotonic() < self.paused_until:
            return self._oneshot()
        key = (tuple(argv), str(cli.parent), tuple(sorted(env.items())))
        with self.lock:
            extra = tuple(self.modules)
        sig = watch_signature(cli, extra)
        with self.lock:
            if key != self.key or sig != self.sig:
                if self.key is not None:
                    self.stats["restarts"] += 1
                self._retire_locked()
                self.key, self.sig = key, sig
                self.supported = supports_serve(cli)
            if not self.supported:
                return self._oneshot()
            w = None
            while self.idle and w is None:
                w = self.idle.pop()
                if not w.fresh():
                    w.kill()
                    w = None
            if w is None and self.busy >= self.size:
                return self._oneshot()
            self.busy += 1
            gen = self.gen
        try:
            if w is None:
                try:
                    w = _Worker(argv, env, str(cli.parent), gen)
                except _Unavailable:
                    self.paused_until = time.monotonic() + RETRY_AFTER
                    return self._oneshot()
                self.stats["spawned"] += 1
            try:
                got = w.call(payload, timeout)
            except _Unavailable:
                w = None
                return self._oneshot()
            except WorkerLost:
                w = None
                if read_only:
                    return self._oneshot()
                raise
            except WorkerTimeout:
                w = None
                raise
            self.stats["worker"] += 1
            return got
        finally:
            with self.lock:
                self.busy -= 1
                if w is not None:
                    new = set(w.modules) - self.modules
                    if new and w.gen == self.gen and self.sig is not None:
                        # modules imported lazily join the watch list (stat them now, same generation)
                        self.modules |= new
                        self.sig = tuple(sorted(set(self.sig) | {_stat(p) for p in new}))
                    if w.gen == self.gen and w.fresh():
                        self.idle.append(w)
                    else:
                        w.kill()

    def _oneshot(self) -> None:
        self.stats["oneshot"] += 1


POOL = Pool()
