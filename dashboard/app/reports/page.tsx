"use client";

import { useCallback,useEffect,useMemo,useState } from "react";

type Group={name:string;value:number};
type Report={
 generatedAt:string;periodDays:number;
 summary:{totalDevices:number;onlineDevices:number;offlineDevices:number;unmanagedDevices:number;openEvents:number;criticalEvents:number;assetChanges:number;serviceChecks:number;serviceAvailabilityPercent:number|null;averageLatencyMs:number|null;sampledAgents:number;averageCpuPercent:number|null;highCpuAgents:number;lowDiskAgents:number;diskWarningAgents:number};
 deviceTypes:Group[];operatingSystems:Group[];
 hardwareModels:Array<{name:string;model:string;value:number}>;
 popularSoftware:Array<{name:string;endpoints:number;installs:number}>;
 outdatedSoftware:Array<{name:string;version:string;latest_version:string;endpoints:number}>;
 trends:{scans:{daily:Array<{day:string;scans:number;discovered:number;successful:number}>;weekly:Array<{day:string;scans:number;discovered:number;successful:number}>;monthly:Array<{day:string;scans:number;discovered:number;successful:number}>};serviceAvailability:{daily:Array<{day:string;checks:number;successful:number}>;weekly:Array<{day:string;checks:number;successful:number}>;monthly:Array<{day:string;checks:number;successful:number}>}};
};
const number=(v:number)=>Number(v||0).toLocaleString("fa-IR");
const date=(v:string)=>{const d=new Date(v);return Number.isNaN(d.getTime())?"—":d.toLocaleDateString("fa-IR");};
function BarList({items}:{items:Array<{name:string;value:number}>}){
 const max=Math.max(1,...items.map(x=>x.value));
 return <div className="report-bars">{items.length?items.map((item,i)=><div className="report-bar-row" key={item.name+i}><div className="report-bar-label"><span title={item.name}>{item.name}</span><b>{number(item.value)}</b></div><div className="report-bar-track"><span style={{width:`${Math.max(2,item.value/max*100)}%`}}/></div></div>):<div className="empty-state">داده‌ای برای این بازه وجود ندارد.</div>}</div>;
}
export default function ReportsPage(){
 const [report,setReport]=useState<Report|null>(null);
 const [days,setDays]=useState(30);
 const [granularity,setGranularity]=useState<"daily"|"weekly"|"monthly">("daily");
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState("");
 const load=useCallback(async()=>{
  setLoading(true);setError("");
  try{const response=await fetch(`/api/reports/summary?days=${days}`,{cache:"no-store"});const data=await response.json();if(!response.ok)throw new Error(data.error||"report failed");setReport(data);}
  catch{setError("تهیه گزارش مدیریتی ناموفق بود. دسترسی API و وضعیت پایگاه داده را بررسی کنید.");}
  finally{setLoading(false);}
 },[days]);
 useEffect(()=>{void load();},[load]);
 const scanTrend=report?.trends.scans[granularity]||[];
 const availabilityTrend=report?.trends.serviceAvailability[granularity]||[];
 const maxTrend=useMemo(()=>Math.max(1,...scanTrend.map(x=>x.discovered)),[scanTrend]);
 return <main className="page-shell reports-page">
  <div className="page-heading">
   <div><div className="eyebrow">EXECUTIVE NETWORK INTELLIGENCE</div><h1>گزارش‌ها و تحلیل مدیریتی</h1><p className="muted">تجمیع سمت سرور از دارایی‌ها، نرم‌افزارها، رخدادها، تغییرات و پایش سرویس‌ها.</p></div>
   <div className="report-actions"><select aria-label="بازه گزارش" value={days} onChange={e=>setDays(Number(e.target.value))}><option value={7}>۷ روز</option><option value={30}>۳۰ روز</option><option value={90}>۹۰ روز</option></select><select aria-label="دوره‌بندی گزارش" value={granularity} onChange={e=>setGranularity(e.target.value as typeof granularity)}><option value="daily">روزانه</option><option value="weekly">هفتگی</option><option value="monthly">ماهانه</option></select><button className="refresh" onClick={()=>void load()} disabled={loading}>به‌روزرسانی</button><a className="refresh" href={`/api/reports/export?format=csv&days=${days}`}>CSV</a><a className="refresh" href={`/api/reports/export?format=xlsx&days=${days}`}>Excel</a><button className="refresh" onClick={()=>window.print()}>PDF / چاپ</button></div>
  </div>
  {error&&<p className="range-message">{error}</p>}
  {loading?<div className="empty-state">در حال محاسبه گزارش‌ها از پایگاه داده…</div>:report&&<>
   <div className="reports-summary">
    {[["کل کلاینت‌های Agentدار",report.summary.totalDevices],["آنلاین",report.summary.onlineDevices],["آفلاین",report.summary.offlineDevices],["دستگاه بدون Agent",report.summary.unmanagedDevices],["رخدادهای باز",report.summary.openEvents],["تغییرات دارایی",report.summary.assetChanges],["میانگین CPU",report.summary.averageCpuPercent===null?"—":Math.round(report.summary.averageCpuPercent)+"٪"],["CPU بالای ۹۰٪",report.summary.highCpuAgents],["دیسک کم‌فضا",report.summary.lowDiskAgents],["هشدار سلامت دیسک",report.summary.diskWarningAgents]].map(([label,value])=><div className="card" key={String(label)}><span className="muted">{label}</span><strong>{typeof value==="number"?number(value):String(value)}</strong></div>)}
   </div>
   <div className="report-grid">
    <section className="report-card"><div className="report-heading"><div><h2>توزیع نوع تجهیزات</h2><p className="muted">بر اساس نوع شناسایی‌شده در Discovery</p></div></div><BarList items={report.deviceTypes}/></section>
    <section className="report-card"><div className="report-heading"><div><h2>توزیع سیستم‌عامل‌ها</h2><p className="muted">کلاینت‌های دارای Agent</p></div></div><BarList items={report.operatingSystems}/></section>
    <section className="report-card"><div className="report-heading"><div><h2>سازندگان و مدل‌های سخت‌افزار</h2><p className="muted">بر اساس اجزای سیستم ثبت‌شده</p></div></div><div className="table-wrap"><table className="table"><thead><tr><th>سازنده</th><th>مدل</th><th>تعداد</th></tr></thead><tbody>{report.hardwareModels.map((x,i)=><tr key={x.name+x.model+i}><td>{x.name}</td><td>{x.model||"—"}</td><td>{number(x.value)}</td></tr>)}</tbody></table></div></section>
    <section className="report-card"><div className="report-heading"><div><h2>نرم‌افزارهای پرکاربرد</h2><p className="muted">تعداد Endpoint و نصب</p></div></div><div className="table-wrap"><table className="table"><thead><tr><th>نرم‌افزار</th><th>سیستم‌ها</th><th>نصب‌ها</th></tr></thead><tbody>{report.popularSoftware.map((x,i)=><tr key={x.name+i}><td>{x.name}</td><td>{number(x.endpoints)}</td><td>{number(x.installs)}</td></tr>)}</tbody></table></div></section>
    <section className="report-card"><div className="report-heading"><div><h2>نرم‌افزارهای قدیمی</h2><p className="muted">نسخه نصب‌شده در برابر نسخه مرجع</p></div></div><div className="table-wrap"><table className="table"><thead><tr><th>نرم‌افزار</th><th>نسخه فعلی</th><th>نسخه مرجع</th><th>سیستم‌ها</th></tr></thead><tbody>{report.outdatedSoftware.map((x,i)=><tr key={x.name+x.version+i}><td>{x.name}</td><td>{x.version||"—"}</td><td>{x.latest_version||"—"}</td><td>{number(x.endpoints)}</td></tr>)}</tbody></table></div></section>
    <section className="report-card"><div className="report-heading"><div><h2>دسترس‌پذیری سرویس‌ها</h2><p className="muted">از Probeهای ثبت‌شده در بازه انتخابی</p></div></div><strong className="report-big">{report.summary.serviceAvailabilityPercent===null?"—":number(report.summary.serviceAvailabilityPercent)+"٪"}</strong><p className="muted">تعداد بررسی: {number(report.summary.serviceChecks)} · میانگین تأخیر: {report.summary.averageLatencyMs===null?"—":number(Math.round(report.summary.averageLatencyMs))+" ms"}</p><div className="report-bars">{availabilityTrend.map(x=><div className="report-bar-row" key={x.day}><div className="report-bar-label"><span>{(granularity==="daily"?date(x.day):x.day)}</span><b>{x.checks?number(Math.round(x.successful/x.checks*100))+"٪":"—"}</b></div><div className="report-bar-track"><span style={{width:`${x.checks?x.successful/x.checks*100:0}%`}}/></div></div>)}</div></section>
    <section className="report-card"><div className="report-heading"><div><h2>تغییرات شبکه و اسکن‌ها</h2><p className="muted">دستگاه‌های کشف‌شده در اسکن‌های روزانه</p></div></div><div className="report-bars">{scanTrend.map(x=><div className="report-bar-row" key={x.day}><div className="report-bar-label"><span>{(granularity==="daily"?date(x.day):x.day)} · {number(x.scans)} اسکن</span><b>{number(x.discovered)}</b></div><div className="report-bar-track"><span style={{width:`${x.discovered/maxTrend*100}%`}}/></div></div>)}</div></section>
   </div>
   <p className="settings-help">گزارش در {date(report.generatedAt)} تولید شده است. داده‌های بدون منبع یا بدون نمونه کافی به‌عنوان صفر یا سالم فرض نمی‌شوند. خروجی PDF از پنجره چاپ مرورگر قابل ذخیره است.</p>
  </>}
 </main>;
}
