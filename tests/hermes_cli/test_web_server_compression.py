"""Selective gzip for Webapp payloads (hermes_cli.web_server_compression)."""

import gzip

from starlette.applications import Starlette
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from hermes_cli.web_server_compression import CompressibleGZipMiddleware

BIG = "x" * 50_000


def _app():
    async def js(request):
        return Response("console.log(1);" * 5000, media_type="application/javascript")

    async def board(request):
        return JSONResponse({"tasks": [BIG]})

    async def small(request):
        return JSONResponse({"ok": True})

    async def png(request):
        return Response(b"\x89PNG" + b"\0" * 50_000, media_type="image/png")

    async def partial(request):
        return Response(BIG, status_code=206, media_type="text/plain")

    async def sse(request):
        async def events():
            for i in range(3):
                yield f"data: {BIG}\n\n"

        return StreamingResponse(events(), media_type="text/event-stream")

    app = Starlette(
        routes=[
            Route("/assets/main.js", js),
            Route("/board", board),
            Route("/small", small),
            Route("/img.png", png),
            Route("/partial", partial),
            Route("/sse", sse),
        ]
    )
    app.add_middleware(CompressibleGZipMiddleware)
    return TestClient(app)


GZ = {"Accept-Encoding": "gzip"}


def _raw(client, path, headers):
    with client.stream("GET", path, headers=headers) as r:
        return r, b"".join(r.iter_raw())


def test_bundle_and_json_are_gzipped():
    c = _app()
    for path in ("/assets/main.js", "/board"):
        r, raw = _raw(c, path, GZ)
        assert r.headers["content-encoding"] == "gzip"
        assert "accept-encoding" in r.headers["vary"].lower()
        assert len(gzip.decompress(raw)) > len(raw) * 5


def test_no_gzip_without_accept_encoding_or_for_small_bodies():
    c = _app()
    r, _ = _raw(c, "/board", {"Accept-Encoding": "identity"})
    assert "content-encoding" not in r.headers
    r, _ = _raw(c, "/small", GZ)
    assert "content-encoding" not in r.headers


def test_binary_partial_range_and_sse_pass_through():
    c = _app()
    for path in ("/img.png", "/partial", "/sse"):
        r, _ = _raw(c, path, GZ)
        assert "content-encoding" not in r.headers, path
    r, _ = _raw(c, "/board", {**GZ, "Range": "bytes=0-10"})
    assert "content-encoding" not in r.headers


def _passthrough_app():
    from starlette.responses import RedirectResponse

    async def redirect(request):
        return RedirectResponse("/login?next=%2F", status_code=302)

    async def missing(request):
        return JSONResponse({"detail": "Not Found " + BIG}, status_code=404)

    async def not_modified(request):
        return Response(status_code=304)

    async def octet(request):
        return Response(b"\0" * 50_000, media_type="application/octet-stream")

    async def icon(request):
        return Response(b"\0" * 50_000, media_type="image/x-icon")

    async def octet_stream(request):
        async def chunks():
            for _ in range(3):
                yield b"\1" * 20_000

        return StreamingResponse(chunks(), media_type="application/octet-stream")

    app = Starlette(
        routes=[
            Route("/", redirect),
            Route("/missing", missing),
            Route("/etag", not_modified),
            Route("/blob", octet),
            Route("/favicon.ico", icon),
            Route("/blob-stream", octet_stream),
        ]
    )
    app.add_middleware(CompressibleGZipMiddleware)
    return TestClient(app, raise_server_exceptions=True)


def test_non_compressible_responses_keep_status_and_body_with_gzip_client():
    # Regression: with Starlette 1.9 these returned HTTP 500 ("Expected ASGI message
    # 'http.response.start', but got 'http.response.body'") for any gzip-capable browser.
    c = _passthrough_app()
    expected = {
        "/": (302, 0),
        "/missing": (404, None),
        "/etag": (304, 0),
        "/blob": (200, 50_000),
        "/favicon.ico": (200, 50_000),
        "/blob-stream": (200, 60_000),
    }
    for path, (status, size) in expected.items():
        with c.stream("GET", path, headers=GZ, follow_redirects=False) as r:
            raw = b"".join(r.iter_raw())
        assert r.status_code == status, path
        assert "content-encoding" not in r.headers, path
        if size is not None:
            assert len(raw) == size, path
    r = c.get("/", headers=GZ, follow_redirects=False)
    assert r.headers["location"] == "/login?next=%2F"


def test_web_server_registers_middleware_inside_cors():
    # Source-level: importing web_server touches the host's runtime paths, which the suite's
    # real-home guard forbids. CORS must stay outermost (added last), gzip right inside it.
    from pathlib import Path

    import hermes_cli

    src = (Path(hermes_cli.__file__).parent / "web_server.py").read_text(encoding="utf-8")
    gz = src.index("app.add_middleware(_CompressibleGZip)")
    cors = src.index("app.add_middleware(_LocalOriginCORSMiddleware")
    assert gz < cors
    assert "app.add_middleware(" not in src[cors + 1 :]
