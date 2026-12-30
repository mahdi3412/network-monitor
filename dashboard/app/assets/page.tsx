"use client";

import { FormEvent, useEffect, useState } from "react";

type Asset = {
  asset_id: string; display_name: string; device_type: string; lifecycle_status: string;
  confidence: number; first_seen_at: string; last_seen_at: string; identifiers: string | null;
  agent_ids: string | null; has_agent: number;
};

export default function AssetsPage() {
  const [items,setItems]=useState<Asset[]>([]);
  const [q,setQ]=useState("");
  const [type,setType]=useState("");
  const [agent,setAgent]=useState("");
  const [total,setTotal]=useState(0);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [offset,setOffset]=useState(0);
  const load=async(nextOffset=0,search=q,nextType=type,nextAgent=agent)=>{
    setLoading(true);setError("");
    try{
      const p=new URLSearchParams({limit:"50",offset:String(nextOffset)});
      if(search.trim())p.set("q",search.trim());
      if(nextType)p.set("type",nextType);
      if(nextAgent)p.set("agent",nextAgent);
      const response=await fetch("/api/assets?"+p.toString(),{cache:"no-store"});
      const data=await response.json();
      if(!response.ok)throw new Error(data.error||"خطا در دریافت دارایی‌ها");
      setItems(Array.isArray(data.items)?data.items:[]);setTotal(Number(data.total)||0);setOffset(nextOffset);
    }catch(e){setError(e instanceof Error?e.message:"خطای نامشخص");}
    finally{setLoading(false);}
  };
  useEffect(()=>{void load(0);},[]);
  const submit=(e:FormEvent)=>{e.preventDefault();void load(0,q,type,agent);};
  return <main className="page-shell">
    <div className="page-heading"><div><div className="eyebrow">ASSET MANAGEMENT / CANONICAL REGISTRY</div><h1>دفتر مرکزی دارایی‌ها</h1><p className="muted">هر دستگاه یک دارایی مستقل است؛ Agent فقط یکی از منابع هویت و جمع‌آوری اطلاعات آن محسوب می‌شود.</p></div><div className="asset-total"><strong>{total.toLocaleString("fa-IR")}</strong><span>دارایی ثبت‌شده</span></div></div>
    <section className="report-card">
      <form className="inventory-filters" onSubmit={submit}>
        <input aria-label="جستجوی دارایی" value={q} onChange={e=>setQ(e.target.value)} placeholder="نام، شناسه، IP، MAC یا Serial…"/>
        <select aria-label="نوع دستگاه" value={type} onChange={e=>setType(e.target.value)}><option value="">همه انواع</option><option value="endpoint">Endpoint</option><option value="unknown">Unknown</option><option value="printer">Printer</option><option value="switch">Switch</option><option value="router">Router</option><option value="server">Server</option><option value="access_point">Access Point</option></select>
        <select aria-label="وضعیت Agent" value={agent} onChange={e=>setAgent(e.target.value)}><option value="">همه دستگاه‌ها</option><option value="yes">دارای Agent</option><option value="no">بدون Agent</option></select>
        <button type="submit" className="button button-primary">اعمال فیلتر</button>
      </form>
      {error&&<p className="range-message">{error}</p>}
      {loading?<div className="empty-state">در حال بارگذاری دارایی‌ها…</div>:items.length?<div className="table-wrap"><table className="table"><thead><tr><th>نام دارایی</th><th>نوع</th><th>Agent</th><th>اطلاعات هویتی</th><th>اطمینان</th><th>آخرین مشاهده</th></tr></thead><tbody>{items.map(a=><tr key={a.asset_id}><td><a className="link-button" href={"/assets/"+encodeURIComponent(a.asset_id)}>{a.display_name}</a><div className="muted"><code>{a.asset_id}</code></div></td><td>{a.device_type}</td><td>{a.has_agent?"دارای Agent":"بدون Agent"}</td><td><small>{a.identifiers||"—"}</small></td><td>{Math.round((a.confidence||0)*100).toLocaleString("fa-IR")}٪</td><td>{a.last_seen_at?new Date(a.last_seen_at).toLocaleString("fa-IR"):"—"}</td></tr>)}</tbody></table></div>:<div className="empty-state">دارایی‌ای با این فیلترها پیدا نشد.</div>}
      <div className="asset-pagination"><span>نمایش {Math.min(offset+1,total).toLocaleString("fa-IR")} تا {Math.min(offset+items.length,total).toLocaleString("fa-IR")} از {total.toLocaleString("fa-IR")}</span><div><button type="button" disabled={loading||offset===0} onClick={()=>void load(Math.max(0,offset-50))}>قبلی</button><button type="button" disabled={loading||offset+50>=total} onClick={()=>void load(offset+50)}>بعدی</button></div></div>
    </section>
  </main>;
}
