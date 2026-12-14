from types import SimpleNamespace
from fastapi import FastAPI
from fastapi.testclient import TestClient


def test_founder_inbox(monkeypatch):
    from hermes_cli.web_routers import aura

    app = FastAPI()
    app.state.auth_required = True
    app.include_router(aura.router)
    client = TestClient(app)
    url = "/api/aura/requests"
    row = dict(
        id="sample",
        title="Sample",
        status="pending",
        version=1,
        sha256=None,
        secret="hidden",
    )
    data = SimpleNamespace(
        list_requests=lambda: [row],
        get_request=lambda key: row,
        decide=lambda key, action, note, channel: row.update(
            status=action, channel=channel
        ),
    )
    monkeypatch.setattr(aura, "ledger", lambda: data)
    monkeypatch.setattr(aura, "owner", lambda: "founder")
    session = SimpleNamespace(user_id="other", provider="basic")

    @app.middleware("http")
    async def auth(request, call_next):
        request.state.session = session
        return await call_next(request)

    assert client.get(url).status_code == 403
    session.user_id = "founder"
    assert client.get(url).json()[0]["title"] == "Sample"
    assert "secret" not in client.get(url).text
    payload = dict(version=1, sha256=None, action="approved", note="")
    path = url + "/sample"
    assert client.post(path, json=payload).status_code == 403
    kwargs = dict(headers={"Origin": "http://testserver", "X-Aura-Decision": "1"})
    assert client.post(path, json=dict(payload, version=2), **kwargs).status_code == 409
    assert client.post(path, json=payload, **kwargs).json()["channel"] == "web"
    assert client.post(path, json=payload, **kwargs).status_code == 409
    app.state.auth_required = False
    assert client.get(url).status_code == 403
