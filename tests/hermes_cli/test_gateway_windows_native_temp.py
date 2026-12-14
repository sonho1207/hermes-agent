"""Windows gateways must not inherit shell-private/native-invalid temp paths."""
import ctypes
import json
import os
from pathlib import Path
import subprocess
import sys

import pytest


@pytest.mark.platforms("windows")
def test_gateway_launch_and_restart_use_stable_native_temp(monkeypatch, tmp_path):
    from hermes_cli import gateway_windows as w
    monkeypatch.setenv('HERMES_HOME', str(tmp_path))
    for key in ('TMP', 'TEMP', 'TMPDIR'):
        monkeypatch.setenv(key, '/c/nonexistent/.hermes-tmp.removed')
    local = tmp_path / 'Local AppData'
    monkeypatch.setenv('LOCALAPPDATA', str(local))
    argv, _cwd, launch = w._build_gateway_argv()
    _, _, restart = w.windowless_gateway_restart_spec(argv)
    probe = "import ctypes,json,os; b=ctypes.create_unicode_buffer(32768); ctypes.windll.kernel32.GetTempPathW(len(b),b); print(json.dumps([b.value,os.path.isdir(b.value)]))"
    for overlay in (launch, restart):
        env = {**os.environ, **overlay}
        result = subprocess.run([sys.executable, '-c', probe], env=env, capture_output=True, text=True, check=True)
        path, exists = json.loads(result.stdout)
        assert exists, path
        assert all(Path(env[key]).is_absolute() and Path(env[key]).is_dir() for key in ('TMP', 'TEMP', 'TMPDIR'))
        assert '.hermes-tmp.' not in path
