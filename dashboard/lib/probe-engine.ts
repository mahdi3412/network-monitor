import net from "node:net";
import { Resolver } from "node:dns/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { all, initDb, run, runWithId } from "./db";
import { withDistributedAlertLock } from "./alert-engine";

const execFileAsync=promisify(execFile);
type Target={id:number;name:string;kind:"tcp"|"icmp"|"dns";host:string;port:number|null;query_name:string|null;interval_seconds:number;timeout_ms:number};
let running=false;
let lastProbePruneAt=0;
export function calculatePacketLoss(successCount:number,attempts=3){
 const total=Math.max(1,Math.floor(attempts));
 return Math.round((total-Math.max(0,Math.min(total,Math.floor(successCount))))/total*100);
}
export function hasSustainedProbeProblem(rows:Array<{success:number;packet_loss_percent:number|null}>) {
 return rows.length===3&&(rows.every(row=>Number(row.success)===0)||rows.every(row=>Number(row.packet_loss_percent)>=50));
}


function tcpProbe(host:string,port:number,timeout:number):Promise<number>{
 return new Promise((resolve,reject)=>{
  const started=Date.now(),socket=net.createConnection({host,port});
  let settled=false;
  const finish=(error?:Error)=>{if(settled)return;settled=true;socket.destroy();if(error)reject(error);else resolve(Date.now()-started);};
  socket.setTimeout(timeout,()=>finish(new Error("TCP timeout")));
  socket.once("connect",()=>finish());
  socket.once("error",finish);
 });
}
async function dnsProbe(host:string,queryName:string,timeout:number):Promise<number>{
 const resolver=new Resolver();resolver.setServers([host]);
 const started=Date.now();
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  await Promise.race([
   resolver.resolve4(queryName),
   new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("DNS timeout")),timeout);})
  ]);
  return Date.now()-started;
 }finally{if(timer)clearTimeout(timer);}
}
async function icmpProbe(host:string,timeout:number):Promise<number>{
 const started=Date.now();
 const command=process.platform==="win32"?"ping":"ping";
 const args=process.platform==="win32"?["-n","1","-w",String(timeout),host]:["-c","1","-W",String(Math.max(1,Math.ceil(timeout/1000))),host];
 await execFileAsync(command,args,{timeout:timeout+500,windowsHide:true});
 return Date.now()-started;
}
async function attempt(target:Target):Promise<number>{
 if(target.kind==="tcp"){
  if(!target.port)throw new Error("TCP port is required");
  return tcpProbe(target.host,target.port,target.timeout_ms);
 }
 if(target.kind==="dns")return dnsProbe(target.host,target.query_name||"example.com",target.timeout_ms);
 return icmpProbe(target.host,target.timeout_ms);
}
async function probeTarget(target:Target,now:Date){
 const latencies:number[]=[],errors:string[]=[];
 for(let i=0;i<3;i++){
  try{latencies.push(await attempt(target));}
  catch(error){errors.push(String(error instanceof Error?error.message:error).slice(0,160));}
 }
 const success=latencies.length>0,loss=calculatePacketLoss(latencies.length,3);
 const latency=success?Math.round(latencies.reduce((a,b)=>a+b,0)/latencies.length*10)/10:null;
 const at=now.toISOString();
 await run("INSERT INTO monitoring_probe_results(target_id,checked_at,success,latency_ms,packet_loss_percent,error_message) VALUES(?,?,?,?,?,?)",
  [target.id,at,success?1:0,latency,loss,success?null:(errors[errors.length-1]||"probe failed")]);
 const recent=await all<any>("SELECT success,packet_loss_percent FROM monitoring_probe_results WHERE target_id=? ORDER BY checked_at DESC LIMIT 3",[target.id]);
 const failed=recent.length===3&&recent.every((row:any)=>Number(row.success)===0);
 const sustainedProblem=hasSustainedProbeProblem(recent);
 const lossy=sustainedProblem&&!failed;
 const dedupe="probe:"+target.id;
 if(failed||lossy){
  const active=await all<any>("SELECT id FROM network_events WHERE dedupe_key=? AND status<>'Resolved' ORDER BY id DESC LIMIT 1",[dedupe]);
  if(!active.length){
   const eventId=await runWithId(
    "INSERT INTO network_events(event_type,severity,title,description,ip,created_at,status,dedupe_key,occurrence_count,updated_at) VALUES('probe_failure','warning',?,?,?,?,'New',?,1,?)",
    [target.name+" مشکل دسترس‌پذیری یا Packet Loss دارد",failed?"سه چرخه متوالی Probe ناموفق بوده است. آخرین خطا: "+(errors[errors.length-1]||"probe failed"):"Packet loss حداقل ۵۰٪ در سه چرخه متوالی ثبت شده است.",target.host,at,dedupe,at]
   );
   await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,created_at) VALUES(?,?,?,?,?,?)",[eventId,"created",null,"New","system",at]);
  }else{
   await run("UPDATE network_events SET occurrence_count=occurrence_count+1,updated_at=? WHERE id=?",[at,active[0].id]);
  }
 }else if(success){
  const active=await all<any>("SELECT id,status FROM network_events WHERE dedupe_key=? AND status<>'Resolved'",[dedupe]);
  for(const event of active){
   await run("UPDATE network_events SET status='Resolved',resolved_at=?,suppressed_until=NULL,updated_at=? WHERE id=?",[at,at,event.id]);
   await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,created_at) VALUES(?,?,?,?,?,?)",[event.id,"auto_resolve",event.status,"Resolved","system",at]);
  }
 }
}

export async function evaluateMonitoringTargets(now=new Date()){
 const lock=await withDistributedAlertLock("network-monitor:monitoring-target-probes",900000,async()=>{
 if(running)return;
 running=true;
 try{
  await initDb();
  const targets=await all<Target>("SELECT id,name,kind,host,port,query_name,interval_seconds,timeout_ms FROM monitoring_targets WHERE enabled=1 ORDER BY id LIMIT 20");
  const due:Target[]=[];
  for(const target of targets){
   const last=await all<any>("SELECT checked_at FROM monitoring_probe_results WHERE target_id=? ORDER BY checked_at DESC LIMIT 1",[target.id]);
   const lastAt=last[0]?.checked_at?new Date(last[0].checked_at).getTime():0;
   if(!lastAt||now.getTime()-lastAt>=Math.max(15,Number(target.interval_seconds)||60)*1000)due.push(target);
  }
  for(let i=0;i<due.length;i+=10){
   await Promise.all(due.slice(i,i+10).map(target=>probeTarget(target,now).catch(error=>console.error("probe target failed",target.id,error))));
  }
  if(now.getTime()-lastProbePruneAt>=60*60*1000){
   lastProbePruneAt=now.getTime();
   const cutoff=new Date(now.getTime()-30*24*60*60*1000).toISOString();
   await run("DELETE FROM monitoring_probe_results WHERE checked_at<?",[cutoff]);
  }
 }finally{running=false;}
 });
 if(!lock.acquired)return;
}
