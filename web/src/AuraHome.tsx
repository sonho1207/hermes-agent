import {Metrics} from './OsMetrics';
import {bot} from '@/lib/aura-bot';
import {Clock3, Layers, CircleAlert, Activity, ArrowRight} from 'lucide-react';
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { fetchJSON } from "@/lib/api";
import { PendingList, ApprovalBadge } from "./AuraInbox";

type Work = { id: string; title: string; status: string; assignee?: string };
export default function AuraHome() {
  const [tasks, setTasks] = useState<Work[] | null>();
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const rows = await fetchJSON<Work[]>("/api/aura/work", {
          signal: AbortSignal.timeout(10000),
        });
        if (active) setTasks(rows.map(t=>t.status==='ready'&&!t.assignee&&/^\[Chờ thông tin\]/i.test(t.title)?{...t,status:'waiting_info'}:t));
      } catch {
        if (active) setTasks(null);
      }
    }
    void load();
    const id = window.setInterval(load, 30000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, []);
  const blocked = tasks?.filter((t) => t.status === "blocked");
  const running = tasks?.filter((t) => t.status === "running");
  const stats = [ ['Chờ phân loại','triage'],['Chờ xếp lịch','backlog'],['Đã lên lịch','scheduled'],['Sẵn sàng','ready'],['Chờ thông tin','waiting_info'],['Đang xử lý','running'],['Đang vướng','blocked'] ];
  const counts=stats.map(([label,key])=>({label,key,n:tasks?.filter(t=>t.status===key).length??0}));
  const other=(tasks?.length??0)-counts.reduce((n,c)=>n+c.n,0);
  if(other) counts.push({label:'Khác',key:'other',n:other});
  const fallback=tasks===null?'—':'…';
  return (
    <section className="aw">
      <div className="os-title"><div><h1>Tổng quan</h1><small>Phê duyệt của tất cả bot · Công việc trên bảng Kanban mặc định</small></div><Link to="/kanban">Mở Kanban <ArrowRight size={16}/></Link></div>
      <Metrics data={[
        ['Cần anh xử lý',<ApprovalBadge key="count"/>,Clock3,'amber','/approvals'],
        ['Việc đang mở',tasks?.length??fallback,Layers,'blue','/kanban'],
        ['Đang xử lý',running?.length??fallback,Activity,'green','/kanban'],
        ['Đang vướng',blocked?.length??fallback,CircleAlert,'red','/kanban']]}/>
      <div className="os-split">
      <article className="aw-card"><h2>Phân bố công việc</h2>
        {tasks?.length?counts.map(c=><div key={c.key} className="os-bar"><span>{c.label}</span><div><i className={'stage-'+c.key} style={{width:`${100*c.n/tasks.length}%`}}/></div><b>{c.n}</b></div>):tasks===null?'Không tải được Kanban.':tasks?'Không có công việc đang mở.':'Đang tải…'}
      </article>
      <article className="aw-card"><h2>Chờ quyết định <Link to="/approvals">Xem tất cả →</Link></h2><PendingList /></article>
      </div>
      <div>
        <article className="aw-card">
          <h2>Công việc đang mở</h2>
          {tasks === null
            ? "Không tải được Kanban."
            : !tasks
              ? "Đang tải…"
              : !tasks.length
                ? "Không có việc đang mở."
                : [...tasks]
                    .sort(
                      (a, b) =>
                        Number(b.status === "blocked") -
                        Number(a.status === "blocked"),
                    )
                    .slice(0, 8)
                    .map((t) => (
                      <Link className="aw-row" key={t.id} to="/kanban">
                        {t.title}
                        <small>
                          {bot(t.assignee)} ·{" "}
                          {(
                            {
                              triage: "Chờ phân loại", scheduled: "Đã lên lịch", blocked: "Đang vướng",
                              running: "Đang xử lý",
                              ready: "Sẵn sàng",
                              backlog: "Chờ xếp lịch",
                            } as Record<string, string>
                          )[t.status] ?? t.status}
                        </small>
                      </Link>
                    ))}
        </article>
      </div>
    </section>
  );
}
