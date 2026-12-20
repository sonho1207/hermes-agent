"""Mailtrap: owner-only token enrolment from the AURASOFT 'Kết nối' page, read-only account/domain probes and an
owner-clicked single test email (one recipient, rate-limited, ledger reserved before the POST, no retry).

The token is written to MAILTRAP_API_TOKEN in the default Hermes home's .env because that is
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


def enrol(d, h, used):
    """Verify the (already decrypted) sealed token read-only, then write it. `used(hash)` enforces one use per packet."""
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


# ---- owner test email -------------------------------------------------------------------------------------
SEND = {'bulk': 'https://bulk.api.mailtrap.io/api/send', 'transactional': 'https://send.api.mailtrap.io/api/send'}
EMAIL_RE = re.compile(r'[A-Za-z0-9._%+\-]{1,64}@[A-Za-z0-9\-]{1,63}(?:\.[A-Za-z0-9\-]{1,63})*\.[A-Za-z]{2,24}')
TEST_CATEGORY = 'TEST-ket-noi'
TEST_DAY_MAX = 10      # owner test emails per local day
TEST_GAP = 60          # seconds between two test emails
FINAL = ('delivered', 'not_delivered', 'opted_out')


def tests_path():
    return home() / 'state' / 'ama-mailtrap-tests.json'


def load_tests():
    try:
        d = json.loads(tests_path().read_text(encoding='utf-8'))
        return d if isinstance(d, dict) and isinstance(d.get('items'), list) else dict(items=[])
    except (OSError, ValueError):
        return dict(items=[])


def save_tests(d):
    p = tests_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    d['items'] = d['items'][-50:]
    tmp = p.with_suffix('.tmp')
    tmp.write_text(json.dumps(d, ensure_ascii=False), encoding='utf-8')
    tmp.replace(p)


class _Lock:
    """Cross-process exclusive lock (O_EXCL lock file); a lock older than 2 minutes is treated as abandoned."""
    def __enter__(self):
        self.p = tests_path().with_suffix('.lock')
        self.p.parent.mkdir(parents=True, exist_ok=True)
        for _ in range(50):
            try:
                os.close(os.open(self.p, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
                return self
            except FileExistsError:
                try:
                    if time.time() - self.p.stat().st_mtime > 120:
                        self.p.unlink()
                        continue
                except OSError:
                    pass
                time.sleep(0.1)
        raise Refused('Đang có một lần gửi thử khác. Đợi ít giây rồi thử lại.')

    def __exit__(self, *a):
        try:
            self.p.unlink()
        except OSError:
            pass


def _public(item):
    keep = ('id', 'at', 'to', 'sender', 'stream', 'subject', 'state', 'message_id', 'status', 'status_at', 'delivered_at', 'error', 'events')
    return {k: item.get(k) for k in keep if k in item}


def test_info():
    d = load_tests()
    today = time.strftime('%Y-%m-%d')
    used = sum(1 for i in d['items'] if time.strftime('%Y-%m-%d', time.localtime(i.get('at', 0))) == today)
    last = d['items'][-1] if d['items'] else None
    return dict(last=_public(last) if last else None, defaults=d.get('defaults') or {}, left=max(0, TEST_DAY_MAX - used), day_max=TEST_DAY_MAX)


def _one_line(v, n):
    v = str(v or '').strip()
    return v if v and len(v) <= n and not re.search(r'[\r\n\x00-\x1f]', v) else ''


def _html(text):
    import html
    paras = ''.join('<p style="margin:0 0 12px">' + html.escape(p).replace('\n', '<br>') + '</p>' for p in re.split(r'\n\s*\n', text.strip()))
    return ('<!doctype html><html><body style="margin:0;padding:24px;background:#f6f6f4;font-family:Arial,Helvetica,sans-serif;'
            'color:#1f2328;font-size:15px;line-height:1.6"><div style="max-width:560px;margin:0 auto;background:#fff;border-radius:10px;'
            'padding:24px 28px;border:1px solid #e6e3da">' + paras + '</div></body></html>')


def send_test(d, h, used):
    """Owner-clicked single test email. Ledger entry is reserved before the POST; the POST is never retried."""
    to = str(d.get('to') or '').strip()
    sender = str(d.get('from') or '').strip()
    name = _one_line(d.get('name') or 'AuraSoft', 60)
    subject = _one_line(d.get('subject'), 150)
    text = str(d.get('text') or '').replace('\r\n', '\n').strip()
    stream = d.get('stream') if d.get('stream') in SEND else ''
    bad = ('Địa chỉ nhận không hợp lệ (chỉ một địa chỉ).' if not EMAIL_RE.fullmatch(to) else
           'Địa chỉ gửi không hợp lệ.' if not EMAIL_RE.fullmatch(sender) else
           'Tên người gửi không hợp lệ.' if not name else
           'Tiêu đề cần 1–150 ký tự trên một dòng.' if not subject else
           'Nội dung cần 1–4000 ký tự.' if not text or len(text) > 4000 else
           'Luồng gửi không hợp lệ.' if not stream else '')
    if bad:
        return dict(test_info(), error=bad, sent_now=False)
    token = read_token()
    if not token:
        return dict(test_info(), error='Chưa có token Mailtrap.', sent_now=False)
    st = status()
    if not st['ok']:
        st = check()
        if not st['ok']:
            return dict(test_info(), error=st['error'] or 'Kiểm tra Mailtrap không đạt. Chưa gửi.', sent_now=False)
    ready = [x['name'].lower() for x in (st.get('domains') or []) if x.get('dns') and x.get('compliance') == 'compliant']
    if sender.split('@', 1)[1].lower() not in ready:
        return dict(test_info(), error='Địa chỉ gửi phải thuộc domain đã xác minh: ' + (', '.join(ready) or 'chưa có domain sẵn sàng') + '.', sent_now=False)
    if not used(h):
        return dict(test_info(), error='Gói này đã được dùng. Mở lại form rồi gửi.', sent_now=False)
    import uuid
    attempt = str(uuid.uuid4())
    with _Lock():
        led = load_tests()
        now = time.time()
        today = time.strftime('%Y-%m-%d')
        if sum(1 for i in led['items'] if time.strftime('%Y-%m-%d', time.localtime(i.get('at', 0))) == today) >= TEST_DAY_MAX:
            return dict(test_info(), error=f'Đã đủ {TEST_DAY_MAX} thư thử hôm nay. Mai gửi tiếp.', sent_now=False)
        if led['items'] and now - led['items'][-1].get('at', 0) < TEST_GAP:
            return dict(test_info(), error='Vừa gửi một thư thử. Đợi 1 phút rồi gửi tiếp.', sent_now=False)
        item = dict(id=attempt, at=int(now), to=to, sender=sender, stream=stream, subject=subject, state='reserved')
        led['items'].append(item)
        led['defaults'] = dict(to=to, sender=sender, name=name, stream=stream)
        save_tests(led)
    payload = {'from': {'email': sender, 'name': name}, 'to': [{'email': to}], 'reply_to': {'email': sender, 'name': name},
               'subject': subject, 'text': text, 'html': _html(text), 'category': TEST_CATEGORY,
               'custom_variables': {'test_attempt_id': attempt}}
    import requests
    code, data = None, {}
    try:
        with requests.Session() as s:
            s.trust_env = False
            r = s.post(SEND[stream], json=payload, headers={'Api-Token': token, 'Accept': 'application/json'}, timeout=20, allow_redirects=False)
            code = r.status_code
            try:
                data = r.json()
            except ValueError:
                data = {}
    except requests.RequestException:
        code = None
    ids = data.get('message_ids') if isinstance(data, dict) else None
    if code == 200 and isinstance(data, dict) and data.get('success') and isinstance(ids, list) and len(ids) == 1:
        upd = dict(state='accepted', message_id=str(ids[0])[:64], status='enqueued')
        err = ''
    elif code is None:
        upd = dict(state='unknown')
        err = 'Mất kết nối khi gửi; chưa rõ Mailtrap đã nhận hay chưa. Không tự gửi lại — xem Email Logs trên Mailtrap trước khi thử lại.'
    else:
        hint = {401: 'Mailtrap từ chối token (401).',
                403: 'Token không có quyền gửi thư hoặc domain chưa được phép gửi (403).',
                429: 'Mailtrap đang giới hạn tần suất (429). Thử lại sau.'}.get(code)
        if not hint and code in (400, 422):
            hint = f'Mailtrap không nhận thư (HTTP {code}). Kiểm tra địa chỉ gửi thuộc domain đã xác minh và luồng gửi đã bật.'
        upd = dict(state='failed')
        err = hint or f'Mailtrap chưa nhận thư (HTTP {code}). Thử lại sau.'
    upd['error'] = err
    with _Lock():
        led = load_tests()
        for i in led['items']:
            if i.get('id') == attempt:
                i.update(upd)
        save_tests(led)
    return dict(test_info(), error=err, sent_now=upd['state'] == 'accepted')


def poll_test():
    """Read back the last test email by its exact message ID (one GET). Delivered = receiving server accepted it."""
    led = load_tests()
    item = led['items'][-1] if led['items'] else None
    if not item or not item.get('message_id') or item.get('status') in FINAL:
        return dict(test_info(), error='')
    token = read_token()
    if not token:
        return dict(test_info(), error='Chưa có token Mailtrap.')
    import requests
    err = ''
    try:
        with requests.Session() as s:
            s.trust_env = False
            data = _get(s, token, 'email_logs/' + item['message_id'])
    except Refused as e:
        data, err = None, ('Mailtrap chưa ghi nhật ký thư này. Thử lại sau ít giây.' if 'HTTP 404' in str(e) else str(e))
    except Exception:
        data, err = None, 'Chưa đọc được trạng thái. Thử lại sau ít giây.'
    upd = dict(status_at=int(time.time()))
    if isinstance(data, dict) and data.get('message_id') == item['message_id']:
        cv = data.get('custom_variables') or {}
        if cv.get('test_attempt_id') not in (None, item['id']):
            err = 'Nhật ký Mailtrap không khớp lần gửi này.'
        else:
            upd['status'] = str(data.get('status') or 'enqueued')[:20]
            ev = [e for e in data.get('events') or [] if isinstance(e, dict)]
            upd['events'] = [str(e.get('event_type'))[:20] for e in ev][:10]
            dl = next((e.get('created_at') for e in ev if e.get('event_type') == 'delivery'), None)
            if dl:
                upd['delivered_at'] = str(dl)[:40]
    elif data is None and not err:
        err = 'Token không có quyền đọc nhật ký gửi (Email Logs).'
    with _Lock():
        led = load_tests()
        for i in led['items']:
            if i.get('id') == item['id']:
                i.update(upd)
        save_tests(led)
    return dict(test_info(), error=err)


def manage(req, used):
    op = req.get('op', 'list')
    if op == 'check' and req.get('page') == 'test':
        return dict(status(), test=poll_test())
    if op == 'check':
        return dict(check(), test=test_info())
    if op == 'add':
        packet = req.get('packet') or ''
        try:
            from hermes_cli.ama_pages import unpack
            d, h = unpack(packet)
        except Exception:
            return dict(status(), test=test_info(), error='Không giải mã được gói đã mã hóa. Tải lại trang rồi thử lại.', saved_now=False)
        if d.get('kind') == 'mailtrap-test':
            return dict(status(), test=send_test(d, h, used))
        return dict(enrol(d, h, used), test=test_info())
    return dict(status(), test=test_info())
