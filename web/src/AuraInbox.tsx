import {Metrics} from './OsMetrics';
import {bot} from '@/lib/aura-bot';
import {Clock3, CircleCheck, CircleX, FilePenLine, Search, ChevronDown} from 'lucide-react';
const normalize=(s:string)=>s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').trim();
import { useState, useSyncExternalStore } from "react";
import { Link, useSearchParams } from "react-router";
import { fetchJSON } from "@/lib/api";
import "./aura-work.css";
import "./os-design.css";

const labels: Record<string, string> = {
  pending: "Chờ duyệt",
  approved: "Đã duyệt",
  rejected: "Đã từ chối",
  revision: "Cần sửa",
  superseded: "Đã thay thế",
};
type Item = {
  id: string;
  title: string;
  body: string;
  profile: string;
  status: string;
  version: number;
  created: number;
  filename?: string;
  sha256: string | null;
  decision_note?: string;
  channel?: string;
  decided_at?: number;
  supersedes?: string;
};
const api = "/api/aura/requests";
const when = (n: number) =>
  new Date(n * 1000).toLocaleString("vi-VN", {
    dateStyle: "short",
    timeStyle: "short",
  });
type Work = {id:string;title:string;status:string;assignee?:string};
let state: { items?: Item[]; error?: boolean; work?: Work[]; workError?: boolean } = {};
const isInfo=(t:Work)=>t.status==='ready' && !t.assignee && /^\[Chờ thông tin\]/i.test(t.title);
const taskId=(t:string)=>t.match(/^\[(t_[a-z0-9_-]+)\]/i)?.[1];
function queues(items?:Item[],work?:Work[]) {
  const pending=items?.filter(i=>i.status==='pending');
  const ids=new Set(pending?.map(i=>taskId(i.title)).filter(Boolean));
  const info=work?.filter(t=>isInfo(t)&&!ids.has(t.id));
  const help=work?.filter(t=>t.status==='blocked'&&!ids.has(t.id));
  return {pending, info, help};
}
let timer: number,
  generation = 0;
const listeners = new Set<() => void>();
async function refresh() {
  const seq = ++generation;
  const get=<T,>(url:string)=>fetchJSON<T>(url,{cache:'no-store',signal:AbortSignal.timeout(9000)});
  const [a,b]=await Promise.allSettled([get<Item[]>(api),get<Work[]>('/api/aura/work')]);
  if(seq!==generation)return;
  state={...(a.status==='fulfilled'?{items:a.value}:{error:true}),...(b.status==='fulfilled'?{work:b.value}:{workError:true})};
  listeners.forEach((f) => f());
}
function subscribe(f: () => void) {
  listeners.add(f);
  if (listeners.size === 1) {
    void refresh();
    timer = window.setInterval(refresh, 12000);
    window.addEventListener("focus", refresh);
  }
  return () => {
    listeners.delete(f);
    if (!listeners.size) {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      generation++;
      state = {};
    }
  };
}
function useInbox() {
  return useSyncExternalStore(subscribe, () => state);
}
export function ApprovalBadge() {
  const {items,error,work,workError}=useInbox();
  const {pending,info,help}=queues(items,work);
  return <span className="aura-count" aria-live="polite" title="Tổng việc đang chờ anh xử lý">{error||workError?'!':pending&&info&&help?pending.length+info.length+help.length:'…'}</span>;
}
export function PendingList() {
  const { items, error } = useInbox();
  const pending = items?.filter((i) => i.status === "pending");
  return (
    <>
      {error
        ? "Không tải được hàng chờ."
        : !pending
          ? "Đang tải…"
          : !pending.length
            ? "Không có yêu cầu chờ duyệt."
            : pending.slice(0, 6).map((i) => (
                <Link
                  className="aw-row"
                  key={i.id}
                  to={"/approvals?id=" + encodeURIComponent(i.id)}
                >
                  {i.title}
                  <small>
                    {bot(i.profile)} · {when(i.created)}
                  </small>
                </Link>
              ))}
    </>
  );
}

function Review({ item: i }: { item: Item }) {
  const [note, setNote] = useState(""),
    [busy, setBusy] = useState(false),
    [msg, setMsg] = useState("");
  const url = api + "/" + encodeURIComponent(i.id);
  async function submit(action: string, label: string) {
    if (
      busy ||
      !window.confirm(
        `${label}: ${i.title} · v${i.version}${i.filename ? "\n" + i.filename : ""}?`,
      )
    )
      return;
    setBusy(true);
    setMsg("");
    try {
      const result = await fetchJSON<Item>(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Aura-Decision": "1" },
        body: JSON.stringify({
          action,
          note,
          version: i.version,
          sha256: i.sha256,
        }),
      });
      if (result.status !== action) throw Error();
      setMsg("Đã ghi nhận quyết định.");
    } catch {
      setMsg(
        "Chưa xác nhận được thao tác. Kiểm tra trạng thái hiện tại trước khi thử lại.",
      );
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  return (
    <article className="aw-card">
      <small>
        {bot(i.profile)} · {when(i.created)} · v{i.version}
      </small>
      <h2>{i.title}</h2>
      <strong>{labels[i.status] ?? i.status}</strong>
      <p style={{ whiteSpace: "pre-wrap" }}>{i.body}</p>
      {i.supersedes && (
        <Link to={"/approvals?id=" + encodeURIComponent(i.supersedes)}>
          Xem phiên bản trước
        </Link>
      )}
      {i.filename && (
        <p>
          <a href={url + "/pdf"} target="_blank" rel="noreferrer">
            Mở PDF · {i.filename} ↗
          </a>
          <small>SHA-256: {i.sha256}</small>
        </p>
      )}
      {i.status === "pending" ? (
        <>
          <textarea
            aria-label="Ghi chú"
            maxLength={500}
            placeholder="Ghi chú hoặc nội dung cần sửa…"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            {[
              ["approved", "Duyệt"],
              ["revision", "Yêu cầu sửa"],
              ["rejected", "Từ chối"],
            ].map(([value, label]) => (
              <button
                disabled={busy}
                key={value}
                onClick={() => void submit(value, label)}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      ) : (
        <p>
          {i.decision_note}
          <small>
            {i.channel} {i.decided_at && when(i.decided_at)}
          </small>
        </p>
      )}
      <p role="status">{msg}</p>
    </article>
  );
}
const workHint = {
  info: "Mở thẻ để bổ sung thông tin trong bình luận hoặc gửi mã thẻ qua Telegram.",
  help: "Các thẻ đang bị chặn. Mở thẻ để xem nguyên nhân và bước tháo gỡ.",
};
function WorkQueue({ tab, work, error, profile, q }: { tab: "info" | "help"; work?: Work[]; error?: boolean; profile: string; q: string }) {
  const tasks = work?.filter((t) => (!profile || profile === (t.assignee || "default")) && normalize([t.id, t.title, bot(t.assignee || "default")].join(" ")).includes(normalize(q)));
  let body;
  if (error) body = <p role="alert">Không tải được Kanban. <button onClick={() => void refresh()}>Tải lại</button></p>;
  else if (!tasks) body = <p>Đang tải…</p>;
  else if (!tasks.length) body = <p>{profile || q ? "Không có việc phù hợp." : "Không có việc trong nhóm này."}</p>;
  else body = tasks.map((t) => (
    <Link key={t.id} className="aw-row" style={{ flexWrap: "wrap", gap: 8 }} to={"/kanban?task=" + encodeURIComponent(t.id)}>
      <span>{t.title.replace(/^\[Chờ thông tin\]\s*/i, "")}</span>
      <small>{bot(t.assignee || "default")} · {t.id} →</small>
    </Link>
  ));
  return <div className="aw-card" style={{ padding: "16px", overflowWrap: "anywhere" }}><p>{workHint[tab]}</p>{body}</div>;
}
export default function AuraInbox() {
  const [params, setParams] = useSearchParams();
  const { items, error, work, workError } = useInbox();
  const [q,setQ]=useState(''); const [profile,setProfile]=useState('');
  const {pending,info,help}=queues(items,work);
  const id = params.get("id");
  const tab=id?'':params.get('view');
  const waiting=tab==='info'||tab==='help';
  const profiles=Array.from(new Set([...(items||[]).map(i=>i.profile),...(work||[]).map(t=>t.assignee||'default')])).filter(Boolean);
  function change(value:string){setQ('');setProfile('');setParams(value?{view:value}:{});}

  const selected = items?.find((i) => i.id === id);
  const history = selected ? selected.status !== 'pending' : params.get("view") === "history";

  const count=(s:string)=>items?.filter(i=>i.status===s).length??(error?'—':'…');
  const group = items?.filter((i) =>
    history ? i.status !== "pending" : i.status === "pending",
  );
  const rows=group?.filter(i=>(!profile||i.profile===profile)&&normalize([i.title,i.filename,bot(i.profile),i.profile].join(' ')).includes(normalize(q)));
  function view(past: boolean, key?: string) {
    const next = new URLSearchParams(params);
    next.delete("id");
    next.delete("view");
    if (key) next.set("id", key);
    if (past) next.set("view", "history");
    setParams(next);
  }
  return (
    <section className="aw">
      <div className="os-title"><div><h1>Cần anh xử lý</h1><small>Tất cả bot · Phiếu phê duyệt và công việc trên bảng Kanban mặc định.</small></div></div>
      <Metrics data={[
        ['Chờ duyệt',count('pending'),Clock3,'amber'],['Đã duyệt',count('approved'),CircleCheck,'green'],
        ['Cần sửa',count('revision'),FilePenLine,'blue'],['Đã từ chối',count('rejected'),CircleX,'red']]}/>
      <div className="os-tools aw-card">
        <div className="ama-tabs flex flex-wrap gap-2">
          {([['','Chờ phê duyệt',pending?.length],['info','Chờ thông tin',info?.length],['help','Cần can thiệp',help?.length],['history','Lịch sử',items?.filter(i=>i.status!=='pending').length]] as const).map(([value,label,n])=><button key={value} aria-pressed={value===(history?'history':waiting?tab:'')} onClick={()=>change(value)}>{label} · {n??'—'}</button>)}
        </div>
        <label><Search size={17}/><input type="search" aria-label="Tìm yêu cầu" placeholder="Tìm yêu cầu, tệp hoặc bot…" value={q} onChange={e=>setQ(e.target.value)}/></label>
        <select aria-label="Lọc theo bot" value={profile} onChange={e=>setProfile(e.target.value)}><option value="">Tất cả bot</option>{profiles.map(p=><option value={p} key={p}>{bot(p)}</option>)}</select>
      </div>
      {waiting ? <WorkQueue tab={tab} work={tab==='info'?info:help} error={workError} profile={profile} q={q}/> : error ? (
        <p role="alert">
          Không tải được hàng chờ. Kiểm tra tài khoản phê duyệt và kết nối.{" "}
          <button onClick={() => void refresh()}>Tải lại</button>
        </p>
      ) : !rows ? (
        <p>Đang tải…</p>
      ) : (
        <div className="aq aw-card">
          {id && !selected && <p role="alert">Không tìm thấy yêu cầu này.</p>}
          {!rows.length && (q||profile) ? <p>Không có yêu cầu phù hợp. <button onClick={()=>{setQ('');setProfile('')}}>Xóa bộ lọc</button></p> : !rows.length ? <p>{history ? 'Chưa có lịch sử duyệt.' : 'Không có yêu cầu chờ duyệt.'}</p> : <>
          <div className="aq-line aq-head"><span>Yêu cầu</span><span>Bot gửi</span><span>Thời gian gửi</span><span>Trạng thái</span></div>
          {rows.map(i=>{
            const open=id===i.id;
            return <div key={i.id} className="aq-item">
              <button className="aq-line" aria-expanded={open} onClick={()=>view(history,open?undefined:i.id)}>
                <span className="aq-title">{i.title} <small>v{i.version}{i.filename?' · PDF':''}</small></span>
                <span>{bot(i.profile)}</span>
                <time>{when(i.created)}</time>
                <span className={'aq-tag '+i.status}>{labels[i.status]??i.status}</span>
                <ChevronDown size={16} className="aq-arrow" aria-hidden="true"/>
              </button>
              {open && <div className="aq-detail">{taskId(i.title)&&<Link to={'/kanban?task='+taskId(i.title)}>Mở thẻ Kanban · {taskId(i.title)} →</Link>}<Review item={i} /></div>}
            </div>
          })}</>}
        </div>
      )}
    </section>
  );
}
