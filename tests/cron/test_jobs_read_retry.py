"""jobs.json reads survive a transient Windows lock (Errno 13) but still fail on a real denial."""
import builtins
import sys

import pytest

import cron.jobs as jobs_mod


def _flaky_open(monkeypatch, failures: int, exc_factory):
    real_open = builtins.open
    calls = {"n": 0}

    def fake_open(path, *a, **kw):
        if str(path).endswith("jobs.json") and calls["n"] < failures:
            calls["n"] += 1
            raise exc_factory()
        return real_open(path, *a, **kw)

    monkeypatch.setattr(builtins, "open", fake_open)
    monkeypatch.setattr(jobs_mod.time, "sleep", lambda s: None)
    return calls


def _perm_error():
    e = PermissionError(13, "Permission denied")
    return e


def test_transient_lock_is_retried(tmp_path, monkeypatch):
    monkeypatch.setattr(jobs_mod.sys, "platform", "win32")
    f = tmp_path / "jobs.json"
    f.write_text('{"jobs": []}', encoding="utf-8")
    calls = _flaky_open(monkeypatch, 2, _perm_error)
    data, strict = jobs_mod._parse_jobs_file(f)
    assert data == {"jobs": []} and strict is False
    assert calls["n"] == 2


def test_persistent_denial_still_raises(tmp_path, monkeypatch):
    monkeypatch.setattr(jobs_mod.sys, "platform", "win32")
    f = tmp_path / "jobs.json"
    f.write_text('{"jobs": []}', encoding="utf-8")
    calls = _flaky_open(monkeypatch, 99, _perm_error)
    with pytest.raises(PermissionError):
        jobs_mod._parse_jobs_file(f)
    assert calls["n"] == len(jobs_mod._READ_JOBS_RETRY_DELAYS_S) + 1


def test_no_retry_off_windows(tmp_path, monkeypatch):
    monkeypatch.setattr(jobs_mod.sys, "platform", "linux")
    f = tmp_path / "jobs.json"
    f.write_text('{"jobs": []}', encoding="utf-8")
    calls = _flaky_open(monkeypatch, 1, _perm_error)
    with pytest.raises(PermissionError):
        jobs_mod._parse_jobs_file(f)
    assert calls["n"] == 1


def test_missing_file_not_retried(tmp_path, monkeypatch):
    monkeypatch.setattr(jobs_mod.sys, "platform", "win32")
    calls = _flaky_open(monkeypatch, 1, lambda: FileNotFoundError(2, "nope"))
    with pytest.raises(FileNotFoundError):
        jobs_mod._parse_jobs_file(tmp_path / "jobs.json")
    assert calls["n"] == 1
