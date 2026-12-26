import asyncio
import hashlib
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock

import pytest

FOUNDER = 1001
APPROVALS = "http://dashboard.test/approvals"


def _route():
    from hermes_cli import aura_telegram as bridge
    return bridge.FounderRoute(FOUNDER, APPROVALS)


@pytest.fixture
def ledger(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    from hermes_cli import aura_ledger
    assert aura_ledger._path().parent == tmp_path / "state"
    return aura_ledger


def test_snapshot(ledger, tmp_path, monkeypatch):
    path = tmp_path / "quote.pdf"
    data = b"%PDF-1.7\n%%EOF"
    path.write_bytes(data)
    row = ledger.create_request("Quote", "Final", "sales", path)
    path.unlink()
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "profiles" / "sales"))
    assert ledger.list_requests() == [row]
    assert row["filename"] == path.name
    assert row["sha256"] == hashlib.sha256(data).hexdigest()
    assert ledger.read_pdf(row["id"]) == data
    with sqlite3.connect(ledger._path()) as db:
        db.execute("UPDATE requests SET pdf=x'00'")
    db.close()
    with pytest.raises(ValueError):
        ledger.read_pdf(row["id"])
    with pytest.raises(ValueError):
        ledger.decide(row["id"], "approved", "", "web")


def test_versions(ledger):
    first = ledger.create_request("Title", "A", "sales")
    second = ledger.create_request("Title", "B", "sales", supersedes=first["id"])
    assert second["supersedes"] == first["id"]
    assert second["version"] == 2 and first["id"] != second["id"]
    assert ledger.get_request(first["id"])["status"] == "superseded"
    with pytest.raises(ValueError):
        ledger.create_request("Title", "C", "sales", supersedes=first["id"])
    with pytest.raises(ValueError):
        ledger.decide(first["id"], "approved", "", "web")
    for action in ("pending", "allow", "superseded", None):
        with pytest.raises(ValueError):
            ledger.decide(second["id"], action, "", "web")
    decision = ledger.decide(second["id"], "revision", "Sửa", "web")
    third = ledger.create_request("Title", "C", "sales", supersedes=second["id"])
    assert third["version"] == 3 and third["status"] == "pending"
    assert ledger.get_request(second["id"]) == decision
    assert decision["decision_note"] == "Sửa" and decision["decided_at"] >= second["created"]


def test_race(ledger):
    key = ledger.create_request("Title", "A", "sales")["id"]

    def click(channel):
        try:
            return ledger.decide(key, "approved" if channel == "web" else "rejected", "", channel)
        except ValueError:
            return None

    with ThreadPoolExecutor(4) as pool:
        winners = list(filter(None, pool.map(click, ["web", "telegram"] * 4)))
    assert winners == [ledger.get_request(key)]


@pytest.mark.parametrize("channel", ["web", "telegram"])
def test_telegram(ledger, channel):
    from hermes_cli import aura_telegram as bridge

    async def exercise():
        founder = FOUNDER
        route = _route()
        bot = NS(id=901, send_message=AsyncMock(return_value=NS(message_id=73)), edit_message_text=AsyncMock())
        app = NS(bot=bot, running=True, add_handler=lambda h: handlers.append(h))
        handlers = []
        other = NS(_hermes_profile_name="sales", _app=app)
        assert bridge.install(app, other, route) is None and not handlers
        adapter = NS(_hermes_profile_name="default", _app=app, is_connected=True, is_running=True)
        task = bridge.install(app, adapter, route)
        assert len(handlers) == 1
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        row = ledger.create_request("Title", "A", "sales")
        key = row["id"]
        await asyncio.gather(bridge.deliver_one(bot, route), bridge.deliver_one(bot, route))
        bot.send_message.assert_awaited_once()
        sent = bot.send_message.await_args.kwargs
        assert sent["chat_id"] == founder and "http" not in sent["text"]
        buttons = sent["reply_markup"].inline_keyboard[0]
        assert len(buttons) == 3 and all(len(x.callback_data.encode()) <= 64 for x in buttons)
        msg = NS(chat=NS(type="private", id=founder), message_id=73, from_user=NS(id=901))
        q = NS(from_user=NS(id=founder), message=msg, data=buttons[0].callback_data, answer=AsyncMock())
        update = NS(callback_query=q)
        callback = handlers[0].callback
        for obj, field, wrong in [(msg.chat, "type", "group"), (msg.chat, "id", 123), (q.from_user, "id", 123),
                                  (msg, "message_id", 72), (msg.from_user, "id", 902), (q, "message", None)]:
            old = getattr(obj, field)
            setattr(obj, field, wrong)
            await callback(update, NS(bot=bot))
            setattr(obj, field, old)
            assert ledger.get_request(key)["status"] == "pending"
        if channel == "web":
            ledger.decide(key, "approved", "OK", channel)
        else:
            await callback(update, NS(bot=bot))
        await bridge.deliver_one(bot, route)
        q.data = buttons[1].callback_data
        await callback(update, NS(bot=bot))
        assert ledger.get_request(key)["channel"] == channel
        assert ledger.get_request(key)["status"] == "approved"
        bot.edit_message_text.assert_awaited_once()
        edit = bot.edit_message_text.await_args.kwargs
        assert edit["message_id"] == 73 and edit["chat_id"] == founder and edit["reply_markup"] is None

    asyncio.run(exercise())


def test_uncertain_send_not_repeated(ledger):
    from hermes_cli import aura_telegram as bridge
    ledger.create_request("Title", "A", "sales")
    bot = NS(send_message=AsyncMock(side_effect=TimeoutError()))
    asyncio.run(bridge.deliver_one(bot, _route()))
    asyncio.run(bridge.deliver_one(bot, _route()))
    bot.send_message.assert_awaited_once()


def test_cli(ledger, capsys):
    import json
    ledger.main(["--title", "Title", "--body", "A", "--profile", "sales"])
    assert json.loads(capsys.readouterr().out) == ledger.list_requests()[0]


def test_rate_limit_reschedules(ledger, monkeypatch):
    from hermes_cli import aura_telegram as bridge
    from telegram.error import RetryAfter
    key = ledger.create_request("Title", "A", "sales")["id"]
    monkeypatch.setenv("PTB_TIMEDELTA", "1")
    bot = NS(send_message=AsyncMock(side_effect=[RetryAfter(3), NS(message_id=42)]))
    asyncio.run(bridge.deliver_one(bot, _route()))
    with ledger._db() as db:
        row = db.execute("SELECT notified, retry_at FROM requests WHERE id=?", (key,)).fetchone()
        assert row["notified"] is None and row["retry_at"] > 0
    asyncio.run(bridge.deliver_one(bot, _route()))
    bot.send_message.assert_awaited_once()


def test_plugin_worker(ledger):
    from hermes_cli import aura_telegram as bridge
    from telegram import Update

    async def run():
        factories, handlers = [], []
        bridge.register(NS(register_telegram_handler=factories.append), founder_id=str(FOUNDER),
                        approvals_url=APPROVALS + "/")
        ledger.create_request("Title", "A", "sales")
        event = asyncio.Event()

        async def sent(**kwargs):
            assert kwargs["chat_id"] == FOUNDER and "http" not in kwargs["text"]
            event.set()
            return NS(message_id=7)

        app = NS(bot=NS(send_message=sent), running=True, add_handler=handlers.append)
        adapter = NS(_app=app, is_connected=True)
        worker = factories[0](app, adapter)
        await asyncio.wait_for(event.wait(), timeout=4)
        for prefix in ("ea:", "sc:", "cl:", "aura:"):
            update = Update.de_json({"update_id": 1, "callback_query": {"id": "q", "chat_instance": "0",
                "from": {"id": FOUNDER, "is_bot": False, "first_name": "Test"}, "data": prefix}}, None)
            assert bool(handlers[0].check_update(update)) == (prefix == "aura:")
        app.running = False
        await asyncio.wait_for(worker, timeout=5)

    asyncio.run(run())


def test_withdraw(ledger):
    key = ledger.create_request("Title", "A", "sales")["id"]
    row = ledger.withdraw(key, "Luồng bị dừng")
    assert row["status"] == "withdrawn" and row["channel"] == "system"
    assert row["decision_note"] == "Luồng bị dừng" and row["decided_at"] >= row["created"]
    for action in ("approved", "rejected", "revision"):
        with pytest.raises(ValueError):
            ledger.decide(key, action, "", "web")
    with pytest.raises(ValueError):
        ledger.withdraw(key, "again")
    assert ledger.get_request(key) == row
    decided = ledger.create_request("Title", "B", "sales")["id"]
    ledger.decide(decided, "approved", "", "web")
    with pytest.raises(ValueError):
        ledger.withdraw(decided, "late")
    assert ledger.get_request(decided)["status"] == "approved"
    for bad in (("missing", ""), (None, ""), (key, None)):
        with pytest.raises(ValueError):
            ledger.withdraw(*bad)
    with pytest.raises(ValueError):
        ledger.decide(ledger.create_request("Title", "C", "sales")["id"], "approved", "", "system")


def test_telegram_withdrawn_edits_card(ledger):
    from hermes_cli import aura_telegram as bridge

    async def exercise():
        route = _route()
        bot = NS(id=901, send_message=AsyncMock(return_value=NS(message_id=73)), edit_message_text=AsyncMock())
        key = ledger.create_request("Title", "A", "sales")["id"]
        await bridge.deliver_one(bot, route)
        assert bot.send_message.await_args.kwargs["reply_markup"] is not None
        ledger.withdraw(key, "Luồng bị xóa")
        assert await bridge.deliver_one(bot, route)
        bot.edit_message_text.assert_awaited_once()
        edit = bot.edit_message_text.await_args.kwargs
        assert edit["message_id"] == 73 and edit["chat_id"] == FOUNDER and edit["reply_markup"] is None
        assert "Đã rút" in edit["text"] and "Luồng bị xóa" in edit["text"]
        with ledger._db() as db:
            assert db.execute("SELECT notified FROM requests WHERE id=?", (key,)).fetchone()[0] == "withdrawn"
        assert not await bridge.deliver_one(bot, route)
        # Withdrawn before it was ever sent: nothing goes to Telegram.
        ledger.withdraw(ledger.create_request("Title", "B", "sales")["id"], "")
        assert not await bridge.deliver_one(bot, route)
        bot.send_message.assert_awaited_once()

    asyncio.run(exercise())


def test_workflow_engine_requests_on_telegram(ledger):
    """'[wf:…]' requests belong to the Luồng việc engine (kanban-ops followup skips them), but the
    ledger/Telegram outbox treats them like any request: a pending weekly approval reaches the Founder
    with the three buttons; the engine's own start request, created and approved at once, sends nothing."""
    from hermes_cli import aura_telegram as bridge

    async def exercise():
        route = _route()
        bot = NS(id=901, send_message=AsyncMock(return_value=NS(message_id=81)), edit_message_text=AsyncMock())
        start = ledger.create_request("[wf:run_9b86012622a8:start] Chạy luồng: Email 2 lần", "A", "default")
        ledger.decide(start["id"], "approved", "Anh bấm Chạy trên trang Luồng việc", "web")
        assert not await bridge.deliver_one(bot, route)
        bot.send_message.assert_not_awaited()
        week = ledger.create_request("[wf:run_9b86012622a8:gui_1:w1] Duyệt tuần 1: Gửi email", "B", "default")
        assert await bridge.deliver_one(bot, route)
        sent = bot.send_message.await_args.kwargs
        assert sent["chat_id"] == FOUNDER and "Duyệt tuần 1: Gửi email" in sent["text"] and "[wf:" not in sent["text"]
        buttons = sent["reply_markup"].inline_keyboard[0]
        assert [b.callback_data for b in buttons] == [f"aura:{week['id']}:{a}" for a in ("approved", "rejected", "revision")]
        ledger.decide(week["id"], "approved", "", "telegram")
        assert await bridge.deliver_one(bot, route)
        assert bot.edit_message_text.await_args.kwargs["reply_markup"] is None
        bot.send_message.assert_awaited_once()

    asyncio.run(exercise())


def test_post_approval_shows_posts_not_link(ledger, tmp_path, monkeypatch):
    """Founder 26/12/2026: a weekly post approval shows each post (image + full text) right before the
    decision message with the buttons; no dashboard link, no '[wf:…]' prefix; edits send no new posts."""
    from hermes_cli import aura_telegram as bridge

    kdb = tmp_path / "kanban.db"
    monkeypatch.setenv("HERMES_KANBAN_DB", str(kdb))
    img = tmp_path / "a.png"
    img.write_bytes(b"\x89PNG\r\n\x1a\n")
    with sqlite3.connect(kdb) as db:
        db.execute("CREATE TABLE tasks (id TEXT PRIMARY KEY, body TEXT)")
        db.execute("CREATE TABLE task_attachments (id INTEGER PRIMARY KEY, task_id TEXT, filename TEXT, stored_path TEXT)")
        db.execute("INSERT INTO tasks VALUES ('t_aaaa1111', ?)",
                   ("Fanpage | Trang A\r\nBài 1/2 · 09:00 ngày 04/01/2027 · Duyệt = đăng đúng lịch\r\n"
                    "Ảnh #7 · abc\r\n\r\n🌰 TIÊU ĐỀ\r\n\r\nThân bài.",))
        db.execute("INSERT INTO tasks VALUES ('t_bbbb2222', 'Việc thường không phải bài')")
        db.execute("INSERT INTO task_attachments VALUES (7, 't_aaaa1111', 'a.png', ?)", (str(img),))
    db.close()
    calls = []

    async def send_photo(**kw):
        calls.append(("photo", kw))

    async def send_message(**kw):
        calls.append(("text", kw))
        return NS(message_id=90 + len(calls))

    async def exercise():
        route = _route()
        bot = NS(id=901, send_photo=send_photo, send_message=send_message, edit_message_text=AsyncMock())
        week = ledger.create_request("[wf:run_1:dang:w1] Duyệt đợt tuần 1: 1 bài Fanpage",
                                     "Chiến dịch\n\n[t_aaaa1111] 09:00 04/01 · tiêu đề cũ · nội dung x\n[t_bbbb2222] khác",
                                     "default")
        assert await bridge.deliver_one(bot, route)
        kinds = [k for k, _ in calls]
        assert kinds == ["photo", "text", "text"]
        assert calls[0][1]["caption"].startswith("Fanpage | Trang A\nBài 1/2 · 09:00")
        assert calls[1][1]["text"] == "🌰 TIÊU ĐỀ\n\nThân bài."
        card = calls[2][1]
        assert card["reply_markup"] is not None and "http" not in card["text"] and "[wf:" not in card["text"]
        assert "Bài 1/2 · 09:00 ngày 04/01/2027" in card["text"] and "tiêu đề cũ" not in card["text"]
        with sqlite3.connect(ledger._path()) as db:
            assert db.execute("SELECT message_id FROM requests WHERE id=?", (week["id"],)).fetchone()[0] == 93
        db.close()
        ledger.decide(week["id"], "approved", "", "telegram")
        assert await bridge.deliver_one(bot, route)
        assert len(calls) == 3 and bot.edit_message_text.await_args.kwargs["message_id"] == 93

    asyncio.run(exercise())
