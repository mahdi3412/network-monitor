"use client";
import {useCallback,useEffect,useState} from "react";
type Target={id:number;name:string;kind:string;host:string;port:number|null;query_name:string|null;interval_seconds:number;timeout_ms:number;enabled:number;checked_at:string|null;success:number|null;latency_ms:number|null;packet_loss_percent:number|null;error_message:string|null};
function dateLabel(v:string|null){if(!v)return "—";const d=new Date(v);return Number.isFinite(d.getTime())?d.toLocaleString("fa-IR"):"—";}
export default function MonitoringTargetsPage(){
 const [targets,setTargets]=useState<Target[]>([]);const [name,setName]=useState("");const [kind,setKind]=useState("tcp");const [host,setHost]=useState("");const [port,setPort]=useState("443");const [queryName,setQueryName]=useState("example.com");const [interval,setIntervalSeconds]=useState("60");const [timeout,setTimeoutValue]=useState("3000");const [loading,setLoading]=useState(false);const [error,setError]=useState("");
 const load=useCallback(async()=>{try{const r=await fetch("/api/monitoring-targets",{cache:"no-store"});const d=await r.json();if(!r.ok)throw new Error(d.error||"دریافت اهداف ناموفق بود");setTargets(d.targets||[]);}catch(e){setError(e instanceof Error?e.message:"خطا");}},[]);
 useEffect(()=>{void load();const timer=setIntervalSeconds(()=>void load(),30000);return()=>clearInterval(timer);},[load]);
 async function create(e:React.FormEvent){e.preventDefault();setLoading(true);setError("");try{const r=await fetch("/api/monitoring-targets",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name,kind,host,port:kind==="tcp"?Number(port):null,queryName,intervalSeconds:Number(interval),timeoutMs:Number(timeout)})});const d=await r.json();if(!r.ok)throw new Error(d.error||"ثبت هدف ناموفق بود");setName("");setHost("");await load();}catch(e){setError(e instanceof Error?e.message:"خطا");}finally{setLoading(false);}}
 async function disable(id:number){try{const r=await fetch("/api/monitoring-targets?id="+id,{method:"DELETE"});if(!r.ok)throw new Error();await load();}catch{setError("غیرفعال‌سازی هدف ناموفق بود.");}}
 return <main className="page-shell">
  <div className="page-heading"><div><div className="eyebrow">NETWORK PROBES</div><h1>پایش Gateway، DNS و سرویس‌ها</h1><p className="muted">فقط مقصدهایی بررسی می‌شوند که مدیر صریحاً ثبت کرده است؛ هر هدف با سه تلاش محدود و Timeout مشخص سنجیده می‌شود.</p></div></div>
  {error&&<p className="range-message">{error}</p>}
  <section className="card"><h2>افزودن هدف پایش</h2><form onSubmit={create} className="inventory-filters">
   <input required value={name} onChange={e=>setName(e.target.value)} placeholder="نام، مانند Gateway اصلی یا DNS"/>
   <select value={kind} onChange={e=>setKind(e.target.value)}><option value="tcp">TCP Connect / سرویس</option><option value="icmp">ICMP Ping</option><option value="dns">DNS Query</option></select>
   <input required value={host} onChange={e=>setHost(e.target.value)} placeholder={kind==="dns"?"IP سرور DNS":"IP یا نام میزبان"}/>
   {kind==="tcp"&&<input required type="number" min="1" max="65535" value={port} onChange={e=>setPort(e.target.value)} placeholder="Port"/>}
   {kind==="dns"&&<input required value={queryName} onChange={e=>setQueryName(e.target.value)} placeholder="نام دامنه برای Query"/>}
   <input type="number" min="30" max="86400" value={interval} onChange={e=>setIntervalSeconds(e.target.value)} placeholder="فاصله بررسی (ثانیه)"/>
   <input type="number" min="500" max="5000" value={timeout} onChange={e=>setTimeoutValue(e.target.value)} placeholder="Timeout (ms)"/>
   <button className="refresh" disabled={loading}>{loading?"در حال ثبت…":"افزودن هدف"}</button>
  </form></section>
  <section className="card"><h2>اهداف پایش ({targets.length})</h2><div className="table-wrap"><table className="table"><thead><tr><th>نام</th><th>روش</th><th>مقصد</th><th>وضعیت</th><th>Latency</th><th>Packet Loss</th><th>آخرین بررسی</th><th>خطا</th><th>عملیات</th></tr></thead><tbody>
   {targets.map(t=><tr key={t.id}><td>{t.name}</td><td>{t.kind==="tcp"?"TCP:"+t.port:t.kind==="dns"?"DNS":"ICMP"}</td><td dir="ltr">{t.host}{t.kind==="dns"?" → "+(t.query_name||"example.com"):""}</td><td>{t.enabled? t.success==null?"در انتظار":t.success?"در دسترس":"ناموفق":"غیرفعال"}</td><td>{t.latency_ms==null?"—":t.latency_ms+" ms"}</td><td>{t.packet_loss_percent==null?"—":t.packet_loss_percent+"%"}</td><td>{dateLabel(t.checked_at)}</td><td>{t.error_message||"—"}</td><td>{t.enabled&&<button className="tab" onClick={()=>disable(t.id)}>غیرفعال‌سازی</button>}</td></tr>)}
   {!targets.length&&<tr><td colSpan={9} className="muted">هنوز هدفی ثبت نشده است.</td></tr>}
  </tbody></table></div></section>
 </main>;
}
