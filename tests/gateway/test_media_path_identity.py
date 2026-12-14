"""One response must not attach one file twice via parser path aliases."""
import asyncio
import os
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from gateway.config import Platform, PlatformConfig
from gateway.run import GatewayRunner
from plugins.platforms.telegram.adapter import TelegramAdapter


@pytest.mark.asyncio
@pytest.mark.parametrize("quoted,aliases", [(False, False), (True, False), (False, True), (True, True)])
@pytest.mark.parametrize("streamed", [False, True])
async def test_media_aliases_deliver_once_per_response(tmp_path, quoted, aliases, streamed):
    folder = tmp_path / "User With Spaces"
    folder.mkdir()
    first = folder / "invoice.pdf"
    second = folder / "other.pdf"
    first.write_bytes(b"test fixture, not an invoice")
    second.write_bytes(first.read_bytes())  # Equal bytes do NOT make distinct files duplicates.
    path = first.as_posix()
    tag = f'MEDIA:"{path}"' if quoted else f"MEDIA:{path}"
    response = f"Done\n{tag}"
    if aliases:
        response += f"\n{tag}\nMEDIA:{first}\nMEDIA:{folder}/./invoice.pdf"
    response += f"\nMEDIA:{second}"
    adapter = TelegramAdapter(PlatformConfig(enabled=True, token="test-token"))
    adapter._bot = SimpleNamespace(send_document=AsyncMock(return_value=SimpleNamespace(message_id=1)))
    adapter._get_human_delay = lambda: 0
    adapter._bounded_history_media_paths_for_session = AsyncMock(return_value=set())
    runner = SimpleNamespace(_thread_metadata_for_source=lambda *a: {}, _reply_anchor_for_event=lambda *a: None)

    async def deliver(chat):
        event = SimpleNamespace(source=SimpleNamespace(chat_id=chat, platform=Platform.TELEGRAM))
        if streamed:
            await GatewayRunner._deliver_media_from_response(runner, response, event, adapter)
        else:
            extracted = await adapter._extract_response_content(response, event, chat, is_ephemeral_response=False)
            await adapter._deliver_attachments(event, extracted, {}, anything_sent=True, record_delivery=lambda *a, **kw: None)

    await deliver("123")
    await deliver("123")  # Intentional later resend is never suppressed.
    await asyncio.gather(deliver("123"), deliver("456"))
    sent = [(str(c.kwargs["chat_id"]), os.path.normcase(os.path.realpath(c.kwargs["document"].name)))
            for c in adapter._bot.send_document.call_args_list]
    from collections import Counter
    assert Counter(sent) == Counter({("123", os.path.normcase(str(first))): 3,
                                     ("123", os.path.normcase(str(second))): 3,
                                     ("456", os.path.normcase(str(first))): 1,
                                     ("456", os.path.normcase(str(second))): 1})


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["rejected", "uncertain"])
async def test_media_aliases_do_not_retry_failed_upload(tmp_path, failure):
    from telegram.error import BadRequest, TimedOut
    path = tmp_path / "file with spaces.pdf"
    path.write_bytes(b"fixture")
    adapter = TelegramAdapter(PlatformConfig(enabled=True, token="test-token"))
    error = BadRequest("rejected") if failure == "rejected" else TimedOut()
    adapter._bot = SimpleNamespace(send_document=AsyncMock(side_effect=error))
    adapter.send = AsyncMock()  # Failure notice is text only; never a second upload.
    adapter._get_human_delay = lambda: 0
    event = SimpleNamespace(source=SimpleNamespace(chat_id="123", platform=Platform.TELEGRAM))
    response = f"Done\nMEDIA:{path.as_posix()}\nMEDIA:{path}"
    extracted = await adapter._extract_response_content(response, event, "123", is_ephemeral_response=False)
    await adapter._deliver_attachments(event, extracted, {}, anything_sent=True, record_delivery=lambda *a, **kw: None)
    assert adapter._bot.send_document.await_count == 1
