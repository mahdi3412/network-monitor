"use client";

import {useState,type FormEvent} from "react";
import {useRouter} from "next/navigation";

export default function LoginPage(){
 const router=useRouter();
 const [username,setUsername]=useState("");
 const [password,setPassword]=useState("");
 const [mfaCode,setMfaCode]=useState("");
 const [mfaRequired,setMfaRequired]=useState(false);
 const [error,setError]=useState("");
 const [busy,setBusy]=useState(false);
 async function submit(event:FormEvent){
  event.preventDefault();setBusy(true);setError("");
  try{
   const response=mfaRequired
    ?await fetch("/api/auth/mfa/verify",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code:mfaCode})})
    :await fetch("/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password})});
   const data=await response.json();if(!response.ok)throw new Error(data.error||"ورود ناموفق بود.");
   if(data.mfaRequired){setMfaRequired(true);setPassword("");return;}
   router.replace(data.user?.mustChangePassword?"/account?changePassword=1":"/");router.refresh();
  }catch(e){setError(e instanceof Error?e.message:"ورود ناموفق بود.");}
  finally{setBusy(false);}
 }
 return <main className="login-shell"><section className="login-card"><div className="app-brand-mark">N</div><div className="eyebrow">NETWORK MONITOR / SECURE ACCESS</div><h1>ورود به مرکز عملیات شبکه</h1><p className="muted">{mfaRequired?"کد برنامه احراز هویت یا یکی از کدهای بازیابی را وارد کنید.":"با حساب مدیریتی سازمان وارد شوید."}</p><form onSubmit={submit}>{!mfaRequired?<><label>نام کاربری<input autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} required maxLength={128}/></label><label>رمز عبور<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required maxLength={1024}/></label></>:<label>کد دومرحله‌ای یا کد بازیابی<input autoComplete="one-time-code" inputMode="text" value={mfaCode} onChange={e=>setMfaCode(e.target.value)} required maxLength={32} autoFocus/></label>}{error&&<p className="range-message">{error}</p>}<button type="submit" disabled={busy}>{busy?"در حال بررسی…":mfaRequired?"تأیید و ورود":"ورود امن"}</button>{mfaRequired&&<button type="button" className="secondary-button" disabled={busy} onClick={()=>{setMfaRequired(false);setMfaCode("");setError("");}}>بازگشت به ورود</button>}</form><p className="muted login-footnote">برای حساب دیتابیسی، ADMIN_SESSION_SECRET و تنظیمات Redis باید فعال باشند. برای MFA نیز ADMIN_MFA_ENCRYPTION_KEY لازم است.</p></section></main>;
}
