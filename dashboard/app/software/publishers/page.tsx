"use client";

import {useCallback,useEffect,useState} from "react";
type Publisher={id:number;publisher_name:string;source:string|null;notes:string|null;enabled:number;updated_at:string};
function dateLabel(value:string){const d=new Date(value);return Number.isFinite(d.getTime())?d.toLocaleString("fa-IR"):"—";}
export default function SoftwarePublishersPage(){
 const [items,setItems]=useState<Publisher[]>([]);
 const [publisherName,setPublisherName]=useState("");
 const [source,setSource]=useState("");
 const [notes,setNotes]=useState("");
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState("");
 const load=useCallback(async()=>{try{const r=await fetch("/api/software/publishers",{cache:"no-store"});const d=await r.json();if(!r.ok)throw new Error(d.error||"دریافت ناشران ناموفق بود");setItems(Array.isArray(d.publishers)?d.publishers:[]);}catch(e){setError(e instanceof Error?e.message:"خطا");}},[]);
 useEffect(()=>{void load();},[load]);
 async function save(e:React.FormEvent){e.preventDefault();setLoading(true);setError("");try{const r=await fetch("/api/software/publishers",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({publisherName,source,notes})});const d=await r.json();if(!r.ok)throw new Error(d.error||"ثبت ناشر ناموفق بود");setPublisherName("");setSource("");setNotes("");await load();}catch(e){setError(e instanceof Error?e.message:"خطا");}finally{setLoading(false);}}
 async function disable(id:number){try{const r=await fetch("/api/software/publishers?id="+id,{method:"DELETE"});if(!r.ok)throw new Error();await load();}catch{setError("غیرفعال‌سازی ناشر ناموفق بود.");}}
 return <main className="page-shell">
  <div className="page-heading"><div><div className="eyebrow">SOFTWARE TRUST CATALOG</div><h1>کاتالوگ ناشران معتبر</h1><p className="muted">فقط ناشرانی که مدیر به این فهرست اضافه می‌کند «تأییدشده» محسوب می‌شوند؛ نام ناشر به‌تنهایی اثبات اصالت امضای دیجیتال نیست.</p></div><a className="refresh" href="/software">بازگشت به موجودی نرم‌افزار</a></div>
  {error&&<p className="range-message">{error}</p>}
  <section className="card"><h2>افزودن ناشر تأییدشده</h2><form onSubmit={save} className="inventory-filters">
   <input required maxLength={120} value={publisherName} onChange={e=>setPublisherName(e.target.value)} placeholder="نام ناشر مطابق Inventory"/>
   <input maxLength={120} value={source} onChange={e=>setSource(e.target.value)} placeholder="منبع تأیید (اختیاری)"/>
   <input maxLength={500} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="یادداشت ممیزی (اختیاری)"/>
   <button className="refresh" disabled={loading}>{loading?"در حال ذخیره…":"ثبت ناشر معتبر"}</button>
  </form></section>
  <section className="card"><h2>ناشران ثبت‌شده ({items.length})</h2><div className="table-wrap"><table className="table"><thead><tr><th>ناشر</th><th>منبع</th><th>یادداشت</th><th>وضعیت</th><th>آخرین تغییر</th><th>عملیات</th></tr></thead><tbody>
   {items.map(item=><tr key={item.id}><td>{item.publisher_name}</td><td>{item.source||"—"}</td><td>{item.notes||"—"}</td><td>{item.enabled?"تأییدشده":"غیرفعال"}</td><td>{dateLabel(item.updated_at)}</td><td>{item.enabled&&<button className="tab" onClick={()=>disable(item.id)}>غیرفعال‌سازی</button>}</td></tr>)}
   {!items.length&&<tr><td colSpan={6} className="muted">هنوز ناشر معتبری ثبت نشده است.</td></tr>}
  </tbody></table></div></section>
 </main>;
}
