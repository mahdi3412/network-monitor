"use client";

import { useEffect,useState,type FormEvent } from "react";

export default function AccountPage(){
  const [required,setRequired]=useState(false);
  useEffect(()=>{setRequired(new URLSearchParams(window.location.search).get("changePassword")==="1");},[]);
  const [currentPassword,setCurrentPassword]=useState("");
  const [newPassword,setNewPassword]=useState("");
  const [repeatPassword,setRepeatPassword]=useState("");
  const [message,setMessage]=useState("");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  async function submit(event:FormEvent){
    event.preventDefault();setError("");setMessage("");
    if(newPassword!==repeatPassword){setError("تکرار رمز جدید یکسان نیست.");return;}
    setBusy(true);
    try{
      const response=await fetch("/api/auth/change-password",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({currentPassword,newPassword})});
      const data=await response.json();if(!response.ok)throw new Error(data.error||"تغییر رمز ناموفق بود.");
      setCurrentPassword("");setNewPassword("");setRepeatPassword("");setMessage("رمز عبور با موفقیت تغییر کرد.");
    }catch(e){setError(e instanceof Error?e.message:"خطا");}
    finally{setBusy(false);}
  }
  return <main className="page-shell"><div className="page-heading"><div><div className="eyebrow">MY ACCOUNT / SECURITY</div><h1>حساب کاربری و امنیت</h1><p className="muted">رمز عبور حساب خود را مدیریت کنید.</p></div></div>{required&&<p className="range-message">برای ادامه کار باید رمز اولیه را تغییر دهید.</p>}<section className="report-card"><h2>تغییر رمز عبور</h2><form className="account-password-form" onSubmit={submit}><label>رمز فعلی<input type="password" autoComplete="current-password" value={currentPassword} onChange={e=>setCurrentPassword(e.target.value)} required/></label><label>رمز جدید<input type="password" autoComplete="new-password" minLength={14} maxLength={256} value={newPassword} onChange={e=>setNewPassword(e.target.value)} required/></label><label>تکرار رمز جدید<input type="password" autoComplete="new-password" minLength={14} maxLength={256} value={repeatPassword} onChange={e=>setRepeatPassword(e.target.value)} required/></label><button disabled={busy}>ذخیره رمز جدید</button></form>{message&&<p className="success-message">{message}</p>}{error&&<p className="range-message">{error}</p>}</section></main>;
}
