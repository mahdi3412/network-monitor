"use client";

import {useCallback,useEffect,useState} from "react";
type Rule={id:number;rule_key:string;name:string;metric:string;operator:string;threshold:number;duration_seconds:number;cooldown_seconds:number;severity:string;enabled:number;scope_json?:string;};
const metrics=[["cpu_percent","مصرف CPU (%)"],["memory_percent","مصرف RAM (%)"],["disk_free_percent","فضای آزاد دیسک (%)"],["agent_offline_seconds","مدت آفلاین بودن (ثانیه)"],["inventory_stale_hours","قدمت Inventory (ساعت)"],["agent_version_outdated","نسخه قدیمی Agent (۱ = قدیمی)"],["latency_ms","Latency (ms)"],["packet_loss_percent","Packet Loss (%)"]];
function scopeLabel(value?:string){
 try{const scope=JSON.parse(value||"{}");const parts=[];if(Array.isArray(scope.agentIds)&&scope.agentIds.length)parts.push("Agent: "+scope.agentIds.length);if(Array.isArray(scope.subnets)&&scope.subnets.length)parts.push("Subnet: "+scope.subnets.join(", "));return parts.join(" · ")||"همه Endpointها";}catch{return "محدوده نامعتبر";}
}
export default function AlertRulesPage(){
 const [rules,setRules]=useState<Rule[]>([]);const [name,setName]=useState("");const [metric,setMetric]=useState("cpu_percent");const [operator,setOperator]=useState(">");const [threshold,setThreshold]=useState("90");const [duration,setDuration]=useState("300");const [cooldown,setCooldown]=useState("300");const [severity,setSeverity]=useState("warning");const [enabled,setEnabled]=useState(true);const [scopeAgentIds,setScopeAgentIds]=useState("");const [scopeSubnets,setScopeSubnets]=useState("");const [editingId,setEditingId]=useState<number|null>(null);const [loading,setLoading]=useState(false);const [error,setError]=useState("");
 const load=useCallback(async()=>{try{const r=await fetch("/api/alert-rules",{cache:"no-store"});const d=await r.json();if(!r.ok)throw new Error(d.error||"دریافت قوانین ناموفق بود");setRules(d.rules||[]);}catch(e){setError(e instanceof Error?e.message:"خطا");}},[]);
 useEffect(()=>{void load();},[load]);
 function edit(rule:Rule){setEditingId(rule.id);setName(rule.name);setMetric(rule.metric);setOperator(rule.operator);setThreshold(String(rule.threshold));setDuration(String(rule.duration_seconds));setCooldown(String(rule.cooldown_seconds||0));setSeverity(rule.severity);setEnabled(Boolean(rule.enabled));try{const scope=JSON.parse(rule.scope_json||"{}");setScopeAgentIds(Array.isArray(scope.agentIds)?scope.agentIds.join(", "):"");setScopeSubnets(Array.isArray(scope.subnets)?scope.subnets.join(", "):"");}catch{setScopeAgentIds("");setScopeSubnets("");}}
 function reset(){setEditingId(null);setName("");setMetric("cpu_percent");setOperator(">");setThreshold("90");setDuration("300");setCooldown("300");setSeverity("warning");setEnabled(true);setScopeAgentIds("");setScopeSubnets("");}
 async function save(e:React.FormEvent){e.preventDefault();setLoading(true);setError("");try{const payload={id:editingId,name,metric,operator,threshold:Number(threshold),durationSeconds:Number(duration),cooldownSeconds:Number(cooldown),severity,enabled,scope:{agentIds:scopeAgentIds.split(/[ ,;]+/).filter(Boolean),subnets:scopeSubnets.split(/[ ,;]+/).filter(Boolean)}};const r=await fetch("/api/alert-rules",{method:editingId?"PATCH":"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});const d=await r.json();if(!r.ok)throw new Error(d.error||"ذخیره قانون ناموفق بود");reset();await load();}catch(e){setError(e instanceof Error?e.message:"خطا");}finally{setLoading(false);}}
 async function disable(id:number){try{const r=await fetch("/api/alert-rules?id="+id,{method:"DELETE"});if(!r.ok)throw new Error();await load();}catch{setError("غیرفعال‌سازی قانون ناموفق بود.");}}
 return <main className="page-shell">
  <div className="page-heading"><div><div className="eyebrow">ALERT MANAGEMENT</div><h1>قوانین هشدار</h1><p className="muted">تعریف آستانه، مدت تداوم، Cooldown و محدوده اجرا بر اساس Agent ID یا Subnet IPv4. برای هشدار نسخه قدیمی، حداقل نسخه از MIN_SUPPORTED_AGENT_VERSION خوانده می‌شود (پیش‌فرض 2.2.5).</p></div></div>
  {error&&<p className="range-message">{error}</p>}
  <section className="card"><h2>{editingId?"ویرایش قانون":"ایجاد قانون جدید"}</h2><form onSubmit={save} className="inventory-filters">
   <input required value={name} onChange={e=>setName(e.target.value)} placeholder="نام قانون"/>
   <select value={metric} onChange={e=>{setMetric(e.target.value);if(e.target.value==="agent_version_outdated")setThreshold("1");else if(e.target.value==="latency_ms")setThreshold("250");else if(e.target.value==="packet_loss_percent")setThreshold("5");else if(metric==="agent_version_outdated"||metric==="latency_ms"||metric==="packet_loss_percent")setThreshold("90");}}>{metrics.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>
   <select value={operator} onChange={e=>setOperator(e.target.value)}><option value=">">بیشتر از</option><option value=">=">حداقل</option><option value="<">کمتر از</option><option value="<=">حداکثر</option><option value="=">برابر</option></select>
   <input required type="number" min="0" max={metric==="agent_offline_seconds"?"604800":metric==="inventory_stale_hours"?"8760":"100"} step={metric==="agent_offline_seconds"||metric==="inventory_stale_hours"?"1":"0.1"} value={threshold} onChange={e=>setThreshold(e.target.value)} aria-label="آستانه"/>
   <input required type="number" min="0" max="86400" value={duration} onChange={e=>setDuration(e.target.value)} placeholder="مدت تداوم (ثانیه)"/>
   <input required type="number" min="0" max="86400" value={cooldown} onChange={e=>setCooldown(e.target.value)} placeholder="Cooldown (ثانیه)"/>
   <select value={severity} onChange={e=>setSeverity(e.target.value)}><option value="info">اطلاعات</option><option value="warning">هشدار</option><option value="critical">بحرانی</option></select>
   <input value={scopeAgentIds} onChange={e=>setScopeAgentIds(e.target.value)} placeholder="Agent IDها (اختیاری، جداشده با کاما)"/>
   <input value={scopeSubnets} onChange={e=>setScopeSubnets(e.target.value)} placeholder="Subnetهای IPv4 مثل 192.168.1.0/24 (اختیاری)"/>
   <label><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> فعال</label>
   <button className="refresh" disabled={loading}>{loading?"در حال ذخیره…":editingId?"ذخیره تغییرات":"افزودن قانون"}</button>
   {editingId&&<button type="button" className="tab" onClick={reset}>انصراف</button>}
  </form></section>
  <section className="card"><h2>قوانین تعریف‌شده ({rules.length})</h2><div className="table-wrap"><table className="table"><thead><tr><th>نام</th><th>شاخص</th><th>شرط</th><th>مدت</th><th>Cooldown</th><th>شدت</th><th>محدوده</th><th>وضعیت</th><th>عملیات</th></tr></thead><tbody>
   {rules.map(r=><tr key={r.id}><td>{r.name}</td><td>{metrics.find(x=>x[0]===r.metric)?.[1]||r.metric}</td><td>{r.operator} {r.threshold}</td><td>{r.duration_seconds} ثانیه</td><td>{r.cooldown_seconds||0} ثانیه</td><td>{r.severity}</td><td>{scopeLabel(r.scope_json)}</td><td>{r.enabled?"فعال":"غیرفعال"}</td><td><div className="filters"><button className="tab" onClick={()=>edit(r)}>ویرایش</button>{r.enabled&&<button className="tab" onClick={()=>disable(r.id)}>غیرفعال‌سازی</button>}</div></td></tr>)}
   {!rules.length&&<tr><td colSpan={9} className="muted">هنوز قانونی تعریف نشده است.</td></tr>}
  </tbody></table></div></section>
 </main>;
}
