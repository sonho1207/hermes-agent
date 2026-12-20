"""Mailtrap: owner-only token enrolment from the AURASOFT 'Kết nối' page and read-only account/domain probes.

No sender here. The token is written to MAILTRAP_API_TOKEN in the default Hermes home's .env because that is
the file the approved release tools (workspace/kanban-ops) actually read. The previous token is kept DPAPI-
sealed in state/ama-mailtrap-prev.dpapi for rollback. Nothing secret is returned, logged or stored in state.
Errors are returned as data (status['error']) so the page can show the real reason instead of a generic 409.
"""
import hashlib, json, os, re, time
from hermes_constants import get_default_hermes_root

KEY = 'MAILTRAP_API_TOKEN'
# MAILTRAP_ACCOUNT_ID (same .env): the account the release tools address. A token that cannot see it would break
# every approved send, so it is refused instead of saved. Unset = accept the token's first account.
ACCOUNT_KEY = 'MAILTRAP_ACCOUNT_ID'
API = 'https://mailtrap.io/api/'
TOKEN_RE = re.compile(r'[A-Za-z0-9._\-]{20,200}')
LINE_RE = re.compile(r'^\s*(?:export\s+)?' + KEY + r'\s*=')


class Refused(Exception):
    """Verification failed with a reason that is safe to show to the owner."""


def home():
    return get_default_hermes_root()


def env_path():
    return home() / '.env'


def state_path():
    return home() / 'state' / 'ama-mailtrap.json'


def fingerprint(token):
    return hashlib.sha256(('ama-mailtrap:' + token).encode()).hexdigest()[:16]


def _env():
    from dotenv import dotenv_values
    p = env_path()
    return dotenv_values(p, interpolate=False, encoding='utf-8-sig') if p.is_file() else {}


def read_token():
    return (_env().get(KEY) or '').strip()


def expected_account():
    v = (_env().get(ACCOUNT_KEY) or '').strip()
    return int(v) if v.isdigit() else None


def load_state():
    try:
        return json.loads(state_path().read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}


def save_state(d):
    p = state_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix('.tmp')
    tmp.write_text(json.dumps(d, ensure_ascii=False), encoding='utf-8')
    tmp.replace(p)


def _get(session, token, path):
    import requests
    try:
        r = session.get(API + path, headers={'Api-Token': token, 'Accept': 'application/json'}, timeout=10, allow_redirects=False)
    except requests.RequestException:
        raise Refused('Không kết nối được Mailtrap. Kiểm tra mạng rồi thử lại.') from None
    if r.status_code == 401:
        raise Refused('Mailtrap từ chối token (401). Kiểm tra lại token hoặc token đã bị thu hồi.')
    if r.status_code == 403:
        return None
    if r.status_code != 200:
        raise Refused(f'Mailtrap chưa phản hồi được (HTTP {r.status_code}). Thử lại sau.')
    try:
        return r.json()
    except ValueError:
        raise Refused('Mailtrap trả dữ liệu không đọc được. Thử lại sau.') from None


def probe(token):
    """Read-only: accounts the token can see and the sending domains. Returns safe metadata only."""
    import requests
    with requests.Session() as s:
        s.trust_env = False
        accounts = _get(s, token, 'accounts')
        if accounts is None:
            raise Refused('Token không có quyền xem tài khoản Mailtrap. Cấp quyền Admin hoặc Viewer cho tài khoản rồi thử lại.')
        if not isinstance(accounts, list):
            raise Refused('Mailtrap trả dữ liệu tài khoản không đúng dạng.')
        seen = [dict(id=int(a['id']), name=str(a.get('name') or '')[:80]) for a in accounts if isinstance(a, dict) and str(a.get('id', '')).isdigit()]
        want = expected_account()
        match = next((a for a in seen if want is None or a['id'] == want), None)
        if not match:
            raise Refused(f'Token không truy cập được tài khoản Mailtrap đang dùng để gửi (ID {want}). Chưa lưu.' if want else 'Token không thấy tài khoản Mailtrap nào.')
        raw = _get(s, token, 'domains')
    domains = None
    if isinstance(raw, dict) and isinstance(raw.get('data'), list):
        domains = [dict(
            name=str(d.get('domain_name') or '')[:120],
            dns=bool(d.get('dns_verified')),
            compliance=str(d.get('compliance_status') or '')[:40],
            opens=bool(d.get('open_tracking_enabled')),
            clicks=bool(d.get('click_tracking_enabled')),
        ) for d in raw['data'] if isinstance(d, dict) and not d.get('demo')]
    return dict(account=match, domains=domains)


def status():
    """No network: what is configured now and the last verification result."""
    token = read_token()
    st = load_state()
    out = dict(configured=bool(token), account_expected=expected_account(), checked=st.get('checked') or 0, ok=bool(st.get('ok')),
               account=st.get('account'), domains=st.get('domains'), error=st.get('error') or '', saved=st.get('saved') or 0,
               hint=('…' + token[-4:]) if token else '')
    # Token changed outside this page (hand-edited .env): the stored result no longer describes it.
    out['stale'] = bool(token) and st.get('fp') not in (None, fingerprint(token))
    if out['stale']:
        out.update(ok=False, checked=0)
    return out


def write_env(token):
    """Replace (or append) the MAILTRAP_API_TOKEN line atomically, preserving every other byte of .env."""
    p = env_path()
    raw = p.read_bytes() if p.is_file() else b''
    bom = raw.startswith(b'\xef\xbb\xbf')
    text = raw[3:].decode('utf-8') if bom else raw.decode('utf-8')
    nl = '\r\n' if '\r\n' in text else '\n'
    lines = text.splitlines(keepends=True)
    out, done = [], False
    for line in lines:
        if LINE_RE.match(line):
            if done:
                continue
            ending = line[len(line.rstrip('\r\n')):] or nl
            out.append(KEY + '=' + token + ending)
            done = True
        else:
            out.append(line)
    if not done:
        if out and not out[-1].endswith(('\n', '\r')):
            out[-1] += nl
        out.append(KEY + '=' + token + nl)
    data = ('\ufeff' if bom else '') + ''.join(out)
    tmp = p.with_name('.env.ama-mailtrap.tmp')
    with open(tmp, 'w', encoding='utf-8', newline='') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, p)


def keep_previous(old):
    if not old:
        return
    from hermes_cli.ama_pages import wrap
    p = home() / 'state' / 'ama-mailtrap-prev.dpapi'
    tmp = p.with_suffix('.tmp')
    tmp.write_bytes(wrap(old.encode()))
    tmp.replace(p)


def record(token, result=None, error=''):
    st = dict(load_state())
    st.update(fp=fingerprint(token), checked=int(time.time()), ok=not error, error=error)
    if result:
        st.update(account=result['account'], domains=result['domains'])
    save_state(st)


def check():
    token = read_token()
    if not token:
        return status()
    try:
        record(token, probe(token))
    except Refused as e:
        record(token, error=str(e))
    return status()


def enrol(packet, used):
    """Decrypt the sealed token, verify it read-only, then write it. `used(hash)` enforces one use per packet."""
    from hermes_cli.ama_pages import unpack
    try:
        d, h = unpack(packet)
    except Exception:
        return dict(status(), error='Không giải mã được gói đã mã hóa. Tải lại trang rồi nhập lại.', saved_now=False)
    token = str(d.get('token') or '').strip()
    if d.get('kind') != 'mailtrap' or not TOKEN_RE.fullmatch(token):
        return dict(status(), error='Token không đúng định dạng. Sao chép lại token từ Mailtrap → Settings → API Tokens.', saved_now=False)
    if not used(h):
        return dict(status(), error='Gói này đã được dùng. Nhập lại token.', saved_now=False)
    old = read_token()
    try:
        result = probe(token)
    except Refused as e:
        # Keep the working configuration untouched; report why the new token was not accepted.
        return dict(status(), error=str(e), saved_now=False)
    if token != old:
        keep_previous(old)
        write_env(token)
    if read_token() != token:
        return dict(status(), error='Chưa ghi được token vào cấu hình máy chủ. Cấu hình cũ giữ nguyên.', saved_now=False)
    record(token, result)
    st = load_state()
    st['saved'] = int(time.time())
    save_state(st)
    return dict(status(), saved_now=True)


def manage(req, used):
    op = req.get('op', 'list')
    if op == 'check':
        return check()
    if op == 'add':
        return enrol(req.get('packet') or '', used)
    return status()
