"""Facebook: local, owner-only enrolment and Graph read probes. No publisher."""
import base64,hashlib,hmac,importlib,json,re,sqlite3,time
from contextlib import closing
from hermes_constants import get_default_hermes_root

def root():return get_default_hermes_root()/'state'
def ensure(v):
    if not v:raise ValueError('invalid')
def wrap(b):return importlib.import_module('win32crypt').CryptProtectData(b,'AMA',None,None,None,1)
def unwrap(b):return importlib.import_module('win32crypt').CryptUnprotectData(b,None,None,None,1)[1]
def private(create=False):
    from cryptography.hazmat.primitives import serialization as ser
    from cryptography.hazmat.primitives.asymmetric import rsa
    file=root()/'ama-page-key.dpapi'
    if create and not file.exists():
        k=rsa.generate_private_key(public_exponent=65537,key_size=3072)
        sealed=wrap(k.private_bytes(ser.Encoding.DER,ser.PrivateFormat.PKCS8,ser.NoEncryption()))
        with file.open('xb') as f:f.write(sealed)
    return ser.load_der_private_key(unwrap(file.read_bytes()),None)
def public():
    from cryptography.hazmat.primitives import serialization as ser
    return base64.b64encode(private(True).public_key().public_bytes(ser.Encoding.DER,ser.PublicFormat.SubjectPublicKeyInfo)).decode()
def unpack(packet):
    from cryptography.hazmat.primitives.asymmetric import padding
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    ensure(packet.startswith('AMA1.') and len(packet)<16000)
    key,iv,body=[base64.b64decode(x,validate=True) for x in packet.split('.')[1:]]
    raw=private().decrypt(key,padding.OAEP(mgf=padding.MGF1(hashes.SHA256()),algorithm=hashes.SHA256(),label=None))
    d=json.loads(AESGCM(raw).decrypt(iv,body,b'AMA1'));ensure(-60<=time.time()-int(d['time'])<=900)
    return d,hashlib.sha256(body).hexdigest()

def verify(a,page,secret,token):
    import requests
    def get(path,auth,params):
        with requests.Session() as s:
            s.trust_env=False
            r=s.get('https://graph.facebook.com/'+path,params=params,headers={'Authorization':'Bearer '+auth},allow_redirects=False,timeout=8)
            ensure(r.status_code==200);return r.json()
    d=get('debug_token',a+'|'+secret,{'input_token':token})['data']
    ensure(d.get('is_valid') is True and str(d['app_id'])==a and d.get('type')=='PAGE' and str(d.get('profile_id',page))==page)
    proof=hmac.new(secret.encode(),token.encode(),'sha256').hexdigest()
    p=get('me',token,{'fields':'id,name,category','appsecret_proof':proof});ensure(str(p['id'])==page and p.get('category'))
    dates=[int(d.get(k) or 0) for k in ('expires_at','data_access_expires_at')];exp=min((x for x in dates if x>0),default=0);ensure(not exp or exp>time.time())
    return dict(name=p['name'],appName=d.get('application') or a,scopes=[v for v in d.get('scopes',[]) if v.startswith('pages_')],expires=exp)

def db():
    c=sqlite3.connect(root()/'ama-pages.sqlite3',timeout=12);c.row_factory=sqlite3.Row
    c.executescript('PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS apps(id TEXT PRIMARY KEY,name TEXT,secret BLOB); CREATE TABLE IF NOT EXISTS pages(id TEXT PRIMARY KEY,app TEXT,token BLOB,meta TEXT,profile TEXT,checked INTEGER,ok INTEGER);CREATE TABLE IF NOT EXISTS used(hash TEXT PRIMARY KEY);');return c

def rows(c):
    return [dict(id=r['id'],app=r['app'],profile=json.loads(r['profile']),checked=r['checked'],ok=bool(r['ok']),**json.loads(r['meta'])) for r in c.execute('SELECT id,app,profile,meta,checked,ok FROM pages ORDER BY id')]

def selected(ids):
    with closing(db()) as c:
        byid={r['id']:r for r in rows(c)};ensure(len(set(ids))==len(ids) and len(ids)<=12);out=[]
        for i in ids:
            ensure(i in byid);r=byid[i];ensure(r['ok'] and (not r['expires'] or r['expires']>time.time()));out.append({k:r[k] for k in ('id','name','app','profile')})
        return out

def mark_used(h):
    with closing(db()) as c,c:
        c.execute('BEGIN IMMEDIATE')
        if c.execute('select 1 from used where hash=?',(h,)).fetchone():return False
        c.execute('insert into used values(?)',(h,));return True

def mail_status():
    try:
        from hermes_cli import ama_mail
        return dict(ama_mail.status(),test=ama_mail.test_info())
    except Exception:return None

def manage(req):
    op=req.get('op','list');a=req.get('app');page=req.get('page')
    if op=='selected':return selected(req['ids'])
    if a=='mailtrap':
        # Kết nối → Mailtrap rides the existing sealed /studio/facebook route (op check/add, app 'mailtrap').
        from hermes_cli import ama_mail
        ensure(op in ('check','add') and (not page or (op=='check' and page=='test')))
        return dict(mailtrap=ama_mail.manage(req,mark_used))
    if op=='list':
        out=_manage(req);out['mailtrap']=mail_status();return out
    return _manage(req)

def _manage(req):
    op=req.get('op','list');a=req.get('app');page=req.get('page')
    with closing(db()) as c,c:
        if op!='list':c.execute('BEGIN IMMEDIATE')
        if op=='add':
            d,h=unpack(req['packet']);a=d['app'];page=d['page'];s=d['secret'];t=d['token'];ensure(all(re.fullmatch('[0-9]{3,24}',x) for x in [page,a]) and t and len(t)<5000 and len(s)<300)
            ensure(not req.get('page') or (req['page']==page and req['app']==a))
            ensure(not c.execute('select 1 from used where hash=?',(h,)).fetchone());old=c.execute('select * from apps where id=?',(a,)).fetchone();existing=c.execute('select app from pages where id=?',(page,)).fetchone();ensure((existing is not None)==bool(req.get('page')) and (not existing or existing[0]==a))
            oldsecret=unwrap(old['secret']).decode() if old else '';s=s or oldsecret;ensure(s and (not old or existing or oldsecret==s));meta=verify(a,page,s,t)
            if old and s!=oldsecret:c.execute('update pages set ok=0 where app=?',(a,))
            c.execute('insert or replace into apps values(?,?,?)',(a,meta['appName'],wrap(s.encode())))
            c.execute("insert into pages values(?,?,?,?, '{}',?,1) on conflict(id) do update set token=excluded.token,meta=excluded.meta,checked=excluded.checked,ok=1",(page,a,wrap(t.encode()),json.dumps(meta),int(time.time())))
            c.execute('insert into used values(?)',(h,))
        elif op!='list':
            r=c.execute('select p.token,a.secret from pages p join apps a on p.app=a.id where p.id=? and p.app=?',(page,a)).fetchone();ensure(r)
            if op=='remove':
                c.execute('delete from pages where id=?',(page,));c.execute('delete from apps where id=? and not exists(select 1 from pages where app=?)',(a,a))
            elif op=='profile':
                conf=req['profile'];ensure(set(conf)<=set('product audience voice brand link schedule owner reviewer'.split()) and all(isinstance(v,str) and len(v)<=220 and not re.search(r'(?i)bearer |token=|secret=|[?@]',v) for v in conf.values()));ensure(not conf.get('link') or conf['link'].startswith('https://'))
                c.execute('update pages set profile=? where id=?',(json.dumps(conf),page))
            elif op=='check':
                try:meta=verify(a,page,unwrap(r['secret']).decode(),unwrap(r['token']).decode())
                except Exception:c.execute('update pages set ok=0,checked=? where id=?',(int(time.time()),page))
                else:c.execute('update pages set meta=?,checked=?,ok=1 where id=?',(json.dumps(meta),int(time.time()),page))
            else:raise ValueError()
        return dict(apps=[dict(r) for r in c.execute('select id,name from apps')],pages=rows(c))
