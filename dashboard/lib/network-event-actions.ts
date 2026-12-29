import { all, initDb, run } from "./db";
export type NetworkEventAction="acknowledge"|"resolve"|"suppress"|"reopen";
export async function transitionNetworkEvent(input:{id:number;action:NetworkEventAction;actor:string;minutes?:number;now?:Date}){
 await initDb();
 const {id,action}=input;
 if(!Number.isSafeInteger(id)||id<=0||!["acknowledge","resolve","suppress","reopen"].includes(action))
  return {ok:false as const,status:400,error:"درخواست نامعتبر است."};
 const existing=await all<any>("SELECT id,status FROM network_events WHERE id=? LIMIT 1",[id]);
 if(!existing.length)return {ok:false as const,status:404,error:"رخداد پیدا نشد."};
 const now=input.now||new Date();
 const at=now.toISOString();
 const previousStatus=String(existing[0].status||"New");
 let newStatus=previousStatus;
 let details:Record<string,unknown>={};
 if(action==="acknowledge"){
  newStatus="Acknowledged";
  await run("UPDATE network_events SET status='Acknowledged',acknowledged_at=COALESCE(acknowledged_at,?),updated_at=? WHERE id=?",[at,at,id]);
 }else if(action==="resolve"){
  newStatus="Resolved";
  await run("UPDATE network_events SET status='Resolved',resolved_at=?,suppressed_until=NULL,updated_at=? WHERE id=?",[at,at,id]);
 }else if(action==="reopen"){
  newStatus="New";
  await run("UPDATE network_events SET status='New',acknowledged_at=NULL,resolved_at=NULL,suppressed_until=NULL,updated_at=? WHERE id=?",[at,id]);
 }else{
  const minutes=Number(input.minutes);
  if(!Number.isInteger(minutes)||minutes<1||minutes>10080)
   return {ok:false as const,status:400,error:"مدت Suppress باید بین ۱ تا ۱۰۰۸۰ دقیقه باشد."};
  const until=new Date(now.getTime()+minutes*60*1000).toISOString();
  newStatus="Suppressed";
  details={minutes,until};
  await run("UPDATE network_events SET status='Suppressed',suppressed_until=?,updated_at=? WHERE id=?",[until,at,id]);
 }
 await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,details_json,created_at) VALUES(?,?,?,?,?,?,?)",
  [id,action,previousStatus,newStatus,String(input.actor||"admin").slice(0,120),Object.keys(details).length?JSON.stringify(details):null,at]);
 return {ok:true as const,status:200,previousStatus,newStatus};
}
