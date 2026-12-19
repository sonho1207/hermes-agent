"""Gzip for the text payloads the Webapp/dashboard downloads (bundles, CSS, JSON).

The Webapp renderer is ~10 MB of JS/CSS and the Kanban board JSON grows with every finished task;
served uncompressed over a LAN that is several seconds per cold load. Starlette's stock
``GZipMiddleware`` compresses every response type and status, which would break byte-range media
(206 + gzip makes seeking impossible) and waste CPU on already-compressed images, audio and video.

``CompressibleGZipMiddleware`` therefore only compresses when all of these hold:

- the client sent ``Accept-Encoding: gzip`` and no ``Range`` header;
- the response status is 200 and has no ``Content-Encoding`` yet;
- the content type is text-like (see ``COMPRESSIBLE_TYPES``);
- ``text/event-stream`` stays excluded (Starlette's own default), so SSE still flushes per event.

WebSocket traffic is never touched.
"""

from __future__ import annotations

from starlette.datastructures import Headers
from starlette.middleware.gzip import GZipMiddleware, GZipResponder
from starlette.types import Message, Receive, Scope, Send

COMPRESSIBLE_TYPES = frozenset(
    {
        "application/javascript",
        "application/json",
        "application/manifest+json",
        "application/wasm",
        "application/xml",
        "font/otf",
        "font/ttf",
        "image/svg+xml",
        "text/css",
        "text/html",
        "text/javascript",
        "text/markdown",
        "text/plain",
        "text/xml",
    }
)


def _is_compressible(message: Message) -> bool:
    if message.get("status", 200) != 200:
        return False
    content_type = Headers(raw=message.get("headers", [])).get("content-type", "")
    return content_type.split(";", 1)[0].strip().lower() in COMPRESSIBLE_TYPES


class _CompressibleGZipResponder(GZipResponder):
    """Pass non-compressible responses straight through; delegate the rest to Starlette.

    The pass-through is handled here rather than by flipping Starlette's internal flags:
    Starlette holds back ``http.response.start`` until it sees the body, and across versions
    (1.3 vs 1.9) it differs in whether an "excluded" response's start message has already
    been sent. Setting the flag after the fact made redirects, 304/404 and other
    non-200 responses emit a body without a start message (ASGI RuntimeError → HTTP 500).
    """

    _passthrough = False

    async def send_with_compression(self, message: Message) -> None:
        if message["type"] == "http.response.start" and not _is_compressible(message):
            self._passthrough = True
            await self.send(message)
            return
        if self._passthrough:
            await self.send(message)
            return
        await super().send_with_compression(message)


class CompressibleGZipMiddleware(GZipMiddleware):
    def __init__(self, app, minimum_size: int = 1024, compresslevel: int = 6) -> None:
        super().__init__(app, minimum_size=minimum_size, compresslevel=compresslevel)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            headers = Headers(scope=scope)
            if "gzip" in headers.get("accept-encoding", "") and "range" not in headers:
                responder = _CompressibleGZipResponder(self.app, self.minimum_size, compresslevel=self.compresslevel)
                await responder(scope, receive, send)
                return
        await self.app(scope, receive, send)
