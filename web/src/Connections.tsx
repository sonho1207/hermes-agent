import {useEffect,useState} from 'react';
import {authedFetch} from './lib/api';
import './marketing.css';
import {sealPage} from './sealPage';
type Page={id:string,app:string,appName:string,name:string,scopes:string[],expires:number,checked:number,ok:boolean,profile:Record<string,string>};
const usable=(p:Page)=>p.ok&&(!p.expires||p.expires>Date.now()/1000);
const clock=(n:number)=>new Date(n*1000).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'});
const api='/api/aura/studio';
async function request(url='',body?:unknown){
 const res=await authedFetch(api+url,{cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json','X-Aura-Studio':'1'},body:JSON.stringify(body)}:{})});
 if(!res.ok){const d=await res.json().catch(()=>null);throw Error(typeof d?.detail==='string'?d.detail:'Kiểm tra thông tin đã nhập và kết nối máy chủ.')}return res.json();
}
export default function Connections(){
 const [modal,M]=useState(''),[busy,B]=useState(false),[err,E]=useState(''),[notice,N]=useState('');

 const [pages,storePages]=useState<Page[]>([]),[focus,selectPage]=useState<Page>();
 const [fb,F]=useState('Đang tải…'),[crm,R]=useState('Chưa kiểm tra');
 function sync(f:{pages:Page[],apps:unknown[]}){storePages(f.pages);F(`${f.apps.length} ứng dụng · ${f.pages.length} Fanpage`)}
 useEffect(()=>{request('/facebook').then(sync).catch(()=>F('Không tải được danh sách Trang.'))},[]);
 function pageAction(data:unknown){act(async()=>{const f=await request('/facebook',data);sync(f);M('');N('Đã cập nhật danh sách. Kiểm tra trạng thái từng Trang bên dưới.')})}
 async function act(fn:()=>Promise<void>){if(busy)return;B(true);E('');N('');try{await fn()}catch(e){E((e as Error).message)}finally{B(false)}}
 function open(m:string){E('');N('');M(m)}
 function exit(){if(!busy)open('')}
 const message=err&&<div className="am-error" role="alert">{err}</div>;
 return <main className="am"><header><h1>Kết nối</h1></header><br/>{!modal&&message}{notice&&<p role="status">{notice}</p>}
 <section className="am-card"><header><div><small>FACEBOOK APP</small><h2>Fanpage</h2><p>{fb}</p></div><button disabled={busy} className="primary" onClick={()=>open('Thêm Fanpage')}>Thêm Fanpage</button></header>
 {pages.map(p=><article key={p.id}><small>{p.appName} · App {p.app}</small><h3>{p.name} · {p.id}</h3>
 <b>{usable(p)?'Đã xác minh danh tính Trang':'Cần kiểm tra lại · tạm ngừng sử dụng'}</b><p>Kiểm tra lần cuối: {clock(p.checked)}</p><p>Hạn sớm nhất: {p.expires?clock(p.expires):'Meta không trả ngày hết hạn'} {p.expires>0&&p.expires<Date.now()/1000+604800?' · Cần kiểm tra thời hạn':''}</p>
 <p>Quyền Meta báo: {p.scopes.join(', ')||'Chưa xác định'}. Không tự đăng hay bình luận.</p>
 <footer><button disabled={busy} onClick={()=>pageAction({op:'check',page:p.id,app:p.app})}>Kiểm tra Trang</button><button onClick={()=>{selectPage(p);open('Thay khóa')}}>Thay khóa</button><button onClick={()=>{selectPage(p);open('Ngắt kết nối')}}>Ngắt kết nối</button></footer></article>)}</section>
 <br/><section className="am-card"><header><div><small>AURACRM · MCP</small><h2>AuraCRM</h2><p>{crm}</p></div><button disabled={busy} onClick={()=>act(async()=>{R('Đang kiểm tra…');try{const r=await request('/crm');R(r.enabled?'Đã kết nối · Có quyền đọc và tạo lead':'Đã kết nối · Chỉ xác minh quyền đọc')}catch{R('Chưa xác minh được kết nối')}})}>Kiểm tra kết nối</button></header></section>
 {modal&&<div className="am-shade"><dialog open><header><h2>{modal}</h2><button disabled={busy} onClick={exit}>Đóng</button></header>{message}
 {['Thêm Fanpage','Thay khóa'].includes(modal)&&<form autoComplete="off" onSubmit={e=>{
 e.preventDefault();const form=e.currentTarget;const value=(id:string)=>(form.querySelector('#'+id) as HTMLInputElement).value.trim();
 act(async()=>{
 const app=value('fbApp'),page=value('fbPage'),secret=value('fbSecret'),token=value('fbToken');
 const exists=pages.some(p=>p.app===app);
 if(modal==='Thêm Fanpage'&&pages.some(p=>p.id===page))throw Error('Trang đã có trong danh sách. Chọn Thay khóa nếu cần.');
 if(!exists&&!secret)throw Error('Hãy nhập App Secret cho ứng dụng mới.');
 if(!token)throw Error('Nhập Page Access Token của Trang.');
 const packet=await sealPage({app,page,secret,token});
 const result=await request('/facebook',{op:'add',packet,...(modal==='Thay khóa'?{app,page}:{})});
 const found=result.pages.find((p:Page)=>p.id===page&&p.app===app&&p.ok);
 if(!found)throw Error('Chưa xác minh được Trang.');
 form.reset();sync(result);M('');N('Đã xác minh và lưu '+found.name+' · '+found.appName);
 })}}>
 <p>{modal==='Thay khóa'?focus?.name:'Nhập thông tin ứng dụng và Trang cần kết nối.'}</p>
 <label>App ID<input required id="fbApp" inputMode="numeric" pattern="[0-9]{3,24}" autoComplete="off" list="fbApps" defaultValue={modal==='Thay khóa'?focus?.app:''} readOnly={modal==='Thay khóa'}/></label>
 <datalist id="fbApps">{Array.from(new Map(pages.map(p=>[p.app,p.appName]))).map(([i,n])=><option key={i} value={i}>{n}</option>)}</datalist>
 <label>App Secret<input id="fbSecret" type="password" maxLength={299} autoComplete="new-password" placeholder="Bỏ trống nếu ứng dụng đã lưu khóa"/></label>
 <label>Page ID<input required id="fbPage" inputMode="numeric" pattern="[0-9]{3,24}" autoComplete="off" defaultValue={modal==='Thay khóa'?focus?.id:''} readOnly={modal==='Thay khóa'}/></label>
 <label>Page Access Token<input required id="fbToken" type="password" maxLength={4999} autoComplete="new-password"/></label>
 <p>Thông tin được mã hóa trước khi gửi. Chỉ sử dụng trên mạng nội bộ tin cậy.</p>
 <footer><button className="primary" type="submit" disabled={busy}>{busy?'Đang xác minh…':'Xác minh và lưu'}</button></footer>
 </form>}
 {modal==='Ngắt kết nối'&&focus&&<><p>Xóa khóa đã lưu cho {focus.name} ({focus.id}) khỏi AMA? Không xóa Trang trên Facebook. Nếu đây là Trang cuối cùng của ứng dụng, khóa ứng dụng cũng sẽ được xóa. Muốn thu hồi quyền tại Meta, anh cần thực hiện riêng.</p><button disabled={busy} onClick={()=>pageAction({op:'remove',app:focus.app,page:focus.id})}>Xác nhận ngắt</button></>}
 </dialog></div>}</main>}
export function LeadAction(){
 const [modal,M]=useState(''),[busy,B]=useState(false),[err,E]=useState(''),[notice,N]=useState('');

 const [pages,storePages]=useState<Page[]>([]),[token,K]=useState('');
 async function act(fn:()=>Promise<void>){if(busy)return;B(true);E('');N('');try{await fn()}catch(e){E((e as Error).message);K('')}finally{B(false)}}
 return <><button type="button" onClick={()=>act(async()=>{K('');storePages([]);M('Tiếp nhận lead');try{storePages((await request('/facebook')).pages)}catch{E('Chưa tải được Fanpage')}})}>Tiếp nhận lead</button>{notice&&<p role="status">{notice}</p>}
 {modal&&<div className="am"><div className="am-shade"><dialog open><header><h2>Tiếp nhận lead</h2><button disabled={busy} onClick={()=>{M('');K('');E('')}}>Đóng</button></header>{err&&<p role="alert">{err}</p>}
 {modal==='Tiếp nhận lead' &&<form onChange={()=>K('')} onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);act(async()=>{const data=await request('/lead',{...Object.fromEntries(f),confirm:token});if(data.verified){M('');K('');N('Đã tạo và đọc lại lead trong AuraCRM.')}else K(data.confirm)})}}><p>Chỉ nhập trên mạng nội bộ tin cậy. Kiểm tra trùng trước khi anh quyết định tạo thật. Lead mặc định giao người cấp khóa CRM.</p><label>Tên công ty<input name="companyName" required minLength={2}/></label><label>Điện thoại<input name="contactPhone" required type="tel"/></label><label>Mã số thuế nếu có<input name="taxCode"/></label><label>Nguồn đã xác minh<select name="source" required defaultValue=""><option value="">Chọn nguồn</option>{['Facebook','Website','Zalo','Email','Giới thiệu'].map(s=><option key={s}>{s}</option>)}</select></label><label>Fanpage có bằng chứng<select name="page"><option value="">Không gắn Fanpage</option>{pages.filter(usable).map(p=><option key={p.id} value={p.id}>{p.name} · {p.id}</option>)}</select></label>{token&&<p>Chưa thấy hồ sơ tương tự. Kiểm tra lại trước khi tạo thật.</p>}<button className="primary" disabled={busy}>{token?'Tôi duyệt và tạo lead trên CRM':'Kiểm tra trùng'}</button></form>}
</dialog></div></div>}</>}