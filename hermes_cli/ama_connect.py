import os,asyncio,json
async def crm(name,args):
    import httpx2
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client
    assert name in ('lead_stats','whoami','search_leads','create_lead','get_lead')
    async with asyncio.timeout(22), httpx2.AsyncClient(headers={'Authorization':'Bearer '+os.environ['AURA_CRM_MCP_TOKEN']},timeout=18,follow_redirects=False) as h:
        async with streamable_http_client('https://api.aurasoft.io.vn/mcp',http_client=h) as streams:
            r,w=streams[:2]
            async with ClientSession(r,w) as c:
                await c.initialize()
                result=await c.call_tool(name,args)
                if result.is_error:raise ValueError('CRM')
                return json.loads(result.content[0].text)

from pathlib import Path
import sys,getpass
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from hermes_constants import get_default_hermes_root

def require(cond):
    if not cond:raise ValueError('verification failed')
def fb_path():return get_default_hermes_root()/'state'/'ama-page.dpapi'
def verify_fb(d):
    import requests
    def read(path,fields):
        r=requests.get('https://graph.facebook.com/'+path,params={'fields':fields},headers={'Authorization':'Bearer '+d['token']},timeout=10,allow_redirects=False);require(r.status_code==200);return r.json()
    p=read('me','id,name,category');a=read('app','id,name');require(str(p['id'])==d['page'] and p.get('category') and str(a['id'])==d['app'] and a['name']=='AuraApp');return {'name':p['name'],'app':a['name'],'connected':True}

def facebook():
    if not fb_path().is_file():return {'connected':False,'message':'Chưa cấu hình AuraApp trên máy chủ.'}
    try:
        import importlib;win32crypt=importlib.import_module('win32crypt')
        return verify_fb(json.loads(win32crypt.CryptUnprotectData(fb_path().read_bytes(),None,None,None,1)[1]))
    except Exception:return {'connected':False,'message':'Chưa xác minh được ứng dụng và Trang. Kiểm tra quyền đọc hoặc hạn token.'}


def setup():
    import importlib;win32crypt=importlib.import_module('win32crypt')
    if not sys.stdin.isatty():raise ValueError()
    d={'app':input('App ID AuraApp: ').strip(),'page':input('Page ID: ').strip(),'token':getpass.getpass('Page access token (ẩn): ').strip()}
    require(d['app'].isdigit() and d['page'].isdigit() and d['token']);r=verify_fb(d);print('Đã xác minh',r['app'],r['name']);require(input('Gõ LUU để lưu trên máy này: ')=='LUU')
    b=win32crypt.CryptProtectData(json.dumps(d).encode(),'AMA Page',None,None,None,1)
    require(json.loads(win32crypt.CryptUnprotectData(b,None,None,None,1)[1])==d)
    p=fb_path();tmp=p.with_suffix('.tmp');tmp.write_bytes(b);tmp.replace(p);print('Đã lưu cấu hình Facebook bằng Windows DPAPI.')
if __name__=='__main__':
    try:
        if sys.argv[1:]==['setup']:setup()
        else:
            name,args=json.load(sys.stdin);require(name in ['whoami','lead_stats','search_leads','create_lead','facebook','pages'])
            from hermes_cli.ama_pages import manage
            out=manage(args) if name=='pages' else facebook() if name=='facebook' else asyncio.run(crm(name,args))
            print(json.dumps(out,ensure_ascii=True))
    except Exception:
        if sys.argv[1:]==['setup']:print('Chưa lưu. Kiểm tra ứng dụng, Trang, quyền đọc và thời hạn token.')
        raise SystemExit(1)
