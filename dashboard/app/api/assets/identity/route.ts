import { NextResponse } from "next/server.js";
import { withTransaction } from "../../../../lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

function response(body:unknown,status=200){return NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});}

export async function POST(request:Request){
  try{
    const body=await request.json();
    const action=String(body?.action||"");
    const actor=(request.headers.get("x-network-monitor-user")||"admin").slice(0,128);
    const sourceIp=request.headers.get("x-real-ip")||request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()||null;
    const reason=String(body?.reason||"").replace(/[\\x00-\\x1f\\x7f]/g," ").trim().slice(0,500);
    if(reason.length<8)return response({ok:false,error:"علت تغییر باید حداقل ۸ نویسه باشد."},400);
    const now=new Date().toISOString();

    if(action==="merge"){
      const sourceAssetId=String(body?.sourceAssetId||"").trim().slice(0,180);
      const targetAssetId=String(body?.targetAssetId||"").trim().slice(0,180);
      if(!sourceAssetId||!targetAssetId||sourceAssetId===targetAssetId)return response({ok:false,error:"دارایی مبدأ و مقصد معتبر و متفاوت انتخاب کنید."},400);
      const result=await withTransaction(async tx=>{
        const assets=await tx.all<any>("SELECT * FROM assets WHERE asset_id IN (?,?)",[sourceAssetId,targetAssetId]);
        const source=assets.find(x=>x.asset_id===sourceAssetId),target=assets.find(x=>x.asset_id===targetAssetId);
        if(!source||!target)return {error:"دارایی مبدأ یا مقصد پیدا نشد.",status:404};
        if(source.lifecycle_status!=="active"||source.merged_into_asset_id)return {error:"دارایی مبدأ فعال نیست یا قبلاً ادغام شده است.",status:409};
        if(target.lifecycle_status!=="active"||target.merged_into_asset_id)return {error:"دارایی مقصد باید فعال و مستقل باشد.",status:409};
        const identifiers=await tx.all<any>("SELECT id,identifier_type,normalized_value,source FROM asset_identifiers WHERE asset_id=?",[sourceAssetId]);
        const observations=await tx.all<any>("SELECT id,source_type,source_ref,observed_at FROM asset_observations WHERE asset_id=?",[sourceAssetId]);
        const agents=await tx.all<any>("SELECT agent_id FROM asset_agent_links WHERE asset_id=?",[sourceAssetId]);
        const movedIdentifierIds:number[]=[];
        for(const item of identifiers){
          const duplicate=await tx.all<any>("SELECT id FROM asset_identifiers WHERE asset_id=? AND identifier_type=? AND normalized_value=? AND source=? LIMIT 1",[targetAssetId,item.identifier_type,item.normalized_value,item.source]);
          if(!duplicate.length){await tx.run("UPDATE asset_identifiers SET asset_id=? WHERE id=?",[targetAssetId,item.id]);movedIdentifierIds.push(Number(item.id));}
        }
        const movedObservationIds:number[]=[];
        for(const item of observations){
          const duplicate=await tx.all<any>("SELECT id FROM asset_observations WHERE asset_id=? AND source_type=? AND source_ref=? AND observed_at=? LIMIT 1",[targetAssetId,item.source_type,item.source_ref,item.observed_at]);
          if(!duplicate.length){await tx.run("UPDATE asset_observations SET asset_id=? WHERE id=?",[targetAssetId,item.id]);movedObservationIds.push(Number(item.id));}
        }
        const movedAgentIds=agents.map(x=>String(x.agent_id));
        if(movedAgentIds.length)await tx.run("UPDATE asset_agent_links SET asset_id=? WHERE asset_id=?",[targetAssetId,sourceAssetId]);
        const evidence={sourceSnapshot:source,movedIdentifierIds,movedObservationIds,movedAgentIds,retainedIdentifierIds:identifiers.filter(x=>!movedIdentifierIds.includes(Number(x.id))).map(x=>Number(x.id)),retainedObservationIds:observations.filter(x=>!movedObservationIds.includes(Number(x.id))).map(x=>Number(x.id))};
        const historyId=await tx.runWithId("INSERT INTO asset_merge_history(source_asset_id,target_asset_id,action,actor,reason,evidence_json,created_at) VALUES(?,?,?,?,?,?,?)",[sourceAssetId,targetAssetId,"merge",actor,reason,JSON.stringify(evidence),now]);
        await tx.run("UPDATE assets SET lifecycle_status='merged',merged_into_asset_id=?,updated_at=? WHERE asset_id=?",[targetAssetId,now,sourceAssetId]);
        await tx.run("UPDATE assets SET confidence=MAX(confidence,?),first_seen_at=MIN(first_seen_at,?),last_seen_at=MAX(last_seen_at,?),updated_at=? WHERE asset_id=?",[source.confidence,source.first_seen_at,source.last_seen_at,now,targetAssetId]);
        await tx.run("INSERT INTO admin_audit_log(actor,action,resource_type,resource_id,details_json,source_ip,created_at) VALUES(?,?,?,?,?,?,?)",[actor,"asset_merge","asset",targetAssetId,JSON.stringify({sourceAssetId,targetAssetId,historyId,reason}),sourceIp,now]);
        return {ok:true,historyId,sourceAssetId,targetAssetId,movedIdentifiers:movedIdentifierIds.length,movedObservations:movedObservationIds.length,movedAgents:movedAgentIds.length};
      });
      return "error" in result?response({ok:false,error:result.error},result.status):response(result);
    }

    if(action==="unmerge"){
      const historyId=Number(body?.historyId);
      if(!Number.isSafeInteger(historyId)||historyId<=0)return response({ok:false,error:"شناسه عملیات ادغام معتبر نیست."},400);
      const result=await withTransaction(async tx=>{
        const historyRows=await tx.all<any>("SELECT * FROM asset_merge_history WHERE id=? AND action='merge'",[historyId]);
        const history=historyRows[0];
        if(!history)return {error:"عملیات ادغام پیدا نشد.",status:404};
        const sourceAssetId=String(history.source_asset_id),targetAssetId=String(history.target_asset_id);
        const sourceRows=await tx.all<any>("SELECT * FROM assets WHERE asset_id=?",[sourceAssetId]);
        const source=sourceRows[0];
        const targetRows=await tx.all<any>("SELECT lifecycle_status,merged_into_asset_id FROM assets WHERE asset_id=?",[targetAssetId]);
        if(!source||source.lifecycle_status!=="merged"||source.merged_into_asset_id!==targetAssetId||!targetRows[0]||targetRows[0].lifecycle_status!=="active"||targetRows[0].merged_into_asset_id)return {error:"وضعیت فعلی دارایی مبدأ یا مقصد با بازگردانی این ادغام سازگار نیست.",status:409};
        let evidence:any={};
        try{evidence=JSON.parse(history.evidence_json||"{}");}catch{return {error:"شواهد عملیات ادغام قابل خواندن نیست؛ لغو امن انجام نشد.",status:409};}
        const identifierIds=Array.isArray(evidence.movedIdentifierIds)?evidence.movedIdentifierIds.filter(Number.isSafeInteger):[];
        const observationIds=Array.isArray(evidence.movedObservationIds)?evidence.movedObservationIds.filter(Number.isSafeInteger):[];
        const agentIds=Array.isArray(evidence.movedAgentIds)?evidence.movedAgentIds.filter((x:any)=>typeof x==="string"):[];
        for(const id of identifierIds){
          const rows=await tx.all<any>("SELECT identifier_type,normalized_value,source FROM asset_identifiers WHERE id=? AND asset_id=?",[id,targetAssetId]);
          if(rows.length){
            const conflict=await tx.all<any>("SELECT id FROM asset_identifiers WHERE asset_id=? AND identifier_type=? AND normalized_value=? AND source=? AND id<>? LIMIT 1",[sourceAssetId,rows[0].identifier_type,rows[0].normalized_value,rows[0].source,id]);
            if(conflict.length)return {error:"تعارض شناسه جدید مانع بازگردانی کامل است؛ ابتدا تعارض را بررسی کنید.",status:409};
          }
        }
        for(const id of observationIds){
          const rows=await tx.all<any>("SELECT source_type,source_ref,observed_at FROM asset_observations WHERE id=? AND asset_id=?",[id,targetAssetId]);
          if(rows.length){
            const conflict=await tx.all<any>("SELECT id FROM asset_observations WHERE asset_id=? AND source_type=? AND source_ref=? AND observed_at=? AND id<>? LIMIT 1",[sourceAssetId,rows[0].source_type,rows[0].source_ref,rows[0].observed_at,id]);
            if(conflict.length)return {error:"تعارض مشاهده جدید مانع بازگردانی کامل است؛ ابتدا تعارض را بررسی کنید.",status:409};
          }
        }
        if(identifierIds.length)await tx.run("UPDATE asset_identifiers SET asset_id=? WHERE asset_id=? AND id IN ("+identifierIds.map(()=>"?").join(",")+")",[sourceAssetId,targetAssetId,...identifierIds]);
        if(observationIds.length)await tx.run("UPDATE asset_observations SET asset_id=? WHERE asset_id=? AND id IN ("+observationIds.map(()=>"?").join(",")+")",[sourceAssetId,targetAssetId,...observationIds]);
        if(agentIds.length)await tx.run("UPDATE asset_agent_links SET asset_id=? WHERE asset_id=? AND agent_id IN ("+agentIds.map(()=>"?").join(",")+")",[sourceAssetId,targetAssetId,...agentIds]);
        await tx.run("UPDATE assets SET lifecycle_status='active',merged_into_asset_id=NULL,updated_at=? WHERE asset_id=?",[now,sourceAssetId]);
        const unmergeId=await tx.runWithId("INSERT INTO asset_merge_history(source_asset_id,target_asset_id,action,actor,reason,evidence_json,created_at) VALUES(?,?,?,?,?,?,?)",[sourceAssetId,targetAssetId,"unmerge",actor,reason,JSON.stringify({reversesHistoryId:historyId,restoredIdentifierIds:identifierIds,restoredObservationIds:observationIds,restoredAgentIds:agentIds}),now]);
        await tx.run("INSERT INTO admin_audit_log(actor,action,resource_type,resource_id,details_json,source_ip,created_at) VALUES(?,?,?,?,?,?,?)",[actor,"asset_unmerge","asset",sourceAssetId,JSON.stringify({targetAssetId,historyId,unmergeId,reason}),sourceIp,now]);
        return {ok:true,historyId:unmergeId,sourceAssetId,targetAssetId,restoredIdentifiers:identifierIds.length,restoredObservations:observationIds.length,restoredAgents:agentIds.length};
      });
      return result.error?response({ok:false,error:result.error},result.status):response(result);
    }
    return response({ok:false,error:"عملیات پشتیبانی نمی‌شود."},400);
  }catch(error){
    console.error("asset identity operation failed",error);
    return response({ok:false,error:"تغییر هویت دارایی ناموفق بود."},500);
  }
}
