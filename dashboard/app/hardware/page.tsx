"use client";

import { useCallback,useEffect,useMemo,useState } from "react";
type Item={agent_id:string;hostname:string|null;ip:string|null;os_version:string|null;component_type:string;name:string|null;manufacturer:string|null;model:string|null;serial_number:string|null;version:string|null;capacity_bytes:number|null;details_json:string;collected_at:string};
type Result={items:Item[];total:number;page:number;pageSize:number;pages:number};
const labels:Record<string,string>={system:"سیستم",cpu:"پردازنده",baseboard:"مادربرد",bios:"BIOS",memory:"RAM",disk:"دیسک",partition:"درایو",gpu:"کارت گرافیک",network:"کارت شبکه",monitor:"نمایشگر",battery:"باتری",tpm:"TPM",os:"سیستم‌عامل",printer:"پرینتر",keyboard:"کیبورد",mouse:"ماوس",usb:"تجهیز USB"};
function dateLabel(v:string){const d=new Date(v);return Number.isFinite(d.getTime())?d.toLocaleString("fa-IR"):"—";}
function bytes(v:number|null){if(v==null||v<=0)return "—";const u=["B","KB","MB","GB","TB"];let n=v,i=0;while(n>=1024&&i<u.length-1){n/=1024;i++;}return n.toFixed(1)+" "+u[i];}
export default function HardwareInventoryPage(){
 const [q,setQ]=useState("");const [type,setType]=useState("");const [manufacturer,setManufacturer]=useState("");const [os,setOs]=useState("");const [subnet,setSubnet]=useState("");const [page,setPage]=useState(1);const [result,setResult]=useState<Result|null>(null);const [loading,setLoading]=useState(false);const [error,setError]=useState("");
 const params=useMemo(()=>{const p=new URLSearchParams();if(q.trim())p.set("q",q.trim());if(type)p.set("type",type);if(manufacturer.trim())p.set("manufacturer",manufacturer.trim());if(os.trim())p.set("os",os.trim());if(subnet.trim())p.set("subnet",subnet.trim());p.set("page",String(page));p.set("pageSize","50");return p;},[q,type,manufacturer,os,subnet,page]);
 const load=useCallback(async()=>{setLoading(true);try{const r=await fetch("/api/hardware?"+params.toString(),{cache:"no-store"});const d=await r.json();if(!r.ok)throw new Error(d?.error||"دریافت اطلاعات ناموفق بود");setResult(d);setError("");}catch(e){setError(e instanceof Error?e.message:"خطا");}finally{setLoading(false);}},[params]);
 useEffect(()=>{const t=setTimeout(()=>void load(),250);return()=>clearTimeout(t);},[load]);
 const exportParams=new URLSearchParams(params);exportParams.set("format","csv");
 const types=useMemo(()=>[...new Set((result?.items||[]).map(x=>x.component_type))].sort(),[result]);
 return <main className="page-shell">
  <div className="page-heading"><div><div className="eyebrow">ASSET MANAGEMENT</div><h1>موجودی سخت‌افزار سازمان</h1><p className="muted">تجمیع قطعات و تجهیزات جانبی تمام Endpointهای Agentدار؛ جستجو و فیلتر در سمت سرور انجام می‌شود.</p></div><a className="refresh" href={"/api/hardware?"+exportParams.toString()}>خروجی CSV</a></div>
  <section className="card">
   <div className="inventory-filters">
    <input value={q} onChange={e=>{setQ(e.target.value);setPage(1);}} placeholder="نام، سازنده، مدل، سریال، سیستم یا IP"/>
    <select value={type} onChange={e=>{setType(e.target.value);setPage(1);}}><option value="">همه انواع قطعات</option>{types.map(t=><option key={t} value={t}>{labels[t]||t}</option>)}</select>
    <input value={manufacturer} onChange={e=>{setManufacturer(e.target.value);setPage(1);}} placeholder="سازنده دقیق"/>
    <input value={os} onChange={e=>{setOs(e.target.value);setPage(1);}} placeholder="سیستم‌عامل شامل..."/>
    <input value={subnet} onChange={e=>{setSubnet(e.target.value);setPage(1);}} placeholder="Subnet دقیق"/>
    <button className="refresh" onClick={()=>{setQ("");setType("");setManufacturer("");setOs("");setSubnet("");setPage(1);}}>پاک‌کردن فیلترها</button>
   </div>
   <div className="events-toolbar"><strong>{(result?.total||0).toLocaleString("fa-IR")} قطعه</strong><span className="muted">{loading?"در حال جستجو…":"صفحه‌بندی سمت سرور"}</span></div>
   {error&&<p className="range-message">{error}</p>}
   <div className="table-wrap"><table className="table"><thead><tr><th>نوع</th><th>قطعه / دستگاه</th><th>سازنده</th><th>مدل</th><th>سریال</th><th>ظرفیت</th><th>سیستم</th><th>IP</th><th>سیستم‌عامل</th><th>جمع‌آوری</th></tr></thead><tbody>
    {(result?.items||[]).map((x,i)=><tr key={x.agent_id+"|"+x.component_type+"|"+x.name+"|"+i}><td>{labels[x.component_type]||x.component_type}</td><td>{x.name||"—"}</td><td>{x.manufacturer||"—"}</td><td>{x.model||"—"}</td><td>{x.serial_number||"—"}</td><td>{bytes(x.capacity_bytes)}</td><td><a href={"/clients/"+encodeURIComponent(x.agent_id)}>{x.hostname||x.agent_id}</a></td><td dir="ltr">{x.ip||"—"}</td><td>{x.os_version||"—"}</td><td>{dateLabel(x.collected_at)}</td></tr>)}
    {!result?.items?.length&&<tr><td colSpan={10} className="muted">{loading?"در حال بارگذاری…":"موردی پیدا نشد."}</td></tr>}
   </tbody></table></div>
   <div className="events-toolbar"><span className="muted">صفحه {page} از {result?.pages||1}</span><div className="filters"><button className="tab" disabled={page<=1} onClick={()=>setPage(v=>v-1)}>قبلی</button><button className="tab" disabled={page>=(result?.pages||1)} onClick={()=>setPage(v=>v+1)}>بعدی</button></div></div>
  </section>
 </main>;
}
