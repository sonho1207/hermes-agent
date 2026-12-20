"""Default gateway only: call register(ctx, founder_id=..., approvals_url=...) from the trusted
plugin's register hook. The founder's Telegram id and the dashboard URL belong to the deployment,
so the plugin that owns them passes them in.

The request itself is the outbox. Reserve sends before transport. A send with
unknown outcome stays 'sending' for manual reconciliation; edits are idempotent.
"""
import asyncio
from dataclasses import dataclass
from datetime import timedelta
from functools import partial
import logging
import re
import time

from hermes_constants import get_default_hermes_root, get_hermes_home
from hermes_cli import aura_ledger as ledger

_ACTIONS = {"approved": "Duyệt", "rejected": "Từ chối", "revision": "Yêu cầu sửa"}
_STATUS = {"approved": "Đã duyệt", "rejected": "Đã từ chối", "revision": "Cần sửa",
           "superseded": "Đã thay thế", "withdrawn": "Đã rút", "pending": "Chờ duyệt"}
_tasks = set()
log = logging.getLogger(__name__)


@dataclass(frozen=True)
class FounderRoute:
    founder_id: int
    approvals_url: str  # dashboard approvals page; the request id is appended as ?id=


def _claim():
    if not ledger._path().is_file():
        return None
    with ledger._db(write=True) as db:
        now = time.time()
        row = db.execute(f"""SELECT {ledger._FIELDS}, message_id FROM requests
            WHERE retry_at <= ? AND ((message_id IS NULL AND notified IS NULL AND status='pending')
            OR (message_id IS NOT NULL AND notified != status)) ORDER BY created LIMIT 1""", (now,)).fetchone()
        if row is None:
            return None
        db.execute("UPDATE requests SET notified='sending',retry_at=? WHERE id=?", (now + 60, row["id"]))
        return dict(row)


def _reschedule(key, seconds):
    with ledger._db(write=True) as db:
        db.execute("UPDATE requests SET notified=CASE WHEN message_id IS NULL THEN NULL ELSE notified END, "
                   "retry_at=? WHERE id=?", (time.time() + seconds + 1, key))


def _receipt(row, message_id):
    with ledger._db(write=True) as db:
        # If a decision raced sendMessage, notified differs from status: queue the edit.
        db.execute("UPDATE requests SET message_id=?, notified=?, retry_at=0 WHERE id=?",
                   (message_id, row["status"], row["id"]))


def _card(row, route):
    from telegram import InlineKeyboardButton, InlineKeyboardMarkup

    key = row["id"]
    url = f"{route.approvals_url}?id={key}"
    text = (f"AURASOFT OS • {_STATUS[row['status']]} • v{row['version']} • {row['profile'][:60]}\n"
            f"{row['title'][:180]}\n{row['body'][:800]}\n")
    if row["filename"]:
        text += f"PDF: {row['filename'][:120]} • SHA-256: {row['sha256']}\n"
    if row["channel"]:
        text += f"{row['channel']}: {row['decision_note'][:300]}\n"
    text += f"Xem đầy đủ: {url}\nChỉ ghi nhận quyết định, không tự gửi khách."
    keyboard = None
    if row["status"] == "pending":
        keyboard = InlineKeyboardMarkup([[
            InlineKeyboardButton(label, callback_data=f"aura:{key}:{action}")
            for action, label in _ACTIONS.items()
        ]])
    return dict(chat_id=route.founder_id, text=text, reply_markup=keyboard, parse_mode=None,
                disable_web_page_preview=True)


async def deliver_one(bot, route):
    from telegram.error import BadRequest, RetryAfter

    row = await asyncio.to_thread(_claim)
    if not row:
        return False
    mid = row["message_id"]
    try:
        card = _card(row, route)
        if mid is None:
            mid = (await bot.send_message(**card)).message_id
        else:
            try:
                await bot.edit_message_text(message_id=mid, **card)
            except BadRequest as exc:
                if "message is not modified" not in str(exc).lower():
                    raise
        await asyncio.to_thread(_receipt, row, mid)
    except RetryAfter as exc:
        delay = exc.retry_after
        seconds = delay.total_seconds() if isinstance(delay, timedelta) else delay
        await asyncio.to_thread(_reschedule, row["id"], seconds)
    except Exception as exc:  # health: allow BLE001 -- outbox boundary: the row stays 'sending' for manual reconciliation; type-only log keeps card text out of logs
        log.warning("Aura Telegram %s %s: %s", row["id"], "edit retry" if mid else "verify send manually",
                    type(exc).__name__)
    return True


def _record(key, action, mid):
    with ledger._db() as db:
        if not db.execute("SELECT 1 FROM requests WHERE id=? AND message_id=?", (key, mid)).fetchone():
            raise ValueError("Sai tin nhắn")
    ledger.decide(key, action, "", "telegram")


def _default(adapter):
    return (get_hermes_home() == get_default_hermes_root()
            and getattr(adapter, "_owner_profile", None) in (None, "default")
            and getattr(adapter, "_hermes_profile_name", None) in (None, "default"))


async def _process(query, bot, route):
    msg = query.message
    chat = getattr(msg, "chat", None)
    match = re.fullmatch(r"aura:([0-9a-f]{32}):(approved|rejected|revision)", query.data or "")
    if not (match and getattr(query.from_user, "id", None) == route.founder_id
            and chat is not None and chat.type == "private" and chat.id == route.founder_id
            and getattr(getattr(msg, "from_user", None), "id", None) == bot.id):
        await query.answer("Không hợp lệ")
        return
    try:
        await asyncio.to_thread(_record, *match.groups(), msg.message_id)
    except ValueError as exc:
        await query.answer(str(exc))
        return
    await query.answer("Đã ghi nhận")
    await deliver_one(bot, route)


async def _worker(app, adapter, route):
    started = False
    while adapter._app is app and _default(adapter):
        if app.running and adapter.is_connected:
            started = True
            try:
                await deliver_one(app.bot, route)
            except Exception as exc:  # health: allow BLE001 -- background poller must outlive one failed delivery; deliver_one already logged it
                log.warning("Aura outbox: %s", type(exc).__name__)
        elif started:
            return
        await asyncio.sleep(3)


def install(app, adapter, route):
    if not _default(adapter):
        return None
    from telegram.ext import CallbackQueryHandler

    async def callback(update, context):
        if adapter._app is app and context.bot is app.bot and _default(adapter):
            await _process(update.callback_query, app.bot, route)

    app.add_handler(CallbackQueryHandler(callback, pattern=r"^aura:"))
    task = asyncio.create_task(_worker(app, adapter, route))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return task


def register(ctx, *, founder_id, approvals_url):
    route = FounderRoute(int(founder_id), approvals_url.rstrip("/"))
    ctx.register_telegram_handler(partial(install, route=route))
