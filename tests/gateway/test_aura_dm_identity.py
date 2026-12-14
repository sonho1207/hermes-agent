import pytest

def test_identity_cache():
    from gateway.run_agent_cache import GatewayAgentCacheMixin
    src=SessionSource(platform=Platform.TELEGRAM,chat_type='dm',chat_id='123',user_name='Alias',user_id='123')
    ctx=SessionContext(src,[src.platform],{})
    key=GatewayAgentCacheMixin._ephemeral_change_key
    initial=key(ctx,False)
    ctx.actor_user_id='456'
    assert key(ctx,False)!=initial
    ctx.actor_user_id=None
    src.is_bot=True
    assert key(ctx,False)!=initial

from gateway.session import SessionContext, SessionSource, build_session_context_prompt
from gateway.config import Platform

@pytest.mark.parametrize('profile',['default','marketing','ke-toan','sales-cskh'])
@pytest.mark.parametrize('uid',['11111111','22222222','33333333'],ids=['owner','manager','other'])
def test_named_dm(profile,uid):
    src=SessionSource(platform=Platform.TELEGRAM,chat_type='dm',chat_id=uid,user_name='Alias',user_id=uid,profile=profile)
    ctx=SessionContext(src,[src.platform],{})
    prompt=build_session_context_prompt(ctx)
    assert 'Alias' in prompt and '**User ID:**' in prompt and uid in prompt
    assert uid not in build_session_context_prompt(ctx,redact_pii=True)
    ctx.shared_multi_user_session=True
    assert '**User ID:**' not in build_session_context_prompt(ctx)

@pytest.mark.parametrize('kind',['group','bot','other','mismatch','actor'])
def test_exclude(kind):
    src=SessionSource(platform=Platform.DISCORD if kind=='other' else Platform.TELEGRAM,chat_type='group' if kind=='group' else 'dm',chat_id='123',user_name='Alias',user_id='456' if kind=='mismatch' else '123',is_bot=kind=='bot')
    ctx=SessionContext(src,[src.platform],{},actor_user_id='456' if kind=='actor' else None)
    assert '**User ID:**' not in build_session_context_prompt(ctx)
