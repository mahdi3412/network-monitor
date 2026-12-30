import { run } from "./db";

export async function recordAdminAudit(input:{
 actor?:string;action:string;resourceType:string;resourceId?:string|null;
 details?:Record<string,unknown>;sourceIp?:string|null;createdAt?:string;
}){
 const safeDetails=JSON.stringify(input.details||{});
 await run(
  "INSERT INTO admin_audit_log(actor,action,resource_type,resource_id,details_json,source_ip,created_at) VALUES(?,?,?,?,?,?,?)",
  [String(input.actor||"admin").slice(0,128),input.action.slice(0,120),input.resourceType.slice(0,80),input.resourceId?String(input.resourceId).slice(0,160):null,safeDetails.slice(0,8000),input.sourceIp?String(input.sourceIp).slice(0,80):null,input.createdAt||new Date().toISOString()]
 );
}
