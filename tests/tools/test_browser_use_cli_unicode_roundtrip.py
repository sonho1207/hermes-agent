"""Browser stdout must survive non-UTF8 parent locales (including emoji tabs)."""
import json
import os
import subprocess
import sys

from tools import browser_use_cli as bu
from tools.registry import registry


def test_exec_unicode_roundtrip_with_legacy_parent_locale(monkeypatch, tmp_path):
    # Exercise actual pipe I/O, not a fake CompletedProcess. Locale is the seam;
    # no host OS or platform identity is patched.
    monkeypatch.setattr(subprocess, '_text_encoding', lambda: 'cp1252')
    monkeypatch.setattr(bu, '_route_backend', lambda *args, **kwargs: None)
    monkeypatch.setattr(bu, '_workspace_dir', lambda task_id: str(tmp_path))
    monkeypatch.setattr(bu, '_base_subprocess_env', lambda: dict(os.environ))
    emitter = "import sys; data=sys.stdin.buffer.read(); sys.stdout.buffer.write(data)"
    monkeypatch.setattr(bu, '_find_cli', lambda: [sys.executable, '-c', emitter])
    # ASCII code still elicits non-ASCII tab output in the live harness. Here
    # roundtrip non-ASCII input as well to cover both directions of the pipe.
    marker = "# Kiểm tra hóa đơn 🐴\nprint('Đã kết nối')\n"
    result = registry.dispatch('browser_exec', {'code': marker})
    if isinstance(result, str):
        result = json.loads(result)
    assert result['success'], result
    assert result['output'] == marker
