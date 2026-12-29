import { all, run, runWithId } from "./db";

export type WindowsServiceStatus = {name:string;displayName:string;state:string;startMode:string};
const STATES=new Set(["Running","Stopped","Paused","Start Pending","Stop Pending","Unknown"]);
const START_MODES=new Set(["Auto","Manual","Disabled","Boot","System","Unknown"]);
export function normalizeWindowsServiceStatuses(value:unknown):WindowsServiceStatus[]|null {
  if(!Array.isArray(value))return null;
  return value.slice(0,20).map((service:any)=>({
    name:String(service?.name||"").trim().slice(0,64),
    displayName:String(service?.displayName||service?.name||"").trim().slice(0,120),
    state:String(service?.state||"").trim().slice(0,32),
    startMode:String(service?.startMode||"").trim().slice(0,32)
  })).filter((service)=>/^[A-Za-z0-9_.-]{1,64}$/.test(service.name)&&STATES.has(service.state)&&START_MODES.has(service.startMode));
}
export function isAutomaticServiceProblem(service:WindowsServiceStatus):boolean {
  return service.startMode==="Auto"&&(service.state==="Stopped"||service.state==="Paused");
}
export function shouldResolveServiceProblem(service:WindowsServiceStatus):boolean {
  return service.state==="Running"||service.startMode!=="Auto";
}

export async function syncWindowsServiceAlerts(agentId:string,hostname:string,ip:string|null,statuses:WindowsServiceStatus[],now=new Date()) {
  const at=now.toISOString();
  let created=0,updated=0,resolved=0;
  for(const service of statuses){
    const dedupeKey="windows-service:"+agentId+":"+service.name;
    const active=await all<any>("SELECT id,status FROM network_events WHERE dedupe_key=? AND status<>'Resolved' ORDER BY id DESC LIMIT 1",[dedupeKey]);
    if(isAutomaticServiceProblem(service)){
      const description="سرویس ویندوز "+service.displayName+" ("+service.name+") روی "+hostname+" در وضعیت "+service.state+" است؛ StartMode=Automatic.";
      if(!active.length){
        const eventId=await runWithId("INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at,status,dedupe_key,occurrence_count,updated_at) VALUES('windows_service_stopped','warning',?,?,?,?,?,'New',?,1,?)",
          ["سرویس ضروری ویندوز متوقف است: "+service.displayName,description,agentId,ip,at,dedupeKey,at]);
        await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,created_at) VALUES(?,?,?,?,?,?)",[eventId,"created",null,"New","system",at]);
        created++;
      }else{
        await run("UPDATE network_events SET occurrence_count=occurrence_count+1,updated_at=? WHERE id=?",[at,active[0].id]);
        updated++;
      }
    }else if(shouldResolveServiceProblem(service)&&active.length){
      for(const event of active){
        await run("UPDATE network_events SET status='Resolved',resolved_at=?,suppressed_until=NULL,updated_at=? WHERE id=?",[at,at,event.id]);
        await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,created_at) VALUES(?,?,?,?,?,?)",[event.id,"auto_resolve",event.status,"Resolved","system",at]);
        resolved++;
      }
    }
  }
  return {created,updated,resolved};
}
