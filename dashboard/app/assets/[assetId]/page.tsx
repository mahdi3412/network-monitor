"use client";

import { useEffect,useState,type FormEvent } from "react";
import { useParams } from "next/navigation";

export default function AssetDetailPage(){
  const params=useParams<{assetId:string}>();
  const assetId=String(params.assetId||"");
  const [data,setData]=useState<any>(null);
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(true);
  const [mergeTarget,setMergeTarget]=useState("");
  const [mergeReason,setMergeReason]=useState("");
  const [actionMessage,setActionMessage]=useState("");
  const [actionError,setActionError]=useState("");
  const [actionBusy,setActionBusy]=useState(false);
  useEffect(()=>{
    let active=true;
    fetch("/api/assets/"+encodeURIComponent(assetId),{cache:"no-store"}).then(async response=>{
      const body=await response.json();if(!response.ok)throw new Error(body.error||"خطا در دریافت اطلاعات");
      if(active)setData(body);
    }).catch(e=>{if(active)setError(e instanceof Error?e.message:"خطای نامشخص");}).finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[assetId]);
  if(loading)return <main className="page-shell"><div className="empty-state">در حال بارگذاری جزئیات دارایی…</div></main>;
  if(error||!data)return <main className="page-shell"><p className="range-message">{error||"دارایی پیدا نشد."}</p><a className="link-button" href="/assets">بازگشت به دفتر دارایی‌ها</a></main>;
  const a=data.asset;
  const refresh=async()=>{
    const response=await fetch("/api/assets/"+encodeURIComponent(assetId),{cache:"no-store"});
    const body=await response.json();if(!response.ok)throw new Error(body.error||"بروزرسانی جزئیات ناموفق بود.");
    setData(body);
  };
  const submitMerge=async(e:FormEvent)=>{
    e.preventDefault();setActionBusy(true);setActionError("");setActionMessage("");
    try{
      const response=await fetch("/api/assets/identity",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"merge",sourceAssetId:assetId,targetAssetId:mergeTarget,reason:mergeReason})});
      const body=await response.json();if(!response.ok)throw new Error(body.error||"ادغام ناموفق بود.");
      setActionMessage("ادغام با ثبت تاریخچه انجام شد. شناسه عملیات: "+body.historyId);
      setMergeTarget("");setMergeReason("");await refresh();
    }catch(error){setActionError(error instanceof Error?error.message:"ادغام ناموفق بود.");}
    finally{setActionBusy(false);}
  };
  const unmerge=async(historyId:number)=>{
    const reason=window.prompt("علت بازگردانی ادغام را وارد کنید (حداقل ۸ نویسه):","");
    if(!reason)return;
    setActionBusy(true);setActionError("");setActionMessage("");
    try{
      const response=await fetch("/api/assets/identity",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"unmerge",historyId,reason})});
      const body=await response.json();if(!response.ok)throw new Error(body.error||"بازگردانی ادغام ناموفق بود.");
      setActionMessage("ادغام با موفقیت بازگردانی شد.");
      await refresh();
    }catch(error){setActionError(error instanceof Error?error.message:"بازگردانی ادغام ناموفق بود.");}
    finally{setActionBusy(false);}
  };
  return <main className="page-shell">
    <div className="page-heading"><div><div className="eyebrow">CANONICAL ASSET / EVIDENCE</div><h1>{a.display_name}</h1><p className="muted"><code>{a.asset_id}</code></p></div><a className="link-button" href="/assets">بازگشت به دارایی‌ها</a></div>
    {data.canManageIdentity&&<section className="report-card"><h2>مدیریت تطبیق هویت</h2><p className="muted">ادغام فقط با تصمیم مدیر انجام می‌شود. شناسه‌های متعارض جابه‌جا نمی‌شوند و عملیات قابل بازگردانی و ممیزی است.</p><form className="asset-merge-form" onSubmit={submitMerge}><label>شناسه دارایی مقصد<input value={mergeTarget} onChange={e=>setMergeTarget(e.target.value)} placeholder="asset-network-host:…" required disabled={actionBusy||a.lifecycle_status!=="active"}/></label><label>علت ادغام<input value={mergeReason} onChange={e=>setMergeReason(e.target.value)} minLength={8} maxLength={500} placeholder="مثلاً تطبیق Serial و MAC با شواهد SNMP" required disabled={actionBusy||a.lifecycle_status!=="active"}/></label><button type="submit" disabled={actionBusy||a.lifecycle_status!=="active"}>ادغام این دارایی در مقصد</button></form>{actionMessage&&<p className="success-message">{actionMessage}</p>}{actionError&&<p className="range-message">{actionError}</p>}</section>}
    <section className="reports-summary">
      <article className="card"><span>نوع دستگاه</span><strong>{a.device_type}</strong></article>
      <article className="card"><span>وضعیت</span><strong>{a.lifecycle_status}</strong></article>
      <article className="card"><span>درجه اطمینان</span><strong>{Math.round((a.confidence||0)*100)}٪</strong></article>
      <article className="card"><span>Agentهای متصل</span><strong>{data.agents.length}</strong></article>
    </section>
    <section className="report-card"><h2>شناسه‌های ثبت‌شده</h2>{data.identifiers.length?<div className="table-wrap"><table className="table"><thead><tr><th>نوع</th><th>مقدار</th><th>منبع</th><th>اطمینان</th><th>آخرین مشاهده</th></tr></thead><tbody>{data.identifiers.map((x:any,i:number)=><tr key={i}><td>{x.identifier_type}</td><td><code>{x.identifier_value}</code></td><td>{x.source}</td><td>{Math.round((x.confidence||0)*100)}٪</td><td>{new Date(x.last_seen_at).toLocaleString("fa-IR")}</td></tr>)}</tbody></table></div>:<div className="empty-state">شناسه‌ای ثبت نشده است.</div>}</section>
    <section className="report-card"><h2>Agentهای متصل</h2>{data.agents.length?<div className="table-wrap"><table className="table"><thead><tr><th>Agent ID</th><th>علت اتصال</th><th>اطمینان</th><th>آخرین تأیید</th></tr></thead><tbody>{data.agents.map((x:any)=><tr key={x.agent_id}><td><code>{x.agent_id}</code></td><td>{x.link_reason}</td><td>{Math.round((x.confidence||0)*100)}٪</td><td>{new Date(x.last_confirmed_at).toLocaleString("fa-IR")}</td></tr>)}</tbody></table></div>:<div className="empty-state">این دارایی Agent متصل ندارد.</div>}</section>
    <section className="report-card"><h2>شواهد و مشاهدات اخیر</h2>{data.observations.length?<div className="table-wrap"><table className="table"><thead><tr><th>زمان</th><th>منبع</th><th>شناسه منبع</th><th>اطمینان</th><th>وضعیت تطبیق</th><th>شواهد</th></tr></thead><tbody>{data.observations.map((x:any)=><tr key={x.id}><td>{new Date(x.observed_at).toLocaleString("fa-IR")}</td><td>{x.source_type}</td><td>{x.source_ref}</td><td>{Math.round((x.confidence||0)*100)}٪</td><td>{x.resolution_status}</td><td><code>{x.evidence_json}</code></td></tr>)}</tbody></table></div>:<div className="empty-state">مشاهده‌ای ثبت نشده است.</div>}</section>
    {data.mergeHistory.length>0&&<section className="report-card"><h2>تاریخچه ادغام هویت</h2><div className="table-wrap"><table className="table"><thead><tr><th>زمان</th><th>عملیات</th><th>از</th><th>به</th><th>کاربر</th><th>علت</th></tr></thead><tbody>{data.mergeHistory.map((x:any)=><tr key={x.id}><td>{new Date(x.created_at).toLocaleString("fa-IR")}</td><td>{x.action}</td><td>{x.source_asset_id}</td><td>{x.target_asset_id}</td><td>{x.actor}</td><td>{x.reason}{data.canManageIdentity&&x.action==="merge"&&x.target_asset_id===assetId&&<div><button type="button" className="link-button" disabled={actionBusy||a.lifecycle_status!=="active"} onClick={()=>void unmerge(Number(x.id))}>بازگردانی ادغام</button></div>}</td></tr>)}</tbody></table></div></section>}
  </main>;
}
