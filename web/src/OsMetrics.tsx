import {Link} from 'react-router';
import type {LucideIcon} from 'lucide-react';
import type {ReactNode} from 'react';
export function Metrics({data}:{data:[string,ReactNode,LucideIcon,string,string?][]}){
 return <div className="os-metrics">{data.map(([name,value,Icon,tone,to])=>{
 const content=<><div>{name}<b>{value}</b></div><Icon aria-hidden="true"/></>;
 const cls='aw-card os-kpi os-'+tone;
 return to?<Link className={cls} key={name} to={to}>{content}</Link>:<div key={name} className={cls}>{content}</div>
 })}</div>
}
