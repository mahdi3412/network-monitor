"use client";
import {useCallback,useEffect,useState} from "react";
type Entry={id:number;name:string;publisher:string;latest_version:string;notes:string|null;updated_at:string};
function dateLabel(v:string){const d=new Date(v);return Number.isFinite(d.getTime())?d.toLocaleString("fa-IR"):"—";}
export default function SoftwareCatalogPage(){
 const [items,setItems]=useState<Entry[]>([]);const [name,setName]=useState("");const [publisher,setPublisher]=useState("");const [version,setVersion]=useState("");const [notes,setNotes]=useState("");const [loading,setLoading]=useState(false);const [error,setError]=useState("");const [message,setMessage]=useState("");
 const load=useCallback(async()=>{try{const r=await fetch("/api/software/catalog",{cache:"no-store"});const d=await r.json();if(!r.ok)throw new Error(d.error||"دریافت کاتالوگ ناموفق بود");setItems(d.catalog||[]);}catch(e){setError(e instanceof Error?e.message:"خطا");}},[]);
 useEffect(()=>{void load();},[load]);
 async function save(e:React.FormEvent){e.preventDefault();setLoading(true);setError("");setMessage("");try{const r=await fetch("/api/software/catalog",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name,publisher,latestVersion:version,notes})});const d=await r.json();if(!r.ok)throw new Error(d.error||"ذخیره ناموفق بود");setMessage("کاتالوگ ذخیره شد؛ "+d.updatedInstallations+" نصب موجود بازبینی شد.");setName("");setPublisher("");setVersion("");setNotes("");await load();}catch(e){setError(e instanceof Error?e.message:"خطا");}finally{setLoading(false);}}
 async function remove(id:number){try{const r=await fetch("/api/software/catalog?id="+id,{method:"DELETE"});if(!r.ok)throw new Error();await load();}catch{setError("حذف کاتالوگ ناموفق بود.");}}
 return <main className="page-shell">
  <div className="page-heading"><div><div className="eyebrow">SOFTWARE COMPLIANCE</div><h1>کاتالوگ نسخه نرم‌افزار</h1><p className="muted">نسخه آخرین انتشار را برای نام و ناشر دقیق ثبت کنید تا نصب‌های قدیمی مشخص شوند. مقایسه فقط برای نسخه‌های عددی قابل‌تحلیل انجام می‌شود.</p></div><a className="refresh" href="/software">بازگشت به موجودی نرم‌افزار</a></div>
  {error&&<p className="range-message">{error}</p>}{message&&<p className="muted">{message}</p>}
  <section className="card"><h2>ثبت یا به‌روزرسانی نسخه مرجع</h2><form onSubmit={save} className="inventory-filters">
   <input required value={name} onChange={e=>setName(e.target.value)} placeholder="نام دقیق نرم‌افزار"/>
   <input value={publisher} onChange={e=>setPublisher(e.target.value)} placeholder="ناشر دقیق (اختیاری)"/>
   <input required value={version} onChange={e=>setVersion(e.target.value)} placeholder="آخرین نسخه، مانند 4.2.1"/>
   <input value={notes} onChange={e=>setNotes(e.target.value)} placeholder="یادداشت یا منبع نسخه"/>
   <button className="refresh" disabled={loading}>{loading?"در حال ذخیره…":"ذخیره نسخه مرجع"}</button>
  </form></section>
  <section className="card"><h2>نسخه‌های مرجع ({items.length})</h2><div className="table-wrap"><table className="table"><thead><tr><th>نرم‌افزار</th><th>ناشر</th><th>آخرین نسخه</th><th>یادداشت</th><th>به‌روزرسانی</th><th>عملیات</th></tr></thead><tbody>
   {items.map(x=><tr key={x.id}><td>{x.name}</td><td>{x.publisher||"—"}</td><td>{x.latest_version}</td><td>{x.notes||"—"}</td><td>{dateLabel(x.updated_at)}</td><td><button className="tab" onClick={()=>remove(x.id)}>حذف</button></td></tr>)}
   {!items.length&&<tr><td colSpan={6} className="muted">کاتالوگی ثبت نشده است.</td></tr>}
  </tbody></table></div></section>
 </main>;
}
