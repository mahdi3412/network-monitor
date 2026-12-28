"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Range = { subnet: string; hosts: number; source: string };
type Plan = { enabled: boolean; profile: string; totalHosts: number; ranges: Range[]; skipped: Array<{subnet:string;reason:string}> };
type Progress = { phase: string; currentRange: string | null; completedRanges: number; totalRanges: number; scannedHosts: number; totalHosts: number; discoveredHosts: number; errors: number; percent: number };
type Run = { id: number; started_at: string; finished_at: string | null; status: string; scanned_ranges: number; discovered_hosts: number; skipped_ranges: number; error?: string | null };
type ScanData = { scanning: boolean; progress: Progress; plan: Plan | null; recentRuns: Run[] };
type Enumeration = {
  generatedAt: string; interfaces: Array<{name:string;address:string;family:string;mac:string;cidr:string|null}>;
  ipv4: {onLink:string[];routed:string[];defaultGateways:string[]};
  ipv6: {interfaces:Array<any>;neighbors:Array<{ip:string;mac:string;state:string;interfaceName:string}>};
  lldp: {available:boolean;neighbors:Array<{interfaceName:string;systemName:string;portId:string;chassisId:string}>};
  dhcp: {status:string;leases:Array<{ip:string;mac:string;hostname:string;state:string;expiresAt:string}>};
  limitations: string[];
};
type Changes = { currentRun:any; previousRun:any; newDevices:any[]; disappearedDevices:any[]; changedDevices:any[]; note?:string|null };
type Settings = { profile:"passive"|"light"|"full"; enabled:boolean; maxHostsPerRange:number; maxTotalHosts:number; parallelPings:number; batchDelayMs:number; includeRouted:boolean; maxMinutes:number; intervalSeconds:number };

const defaults: Settings = { profile:"light",enabled:false,maxHostsPerRange:1022,maxTotalHosts:4096,parallelPings:8,batchDelayMs:250,includeRouted:false,maxMinutes:20,intervalSeconds:900 };
function dateLabel(value?:string|null) { if(!value)return "—"; const date=new Date(value); return Number.isFinite(date.getTime())?date.toLocaleString("fa-IR"):"—"; }
function runLabel(status:string) { return status==="success"?"موفق":status==="partial"?"ناقص":status==="running"?"در حال اجرا":status==="cancelled"?"لغوشده":status==="error"?"خطا":status; }

export default function ScanPage() {
  const [scan,setScan]=useState<ScanData|null>(null);
  const [enumeration,setEnumeration]=useState<Enumeration|null>(null);
  const [changes,setChanges]=useState<Changes|null>(null);
  const [settings,setSettings]=useState<Settings>(defaults);
  const [subnet,setSubnet]=useState("all");
  const [ip,setIp]=useState("");
  const [busy,setBusy]=useState(false);
  const [saving,setSaving]=useState(false);
  const [message,setMessage]=useState("");
  const [loading,setLoading]=useState(true);

  const load=useCallback(async()=>{
    try{
      const [scanRes,enumRes,changeRes,settingsRes]=await Promise.all([
        fetch("/api/network-scan",{cache:"no-store"}),
        fetch("/api/network-enumeration",{cache:"no-store"}),
        fetch("/api/network-scan/changes",{cache:"no-store"}),
        fetch("/api/scan-settings",{cache:"no-store"})
      ]);
      if(scanRes.ok)setScan(await scanRes.json());
      if(enumRes.ok)setEnumeration(await enumRes.json());
      if(changeRes.ok)setChanges(await changeRes.json());
      if(settingsRes.ok){const data=await settingsRes.json();if(data.ok)setSettings({...defaults,...data.settings});}
    }catch{setMessage("برخی اطلاعات اسکن قابل دریافت نیستند.");}
    finally{setLoading(false);}
  },[]);

  useEffect(()=>{void load();const timer=setInterval(()=>void load(),3000);return()=>clearInterval(timer);},[load]);

  const methods=useMemo(()=>{
    if(settings.profile==="passive")return ["جدول ARP و IPv6 Neighbor Cache","Reverse DNS از داده‌های موجود","DHCP Lease فقط با سرور مجاز","بدون ارسال بسته به میزبان‌ها"];
    if(settings.profile==="full")return ["همه روش‌های Light","TCP Connect برای میزبان‌های بدون پاسخ ICMP/ARP","کشف منتخب سرویس‌ها و پورت‌ها","SNMP اختیاری در صورت تنظیم Community","mDNS و SSDP با یک درخواست محدود در هر اجرا","DHCP Lease فقط با سرور و دسترسی مجاز"];
    return ["ARP و ICMP با نرخ کنترل‌شده","Reverse DNS و NetBIOS در صورت نیاز","mDNS و SSDP با یک درخواست محدود در هر اجرا","DHCP Lease در صورت تنظیم مجاز","بدون اسکن گسترده پورت"];
  },[settings.profile]);

  async function saveProfile(){
    setSaving(true);setMessage("");
    try{
      const response=await fetch("/api/scan-settings",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({settings})});
      const data=await response.json();
      if(!response.ok||!data.ok)throw new Error(data.error||"save failed");
      setSettings({...defaults,...data.settings});setMessage("پروفایل ذخیره شد؛ اسکن بعدی با تنظیمات جدید اجرا می‌شود.");
    }catch{setMessage("ذخیره پروفایل ناموفق بود.");}
    finally{setSaving(false);}
  }

  async function startScan(){
    if(busy||scan?.scanning)return;
    setBusy(true);setMessage("");
    try{
      const body=ip.trim()?{ip:ip.trim()}:subnet!=="all"?{subnet}:{scope:"all"};
      const response=await fetch("/api/network-scan",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),cache:"no-store"});
      const data=await response.json();
      if(!response.ok||!data.ok)throw new Error(data.error||"scan failed");
      setMessage(data.alreadyRunning?"اسکن دیگری در حال اجراست.":data.found===false?"برای این IP شواهد پاسخ‌گویی پیدا نشد.":"درخواست اسکن ثبت شد.");
      if(ip.trim())setIp("");
      await load();
    }catch(error){setMessage(error instanceof Error?error.message:"شروع اسکن ناموفق بود.");}
    finally{setBusy(false);}
  }

  async function cancelScan(){
    try{const response=await fetch("/api/network-scan",{method:"DELETE",cache:"no-store"});const data=await response.json();setMessage(data.requested?"درخواست توقف ثبت شد.":"اسکن فعالی وجود ندارد.");await load();}
    catch{setMessage("ارسال درخواست توقف ناموفق بود.");}
  }

  const plan=scan?.plan;
  const progress=scan?.progress;
  const totalDiscovered=scan?.recentRuns?.[0]?.discovered_hosts||0;

  return (
    <main className="page-shell scan-engine-page">
      <div className="page-heading">
        <div><div className="eyebrow">DISCOVERY ENGINE</div><h1>موتور اسکن شبکه</h1><p className="muted">کشف چندمرحله‌ای، محدوده مجاز، کنترل نرخ، مقایسه تغییرات و بررسی مجدد دستگاه یا Subnet.</p></div>
        <button className="refresh" onClick={()=>{setLoading(true);void load();}} disabled={loading}>به‌روزرسانی</button>
      </div>

      <div className="scan-engine-stats">
        <div className="card"><span className="muted">میزبان بالقوه در Preview</span><strong>{(plan?.totalHosts||0).toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">دستگاه در آخرین اجرا</span><strong>{totalDiscovered.toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">Subnet مجاز</span><strong>{(plan?.ranges.length||0).toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">وضعیت موتور</span><strong>{scan?.scanning?"در حال اجرا":"آماده"}</strong></div>
      </div>

      <section className="scan-engine-card">
        <div className="scan-engine-heading"><div><h2>پروفایل کشف</h2><p className="muted">پروفایل Full فقط روی محدوده‌هایی اجرا می‌شود که در Preview مجاز و برنامه‌ریزی شده‌اند.</p></div><span className="settings-state">{settings.profile.toUpperCase()}</span></div>
        <div className="scan-profile-select">
          <label><span>پروفایل اسکن</span><select value={settings.profile} onChange={(event)=>setSettings(current=>({...current,profile:event.target.value as Settings["profile"]}))}>
            <option value="passive">Passive — کم‌خطر و بدون پروب فعال</option>
            <option value="light">Light — کشف کنترل‌شده (پیش‌فرض)</option>
            <option value="full">Full — TCP Connect و سرویس‌های منتخب</option>
          </select></label>
          <button className="refresh" onClick={saveProfile} disabled={saving}>{saving?"در حال ذخیره…":"ذخیره پروفایل"}</button>
        </div>
        <div className="scan-method-list">{methods.map((item)=> <span key={item}><i/> {item}</span>)}</div>
        <p className="settings-help">DHCP Lease فقط پس از اتصال مجاز به DHCP Server قابل جمع‌آوری است. LLDP و CDP فقط در صورت پشتیبانی ابزار سیستم‌عامل (Windows NetAdapter یا lldpd/lldpcli در Linux) در دسترس‌اند. IPv6 فعلاً از Neighbor Cache خوانده می‌شود و اسکن فعال Prefix انجام نمی‌شود.</p>
      </section>

      <section className="scan-engine-card">
        <div className="scan-engine-heading"><div><h2>محدودیت‌ها و زمان‌بندی اسکن</h2><p className="muted">کنترل نرخ، سقف درخواست‌ها و محدوده اسکن؛ مقادیر نهایی در سرور نیز محدودسازی می‌شوند.</p></div></div>
        <div className="scan-advanced-grid">
          <label><span>حداکثر میزبان در هر Subnet</span><input type="number" min={2} max={8190} value={settings.maxHostsPerRange} onChange={(event)=>setSettings(current=>({...current,maxHostsPerRange:Number(event.target.value)}))}/></label>
          <label><span>حداکثر کل IP در هر اجرا</span><input type="number" min={2} max={65534} value={settings.maxTotalHosts} onChange={(event)=>setSettings(current=>({...current,maxTotalHosts:Number(event.target.value)}))}/></label>
          <label><span>درخواست هم‌زمان</span><input type="number" min={1} max={64} value={settings.parallelPings} onChange={(event)=>setSettings(current=>({...current,parallelPings:Number(event.target.value)}))}/></label>
          <label><span>مکث بین دسته‌ها (میلی‌ثانیه)</span><input type="number" min={0} max={5000} step={50} value={settings.batchDelayMs} onChange={(event)=>setSettings(current=>({...current,batchDelayMs:Number(event.target.value)}))}/></label>
          <label><span>سقف زمان هر اجرا (دقیقه)</span><input type="number" min={1} max={240} value={settings.maxMinutes} onChange={(event)=>setSettings(current=>({...current,maxMinutes:Number(event.target.value)}))}/></label>
          <label><span>فاصله اسکن خودکار (ثانیه)</span><input type="number" min={300} max={86400} step={60} value={settings.intervalSeconds} onChange={(event)=>setSettings(current=>({...current,intervalSeconds:Number(event.target.value)}))}/></label>
        </div>
        <div className="scan-advanced-toggles">
          <label><input type="checkbox" checked={settings.enabled} onChange={(event)=>setSettings(current=>({...current,enabled:event.target.checked}))}/><span>فعال‌سازی اسکن خودکار دوره‌ای</span></label>
          <label><input type="checkbox" checked={settings.includeRouted} onChange={(event)=>setSettings(current=>({...current,includeRouted:event.target.checked}))}/><span>افزودن Subnetهای پشت مسیریاب به Preview</span></label>
        </div>
        <p className="settings-help">اسکن خودکار به‌صورت پیش‌فرض خاموش است. فعال‌سازی شبکه‌های Routed فقط محدوده‌های قابل مسیریابی را به Preview اضافه می‌کند؛ سقف میزبان و محدودیت زمان همچنان اعمال می‌شوند. پس از تغییر، «ذخیره پروفایل» را بزنید.</p>
      </section>

      <section className="scan-engine-card">
        <div className="scan-engine-heading"><div><h2>Preview محدوده و اجرای اسکن</h2><p className="muted">قبل از اجرا، رنج‌ها و سقف تعداد IP را بررسی کنید.</p></div><span className={scan?.scanning?"settings-state enabled":"settings-state"}>{scan?.scanning?"در حال اسکن":"آماده اجرا"}</span></div>
        {loading&&!scan?<div className="empty-state">در حال دریافت Preview…</div>:<>
          <div className="scan-plan-meta"><span>مجموع IP: {plan?.totalHosts||0}</span><span>پروفایل: {plan?.profile||settings.profile}</span><span>شبکه‌های مسیریابی‌شده: {plan?.ranges.filter(item=>item.source==="routed").length||0}</span></div>
          {plan?.ranges.length?<div className="table-wrap"><table className="table"><thead><tr><th>Subnet</th><th>منبع</th><th>IP قابل بررسی</th></tr></thead><tbody>{plan.ranges.map((range)=><tr key={range.subnet}><td dir="ltr">{range.subnet}</td><td>{range.source==="server"?"رابط سرور":range.source==="configured"?"تنظیم مدیر":"Route"}</td><td>{range.hosts.toLocaleString("fa-IR")}</td></tr>)}</tbody></table></div>:<div className="empty-state">محدوده‌ای برای اسکن برنامه‌ریزی نشده است. Subnet مجاز را در تنظیمات شبکه اضافه کنید.</div>}
          {!!plan?.skipped.length&&<details className="scan-plan"><summary>{plan.skipped.length} محدوده کنار گذاشته شده</summary>{plan.skipped.map(item=><div key={item.subnet} dir="ltr">{item.subnet} · {item.reason}</div>)}</details>}
          <div className="scan-target-controls">
            <label><span>اسکن یک Subnet</span><select value={subnet} onChange={(event)=>{setSubnet(event.target.value);setIp("");}}><option value="all">تمام Subnetهای Preview</option>{(plan?.ranges||[]).map(range=><option key={range.subnet} value={range.subnet}>{range.subnet}</option>)}</select></label>
            <label><span>یا اسکن مجدد یک IP</span><input dir="ltr" value={ip} onChange={(event)=>{setIp(event.target.value);if(event.target.value)setSubnet("all");}} placeholder="192.168.1.25"/></label>
            <button className="refresh" onClick={startScan} disabled={busy||scan?.scanning||(!plan?.ranges.length&&!ip.trim())}>{busy?"در حال ارسال…":ip.trim()?"اسکن همین IP":subnet!=="all"?"اسکن همین Subnet":"شروع اسکن کامل"}</button>
            {scan?.scanning&&<button className="refresh" onClick={cancelScan}>توقف اسکن</button>}
          </div>
        </>}
        {progress&&<div className="scan-progress-panel" aria-live="polite">
          <div className="scan-progress-heading"><strong>{scan?.scanning?"اسکن در حال اجرا":runLabel(progress.phase)}</strong><b>{progress.percent}%</b></div>
          <div className="scan-progress-track" role="progressbar" aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100}><span style={{width:progress.percent+"%"}}/></div>
          <div className="scan-progress-meta"><span>{progress.scannedHosts.toLocaleString("fa-IR")} / {progress.totalHosts.toLocaleString("fa-IR")} IP بررسی‌شده</span><span>{progress.discoveredHosts.toLocaleString("fa-IR")} دستگاه کشف‌شده</span><span>خطاها: {progress.errors.toLocaleString("fa-IR")}</span><span>{progress.completedRanges} / {progress.totalRanges} Subnet تکمیل‌شده</span>{progress.currentRange&&<span dir="ltr">{progress.currentRange}</span>}</div>
        </div>}
        {message&&<p className="range-message">{message}</p>}
      </section>

      <section className="scan-engine-card">
        <div className="scan-engine-heading"><div><h2>مقایسه با اسکن قبلی</h2><p className="muted">دستگاه‌های جدید، ناپدیدشده و تغییرات IP، MAC، نام، نوع و سرویس‌ها.</p></div><span className="muted">{changes?.previousRun?"دو اسکن قابل مقایسه":"نیازمند دو اسکن"}</span></div>
        <div className="scan-change-summary">
          <div><span>جدید</span><strong>{(changes?.newDevices.length||0).toLocaleString("fa-IR")}</strong></div>
          <div><span>ناپدیدشده</span><strong>{(changes?.disappearedDevices.length||0).toLocaleString("fa-IR")}</strong></div>
          <div><span>تغییرکرده</span><strong>{(changes?.changedDevices.length||0).toLocaleString("fa-IR")}</strong></div>
        </div>
        {changes?.note&&<p className="settings-help">{changes.note}</p>}
        {changes?.newDevices.slice(0,20).map((item,index)=><div className="scan-change-row" key={"new-"+item.identity_key+index}><b>{item.hostname||item.ip}</b><span>دستگاه جدید</span><small dir="ltr">{item.ip}</small></div>)}
        {changes?.disappearedDevices.slice(0,20).map((item,index)=><div className="scan-change-row" key={"missing-"+item.identity_key+index}><b>{item.hostname||item.ip}</b><span>در اسکن اخیر دیده نشد</span><small dir="ltr">{item.ip}</small></div>)}
        {changes?.changedDevices.slice(0,20).map((item,index)=><div className="scan-change-row" key={item.after.identity_key+index}><b>{item.after.hostname||item.after.ip}</b><span>{item.changes.join("، ")}</span><small dir="ltr">{item.before.ip} → {item.after.ip}</small></div>)}
        {!!((changes?.newDevices.length||0)+(changes?.disappearedDevices.length||0)+(changes?.changedDevices.length||0))&&<p className="settings-help">برای هر دسته حداکثر ۲۰ مورد در این نما نشان داده می‌شود؛ شمارنده‌های بالا تعداد کل را نمایش می‌دهند.</p>}
      </section>

      <section className="scan-engine-card">
        <div className="scan-engine-heading"><div><h2>Network Enumeration</h2><p className="muted">کارت‌های شبکه، IPv4/IPv6، Gateway و همسایه‌های LLDP در میزبان Dashboard.</p></div></div>
        <div className="scan-enum-summary"><span>Interface: {enumeration?.interfaces.length||0}</span><span>Gateway: {enumeration?.ipv4.defaultGateways.length||0}</span><span>IPv6 Neighbor: {enumeration?.ipv6.neighbors.length||0}</span><span>LLDP Neighbor: {enumeration?.lldp.neighbors.length||0}</span><span>DHCP Lease: {enumeration?.dhcp.leases.length||0}</span></div>
        <div className="table-wrap"><table className="table"><thead><tr><th>Interface</th><th>IP</th><th>Family</th><th>MAC</th></tr></thead><tbody>{(enumeration?.interfaces||[]).map((item,index)=><tr key={item.name+item.address+index}><td>{item.name}</td><td dir="ltr">{item.address}</td><td>{item.family}</td><td dir="ltr">{item.mac}</td></tr>)}</tbody></table></div>
        {!!enumeration?.ipv4.defaultGateways.length&&<p>Default Gateway: <b dir="ltr">{enumeration.ipv4.defaultGateways.join("، ")}</b></p>}
        {!!enumeration?.lldp.neighbors.length&&<p>LLDP: {enumeration.lldp.neighbors.map(item=>item.systemName||item.chassisId).join("، ")}</p>}
        {!!enumeration?.dhcp.leases.length&&<div className="table-wrap"><table className="table"><thead><tr><th>DHCP IP</th><th>Hostname</th><th>MAC</th><th>Lease State</th></tr></thead><tbody>{enumeration.dhcp.leases.map(item=><tr key={item.ip}><td dir="ltr">{item.ip}</td><td>{item.hostname||"—"}</td><td dir="ltr">{item.mac||"—"}</td><td>{item.state||"—"}</td></tr>)}</tbody></table></div>}
        {enumeration?.dhcp.status==="disabled"&&<p className="settings-help">DHCP Lease غیرفعال است؛ در صورت نیاز متغیرهای NETWORK_DHCP_SERVER و NETWORK_DHCP_SCOPE را روی سرور تنظیم کنید.</p>}
        {enumeration?.dhcp.status==="error"&&<p className="settings-help">خواندن DHCP Lease ناموفق بود؛ مجوز حساب سرویس و نصب ماژول DhcpServer را بررسی کنید.</p>}
        {!!enumeration?.limitations.map(item=><p className="settings-help" key={item}>{item}</p>)}
      </section>

      <section className="scan-engine-card">
        <div className="scan-engine-heading"><h2>تاریخچه اجرا</h2><span className="muted">۱۰ اجرای اخیر</span></div>
        <div className="table-wrap"><table className="table"><thead><tr><th>شروع</th><th>وضعیت</th><th>Subnet</th><th>دستگاه</th><th>پایان</th></tr></thead><tbody>{(scan?.recentRuns||[]).map(run=><tr key={run.id}><td>{dateLabel(run.started_at)}</td><td>{runLabel(run.status)}</td><td>{run.scanned_ranges}</td><td>{run.discovered_hosts}</td><td>{dateLabel(run.finished_at)}</td></tr>)}</tbody></table></div>
      </section>
    </main>
  );
}
