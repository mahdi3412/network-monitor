"use client";
import {useCallback,useEffect,useMemo,useState} from "react";
type Row={name:string;publisher:string;endpoint_count:number;version_count:number;versions:string|null;has_outdated:number};
type Result={items:Row[];total:number;page:number;pageSize:number;pages:number};
export default function CommonSoftwarePage(){
 const [q,setQ]=useState("");const [os,setOs]=useState("");const [subnet,setSubnet]=useState("");const [minRam,setMinRam]=useState("");const [page,setPage]=useState(1);const [data,setData]=useState<Result|null>(null);const [error,setError]=useState("");const [loading,setLoading]=useState(false);
 const params=useMemo(()=>{const p=new URLSearchParams();if(q.trim())p.set("q",q.trim());if(os.trim())p.set("os",os.trim());if(subnet.trim())p.set("subnet",subnet.trim());if(minRam.trim())p.set("minRamGb",minRam);p.set("page",String(page));p.set("pageSize","50");return p;},[q,os,subnet,minRam,page]);
 const load=useCallback(async()=>{setLoading(true);try{const r=await fetch("/api/software/common?"+params.toString(),{cache:"no-store"});const d=await r.json();if(!r.ok)throw new Error(d.error||"گزارش ناموفق بود");setData(d);setError("");}catch(e){setError(e instanceof Error?e.message:"خطا");}finally{setLoading(false);}},[params]);
 useEffect(()=>{const t=setTimeout(()=>void load(),250);return()=>clearTimeout(t);},[load]);
 const csv=new URLSearchParams(params);csv.set("format","csv");
 return <main className="page-shell">
  <div className="page-heading"><div><div className="eyebrow">SOFTWARE ANALYTICS</div><h1>نرم‌افزارهای مشترک سازمان</h1><p className="muted">تجمیع بر اساس نام و ناشر؛ تعداد Endpointهای دارای هر نرم‌افزار و تنوع نسخه‌ها در سمت سرور محاسبه می‌شود.</p></div><div className="filters"><a className="refresh" href="/software">موجودی نرم‌افزار</a><a className="refresh" href={"/api/software/common?"+csv.toString()}>خروجی CSV</a></div></div>
  <section className="card"><div className="inventory-filters">
   <input value={q} onChange={e=>{setQ(e.target.value);setPage(1);}} placeholder="نام نرم‌افزار یا ناشر"/>
   <input value={os} onChange={e=>{setOs(e.target.value);setPage(1);}} placeholder="سیستم‌عامل شامل..."/>
   <input value={subnet} onChange={e=>{setSubnet(e.target.value);setPage(1);}} placeholder="Subnet دقیق"/>
   <input value={minRam} onChange={e=>{setMinRam(e.target.value);setPage(1);}} type="number" min="0" placeholder="حداقل RAM (GB)"/>
   <button className="refresh" onClick={()=>{setQ("");setOs("");setSubnet("");setMinRam("");setPage(1);}}>پاک‌کردن فیلترها</button>
  </div>
  <div className="events-toolbar"><strong>{(data?.total||0).toLocaleString("fa-IR")} نرم‌افزار</strong><span className="muted">{loading?"در حال محاسبه…":"گزارش تجمیعی سمت سرور"}</span></div>
  {error&&<p className="range-message">{error}</p>}
  <div className="table-wrap"><table className="table"><thead><tr><th>نرم‌افزار</th><th>ناشر</th><th>تعداد Endpoint</th><th>تعداد نسخه</th><th>نسخه‌های مشاهده‌شده</th><th>نسخه قدیمی</th></tr></thead><tbody>
   {(data?.items||[]).map((r,i)=><tr key={r.name+"|"+r.publisher+i}><td>{r.name}</td><td>{r.publisher||"نامشخص"}</td><td>{r.endpoint_count}</td><td>{r.version_count}</td><td>{r.versions||"—"}</td><td>{r.has_outdated?"دارد":"—"}</td></tr>)}
   {!data?.items?.length&&<tr><td colSpan={6} className="muted">{loading?"در حال بارگذاری…":"نتیجه‌ای وجود ندارد."}</td></tr>}
  </tbody></table></div>
  <div className="events-toolbar"><span className="muted">صفحه {page} از {data?.pages||1}</span><div className="filters"><button className="tab" disabled={page<=1} onClick={()=>setPage(v=>v-1)}>قبلی</button><button className="tab" disabled={page>=(data?.pages||1)} onClick={()=>setPage(v=>v+1)}>بعدی</button></div></div>
  </section>
 </main>;
}
