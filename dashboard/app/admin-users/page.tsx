"use client";

import { useCallback,useEffect,useState,type FormEvent } from "react";

type User={id:number;username:string;display_name:string;role:"admin"|"operator"|"viewer";is_active:number;must_change_password:number;created_at:string;last_login_at:string|null};
const roleLabel=(role:string)=>role==="admin"?"مدیر":role==="operator"?"اپراتور":"فقط‌خواندنی";
export default function AdminUsersPage(){
  const [users,setUsers]=useState<User[]>([]);
  const [username,setUsername]=useState("");const [displayName,setDisplayName]=useState("");const [password,setPassword]=useState("");const [role,setRole]=useState("viewer");
  const [busy,setBusy]=useState(false);const [message,setMessage]=useState("");const [error,setError]=useState("");
  const load=useCallback(async()=>{try{const r=await fetch("/api/admin-users",{cache:"no-store"});const d=await r.json();if(!r.ok)throw new Error(d.error||"خواندن کاربران ناموفق بود.");setUsers(Array.isArray(d.users)?d.users:[]);}catch(e){setError(e instanceof Error?e.message:"خطا");}},[]);
  useEffect(()=>{void load();},[load]);
  async function create(event:FormEvent){
    event.preventDefault();setBusy(true);setError("");setMessage("");
    try{const r=await fetch("/api/admin-users",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,displayName:displayName||username,password,role})});const d=await r.json();if(!r.ok)throw new Error(d.error||"ایجاد کاربر ناموفق بود.");setMessage("کاربر ایجاد شد. رمز اولیه را از مسیر امن به کاربر تحویل دهید.");setUsername("");setDisplayName("");setPassword("");await load();}
    catch(e){setError(e instanceof Error?e.message:"خطا");}finally{setBusy(false);}
  }
  async function update(user:User,patch:Record<string,unknown>){
    setBusy(true);setError("");setMessage("");
    try{const r=await fetch("/api/admin-users/"+user.id,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(patch)});const d=await r.json();if(!r.ok)throw new Error(d.error||"به‌روزرسانی ناموفق بود.");await load();setMessage("اطلاعات کاربر به‌روزرسانی شد.");}
    catch(e){setError(e instanceof Error?e.message:"خطا");}finally{setBusy(false);}
  }
  async function reset(user:User){
    const next=window.prompt("رمز عبور جدید (حداقل ۱۴ نویسه):","");
    if(!next)return;
    setBusy(true);setError("");setMessage("");
    try{const r=await fetch("/api/admin-users/"+user.id+"/reset-password",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:next})});const d=await r.json();if(!r.ok)throw new Error(d.error||"بازنشانی رمز ناموفق بود.");setMessage("رمز عبور بازنشانی شد و کاربر باید رمز جدید را در ورود بعدی تغییر دهد.");await load();}
    catch(e){setError(e instanceof Error?e.message:"خطا");}finally{setBusy(false);}
  }
  return <main className="page-shell"><div className="page-heading"><div><div className="eyebrow">ADMINISTRATION / ACCESS CONTROL</div><h1>مدیریت کاربران و نقش‌ها</h1><p className="muted">حساب‌های دیتابیسی با رمز scrypt و نشست امضاشده؛ حساب‌های محیطی فعلی همچنان برای bootstrap پشتیبانی می‌شوند.</p></div></div>
    <section className="report-card"><h2>ایجاد حساب کاربری</h2><form className="admin-user-form" onSubmit={create}><label>نام کاربری<input value={username} onChange={e=>setUsername(e.target.value)} required minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+"/></label><label>نام نمایشی<input value={displayName} onChange={e=>setDisplayName(e.target.value)} maxLength={120}/></label><label>رمز اولیه<input type="password" value={password} onChange={e=>setPassword(e.target.value)} required minLength={14} maxLength={256}/></label><label>نقش<select value={role} onChange={e=>setRole(e.target.value)}><option value="viewer">فقط‌خواندنی</option><option value="operator">اپراتور</option><option value="admin">مدیر</option></select></label><button disabled={busy}>ایجاد کاربر</button></form>{message&&<p className="success-message">{message}</p>}{error&&<p className="range-message">{error}</p>}</section>
    <section className="report-card"><h2>حساب‌های ثبت‌شده ({users.length})</h2><div className="table-wrap"><table className="table"><thead><tr><th>نام کاربری</th><th>نام نمایشی</th><th>نقش</th><th>وضعیت</th><th>آخرین ورود</th><th>عملیات</th></tr></thead><tbody>{users.map(user=><tr key={user.id}><td><strong>{user.username}</strong></td><td>{user.display_name}</td><td><select value={user.role} disabled={busy} onChange={e=>void update(user,{role:e.target.value})}><option value="viewer">فقط‌خواندنی</option><option value="operator">اپراتور</option><option value="admin">مدیر</option></select></td><td>{user.is_active?"فعال":"غیرفعال"}{user.must_change_password?" · تغییر رمز لازم":" "}</td><td>{user.last_login_at?new Date(user.last_login_at).toLocaleString("fa-IR"):"هنوز وارد نشده"}</td><td><div className="admin-user-actions"><button disabled={busy} onClick={()=>void update(user,{isActive:!Boolean(user.is_active)})}>{user.is_active?"غیرفعال‌سازی":"فعال‌سازی"}</button><button disabled={busy} onClick={()=>void reset(user)}>بازنشانی رمز</button></div></td></tr>)}</tbody></table></div></section>
  </main>;
}
