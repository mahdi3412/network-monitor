"use client";
import {useCallback,useEffect,useMemo,useState} from "react";
type Item={asset_type:string;change_type:string;item_type:string|null;item_key:string;software_name:string|null;old_version:string|null;new_version:string|null;old_value_json:string|null;new_value_json:string|null;detected_at:string;agent_id:string;hostname:string|null;ip:string|null};
type Result={items:Item[];total:number;page:number;pageSize:number;pages:number};
function dateLabel(v:string){const d=new Date(v);return Number.isFinite(d.getTime())?d.toLocaleString("fa-IR"):"—";}
const changeLabels:Record<string,string>={added:"افزوده شد",changed:"تغییر کرد",removed:"در آخرین Inventory دیده نشد",missing:"در آخرین Inventory دیده نشد",installed:"نصب شد",uninstalled:"حذف نصب شد",version_changed:"نسخه تغییر کرد"};
export default function AssetHistoryPage(){
 const [type,setType]=useState("all");const [q,setQ]=useState("");const [page,setPage]=useState(1);const [data,setData]=useState<Result|null>(null);const [loading,setLoading]=useState(false);const [error,setError]=useState("");
 const params=useMemo(()=>{const p=new URLSearchParams();p.set("type",type);if(q.trim())p.set("q",q.trim());p.set("page",String(page));p.set("pageSize","50");return p;},[type,q,page]);
 const load=useCallback(async()=>{setLoading(true);try{const r=await fetch("/api/asset-history?"+params.toString(),{cache:"no-store"});const d=await r.json();if(!r.ok)throw new Error(d.error||"دریافت تاریخچه ناموفق بود");setData(d);setError("");}catch(e){setError(e instanceof Error?e.message:"خطا");}finally{setLoading(false);}},[params]);
 useEffect(()=>{const t=setTimeout(()=>void load(),250);return()=>clearTimeout(t);},[load]);
 return <main className="page-shell">
  <div className="page-heading"><div><div className="eyebrow">ASSET LIFECYCLE</div><h1>تاریخچه تغییر دارایی‌ها</h1><p className="muted">تغییرات فقط هنگام مقایسه دو Inventory معتبر ثبت می‌شوند؛ اولین Snapshot مبناست و به‌عنوان تغییر گزارش نمی‌شود.</p></div></div>
  <section className="card">
   <div className="inventory-filters"><select value={type} onChange={e=>{setType(e.target.value);setPage(1);}}><option value="all">همه تغییرات</option><option value="hardware">سخت‌افزار</option><option value="software">نرم‌افزار</option></select>
    <input value={q} onChange={e=>{setQ(e.target.value);setPage(1);}} placeholder="نام قطعه، نرم‌افزار، سیستم، IP یا کلید"/>
   </div>
   <div className="events-toolbar"><strong>{(data?.total||0).toLocaleString("fa-IR")} تغییر</strong><span className="muted">{loading?"در حال بارگذاری…":"تاریخچه سازمانی"}</span></div>
   {error&&<p className="range-message">{error}</p>}
   <div className="table-wrap"><table className="table"><thead><tr><th>نوع دارایی</th><th>تغییر</th><th>قطعه / نرم‌افزار</th><th>نسخه قبلی</th><th>نسخه جدید</th><th>سیستم</th><th>IP</th><th>زمان</th><th>شواهد</th></tr></thead><tbody>
    {(data?.items||[]).map((x,i)=><tr key={x.asset_type+x.agent_id+x.item_key+x.detected_at+i}><td>{x.asset_type==="hardware"?"سخت‌افزار":"نرم‌افزار"}{x.item_type?" · "+x.item_type:""}</td><td>{changeLabels[x.change_type]||x.change_type}</td><td>{x.software_name||x.item_key}</td><td>{x.old_version||"—"}</td><td>{x.new_version||"—"}</td><td><a href={"/clients/"+encodeURIComponent(x.agent_id)}>{x.hostname||x.agent_id}</a></td><td dir="ltr">{x.ip||"—"}</td><td>{dateLabel(x.detected_at)}</td><td><details><summary>جزئیات</summary><pre style={{whiteSpace:"pre-wrap",maxWidth:360}}>{JSON.stringify({old:x.old_value_json?JSON.parse(x.old_value_json):null,new:x.new_value_json?JSON.parse(x.new_value_json):null},null,2)}</pre></details></td></tr>)}
    {!data?.items?.length&&<tr><td colSpan={9} className="muted">{loading?"در حال بارگذاری…":"تغییری ثبت نشده است."}</td></tr>}
   </tbody></table></div>
   <div className="events-toolbar"><span className="muted">صفحه {page} از {data?.pages||1}</span><div className="filters"><button className="tab" disabled={page<=1} onClick={()=>setPage(v=>v-1)}>قبلی</button><button className="tab" disabled={page>=(data?.pages||1)} onClick={()=>setPage(v=>v+1)}>بعدی</button></div></div>
  </section>
 </main>;
}
