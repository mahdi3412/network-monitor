"use client";

import {useEffect,useState,type FormEvent} from "react";

export default function AccountPage(){
 const [required,setRequired]=useState(false);
 useEffect(()=>{setRequired(new URLSearchParams(window.location.search).get("changePassword")==="1");},[]);
 const [currentPassword,setCurrentPassword]=useState("");
 const [newPassword,setNewPassword]=useState("");
 const [repeatPassword,setRepeatPassword]=useState("");
 const [message,setMessage]=useState("");
 const [error,setError]=useState("");
 const [busy,setBusy]=useState(false);
 const [mfaEnabled,setMfaEnabled]=useState(false);
 const [mfaSecret,setMfaSecret]=useState("");
 const [mfaUri,setMfaUri]=useState("");
 const [mfaCode,setMfaCode]=useState("");
 const [mfaPassword,setMfaPassword]=useState("");
 const [recoveryCodes,setRecoveryCodes]=useState<string[]>([]);
 const [mfaMessage,setMfaMessage]=useState("");
 const [mfaError,setMfaError]=useState("");
 const [mfaBusy,setMfaBusy]=useState(false);
 useEffect(()=>{fetch("/api/auth/mfa",{cache:"no-store"}).then(r=>r.ok?r.json():null).then(d=>{if(d)setMfaEnabled(Boolean(d.enabled));}).catch(()=>{});},[]);
 async function submit(event:FormEvent){
  event.preventDefault();setError("");setMessage("");
  if(newPassword!==repeatPassword){setError("تکرار رمز جدید یکسان نیست.");return;}
  setBusy(true);
  try{const response=await fetch("/api/auth/change-password",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({currentPassword,newPassword})});const data=await response.json();if(!response.ok)throw new Error(data.error||"تغییر رمز ناموفق بود.");setCurrentPassword("");setNewPassword("");setRepeatPassword("");setMessage("رمز عبور با موفقیت تغییر کرد.");}
  catch(e){setError(e instanceof Error?e.message:"خطا");}finally{setBusy(false);}
 }
 async function startMfa(){
  setMfaError("");setMfaMessage("");setMfaBusy(true);
  try{const response=await fetch("/api/auth/mfa",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:mfaPassword})});const data=await response.json();if(!response.ok)throw new Error(data.error||"آماده‌سازی MFA ناموفق بود.");setMfaSecret(data.secret);setMfaUri(data.otpauthUri||"");setMfaMessage("این کلید را در برنامه احراز هویت اضافه کنید؛ سپس کد شش‌رقمی را وارد کنید.");}
  catch(e){setMfaError(e instanceof Error?e.message:"خطا");}finally{setMfaBusy(false);}
 }
 async function updateMfa(action:"enable"|"disable"){
  setMfaError("");setMfaMessage("");setMfaBusy(true);
  try{const response=await fetch("/api/auth/mfa",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,code:mfaCode,password:mfaPassword})});const data=await response.json();if(!response.ok)throw new Error(data.error||"تغییر MFA ناموفق بود.");setMfaEnabled(action==="enable");setMfaSecret("");setMfaUri("");setMfaCode("");if(action==="enable")setRecoveryCodes(data.recoveryCodes||[]);setMfaMessage(action==="enable"?"MFA فعال شد. کدهای بازیابی را ذخیره کنید و برای اعمال کامل تنظیمات دوباره وارد شوید.":"MFA غیرفعال شد؛ برای اعمال کامل تنظیمات دوباره وارد شوید.");}
  catch(e){setMfaError(e instanceof Error?e.message:"خطا");}finally{setMfaBusy(false);}
 }
 return <main className="page-shell"><div className="page-heading"><div><div className="eyebrow">MY ACCOUNT / SECURITY</div><h1>حساب کاربری و امنیت</h1><p className="muted">رمز عبور و احراز هویت دومرحله‌ای را مدیریت کنید.</p></div></div>{required&&<p className="range-message">برای ادامه کار باید رمز اولیه را تغییر دهید.</p>}<section className="report-card"><h2>تغییر رمز عبور</h2><form className="account-password-form" onSubmit={submit}><label>رمز فعلی<input type="password" autoComplete="current-password" value={currentPassword} onChange={e=>setCurrentPassword(e.target.value)} required/></label><label>رمز جدید<input type="password" autoComplete="new-password" minLength={14} maxLength={256} value={newPassword} onChange={e=>setNewPassword(e.target.value)} required/></label><label>تکرار رمز جدید<input type="password" autoComplete="new-password" minLength={14} maxLength={256} value={repeatPassword} onChange={e=>setRepeatPassword(e.target.value)} required/></label><button disabled={busy}>ذخیره رمز جدید</button></form>{message&&<p className="success-message">{message}</p>}{error&&<p className="range-message">{error}</p>}</section><section className="report-card"><h2>احراز هویت دومرحله‌ای (TOTP)</h2><p className="muted">{mfaEnabled?"احراز هویت دومرحله‌ای برای این حساب فعال است.":"برای محافظت بیشتر، ورود با برنامه احراز هویت را فعال کنید."}</p>{!mfaEnabled&&<><label>رمز عبور فعلی<input type="password" autoComplete="current-password" value={mfaPassword} onChange={e=>setMfaPassword(e.target.value)}/></label><button type="button" disabled={mfaBusy||!mfaPassword} onClick={startMfa}>آماده‌سازی MFA</button>{mfaSecret&&<div className="report-card"><p>کلید محرمانه را در برنامه Authenticator اضافه کنید:</p><code>{mfaSecret}</code><p className="muted">URI کامل برای افزودن دستی:</p><code>{mfaUri}</code><label>کد شش‌رقمی<input inputMode="numeric" autoComplete="one-time-code" value={mfaCode} onChange={e=>setMfaCode(e.target.value)} maxLength={6}/></label><button type="button" disabled={mfaBusy||mfaCode.length!==6} onClick={()=>updateMfa("enable")}>تأیید و فعال‌سازی</button></div>}</>}{mfaEnabled&&<><label>رمز عبور فعلی<input type="password" autoComplete="current-password" value={mfaPassword} onChange={e=>setMfaPassword(e.target.value)}/></label><label>کد برنامه احراز هویت یا بازیابی<input value={mfaCode} onChange={e=>setMfaCode(e.target.value)} maxLength={32}/></label><button type="button" disabled={mfaBusy||!mfaPassword||!mfaCode} onClick={()=>updateMfa("disable")}>غیرفعال‌سازی MFA</button></>}{mfaMessage&&<p className="success-message">{mfaMessage}</p>}{mfaError&&<p className="range-message">{mfaError}</p>}{recoveryCodes.length>0&&<div className="report-card"><h3>کدهای بازیابی — فقط همین بار نمایش داده می‌شوند</h3><ul>{recoveryCodes.map(code=><li key={code}><code>{code}</code></li>)}</ul><p className="muted">هر کد فقط یک بار قابل استفاده است. آن‌ها را در محل امن نگهداری کنید.</p></div>}</section></main>;
}
