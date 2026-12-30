"use client";

import { useState,type FormEvent } from "react";
import { useRouter } from "next/navigation";

export default function LoginPage(){
  const router=useRouter();
  const [username,setUsername]=useState("");
  const [password,setPassword]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  async function submit(event:FormEvent){
    event.preventDefault();setBusy(true);setError("");
    try{
      const response=await fetch("/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password})});
      const data=await response.json();if(!response.ok)throw new Error(data.error||"ورود ناموفق بود.");
      router.replace(data.user?.mustChangePassword?"/admin-users?password-reset-required=1":"/");
      router.refresh();
    }catch(e){setError(e instanceof Error?e.message:"ورود ناموفق بود.");}
    finally{setBusy(false);}
  }
  return <main className="login-shell"><section className="login-card"><div className="app-brand-mark">N</div><div className="eyebrow">NETWORK MONITOR / SECURE ACCESS</div><h1>ورود به مرکز عملیات شبکه</h1><p className="muted">با حساب مدیریتی سازمان وارد شوید.</p><form onSubmit={submit}><label>نام کاربری<input autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} required maxLength={128}/></label><label>رمز عبور<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required maxLength={1024}/></label>{error&&<p className="range-message">{error}</p>}<button type="submit" disabled={busy}>{busy?"در حال ورود…":"ورود امن"}</button></form><p className="muted login-footnote">برای ورود با حساب دیتابیسی، مدیر سامانه باید ADMIN_SESSION_SECRET را در تنظیمات محیطی سرور تعریف کرده باشد.</p></section></main>;
}
