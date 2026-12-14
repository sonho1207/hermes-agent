"""Environment a detached Windows gateway is launched with, beyond its fixed ``_GATEWAY_ENV``.

A detached gateway outlives the shell that started it. When that shell had a private temporary
directory (an SSH session's, or a sandboxed terminal's), the inherited ``TMP``/``TEMP`` point at a
folder Windows deletes on logoff, and every later temp file the gateway or its children write
fails. The detached spawn and the windowless restart therefore pin the temp variables to the
user's own ``%LOCALAPPDATA%\\Temp``. The Scheduled Task / Startup launchers need nothing: Windows
starts them in the user's logon environment, and their env block is the fixed template that
``gateway_runtime_service_identity`` verifies.
"""

from __future__ import annotations

import os
from pathlib import Path


def native_gateway_temp_env() -> dict[str, str]:
    """``TMP``/``TEMP``/``TMPDIR`` → the user's ``%LOCALAPPDATA%\\Temp`` (created when missing)."""
    local = Path(os.environ.get("LOCALAPPDATA", ""))
    if not local.is_absolute():
        local = Path.home() / "AppData" / "Local"
    directory = local / "Temp"
    directory.mkdir(parents=True, exist_ok=True)
    return dict.fromkeys(("TMP", "TEMP", "TMPDIR"), str(directory))
