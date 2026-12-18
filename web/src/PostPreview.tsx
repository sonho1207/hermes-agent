import {useState,useEffect,useRef} from 'react'
import {authedFetch} from '@/lib/api'
import {load} from './sealPage'
type Props={body:string;verified?:(body:string)=>void}
export function PostPreview({body,verified}:Props){
 const [pic,setPic]=useState(''),[failed,fail]=useState(false)
 const dialog=useRef<HTMLDialogElement>(null)
 const match=/^Fanpage \| ([^\n]+)\n([^\n]+)\nẢnh #([1-9]\d*) · ([a-f0-9]{64})\n\n([\s\S]+)$/.exec(body.replace(/\r/g,''))
 const [,name,meta,id,sha,caption]=match||[]
 useEffect(()=>{
  const ac=new AbortController(); let url='';let live=true
  async function read(){
   if(!id)throw Error()
   const r=await authedFetch('/api/plugins/kanban/attachments/'+id+'?board=default',{cache:'no-store',signal:ac.signal});if(!r.ok)throw Error()
   const bytes=new Uint8Array(await r.arrayBuffer());if(bytes.length>8388608||!bytes.length)throw Error()
   await load();const forge=(window as unknown as {forge:any}).forge
   const digest=forge.md.sha256.create();for(let i=0;i<bytes.length;i+=8192)digest.update(String.fromCharCode(...bytes.subarray(i,i+8192)))
   if(digest.digest().toHex()!==sha)throw Error()
   const type=bytes[0]===137?'image/png':bytes[0]===255?'image/jpeg':'';if(!type)throw Error()
   if(live){url=URL.createObjectURL(new Blob([bytes],{type}));setPic(url)}
  }
  read().catch(()=>{if(live)fail(true)})
  return ()=>{live=false;ac.abort();if(url)URL.revokeObjectURL(url)}
 },[body,id,sha])
 return <div data-fb-post="" style={{margin:'14px auto',flex:'0 0 auto',maxWidth:550,width:'100%',minWidth:0,overflowWrap:'anywhere',background:'#fff',color:'#18202c',border:'1px solid #dbe1ea',borderRadius:14,overflow:'hidden',font:'15px/1.46 Segoe UI, Arial, sans-serif',textAlign:'left',boxSizing:'border-box'}}>
  <div style={{display:'flex',alignItems:'center',gap:10,padding:14}}><span aria-hidden style={{background:'#136453',borderRadius:'50%',color:'white',padding:'10px 12px',fontWeight:700}}>A</span><div><b>{name}</b><div style={{fontSize:13,color:'#526174'}}>{meta}</div></div></div>
  <div data-caption="" style={{whiteSpace:'pre-wrap',padding:'0 14px 14px'}}>{(caption||body).split(/(#[\p{L}\p{N}_]+)/gu).map((t,n)=>n%2?<span key={n} style={{color:'#0866cc'}}>{t}</span>:t)}</div>
  {failed?<div role="alert" style={{padding:14,color:'#ad2514'}}>Không thể xác minh ảnh. Tải lại trang hoặc yêu cầu sửa.</div>:pic?<img alt={'Ảnh bài đăng '+name} role="button" tabIndex={0} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();dialog.current?.showModal()}}} style={{display:'block',width:'100%',height:'auto',cursor:'zoom-in'}} src={pic} onClick={()=>dialog.current?.showModal()} onError={()=>{fail(true);verified?.('')}} onLoad={()=>verified?.(body)}/>:<div style={{padding:12}}>Đang kiểm tra ảnh…</div>}
  <dialog ref={dialog} style={{margin:'auto',padding:6,borderRadius:12,maxWidth:'95vw',maxHeight:'96vh'}} onClick={()=>dialog.current?.close()}><button type="button" style={{display:'block',marginLeft:'auto'}}>Đóng ×</button>{pic&&<img src={pic} alt="Ảnh đầy đủ" style={{maxWidth:'91vw',maxHeight:'82vh',objectFit:'contain'}}/>}</dialog>
 </div>
}
Object.assign(window,{AuraPost:PostPreview})
