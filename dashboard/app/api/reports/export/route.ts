import { NextResponse } from "next/server.js";
import { GET as getSummary } from "../summary/route";
import { createXlsx } from "../../../../lib/xlsx";
import { recordAdminAudit } from "../../../../lib/admin-audit";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;

function cell(value:unknown){let text=String(value??"");if(/^[=+\-@\t\r]/.test(text))text="'"+text;return /[",\n\r]/.test(text)?'"'+text.replace(/"/g,'""')+'"':text;}
export async function GET(request:Request){
 try{
  const response=await getSummary(request);
  if(!response.ok)return response;
  const data:any=await response.json();
  const summaryRows=[["Metric","Value"],["Total devices",data.summary.totalDevices],["Online devices",data.summary.onlineDevices],["Offline devices",data.summary.offlineDevices],["Unmanaged devices",data.summary.unmanagedDevices],["Open events",data.summary.openEvents],["Critical events",data.summary.criticalEvents],["Asset changes",data.summary.assetChanges],["Service availability (%)",data.summary.serviceAvailabilityPercent??"N/A"],["Average latency (ms)",data.summary.averageLatencyMs??"N/A"],["Sampled agents",data.summary.sampledAgents],["Average CPU (%)",data.summary.averageCpuPercent??"N/A"],["High CPU agents",data.summary.highCpuAgents],["Low disk agents",data.summary.lowDiskAgents],["Disk warning agents",data.summary.diskWarningAgents]];
  const sheets=[
   {name:"Summary",rows:summaryRows},
   {name:"Device types",rows:[["Device type","Count"],...data.deviceTypes.map((x:any)=>[x.name,x.value])]},
   {name:"Operating systems",rows:[["Operating system","Count"],...data.operatingSystems.map((x:any)=>[x.name,x.value])]},
   {name:"Hardware models",rows:[["Manufacturer","Model","Count"],...data.hardwareModels.map((x:any)=>[x.name,x.model,x.value])]},
   {name:"Popular software",rows:[["Software","Endpoints","Installations"],...data.popularSoftware.map((x:any)=>[x.name,x.endpoints,x.installs])]},
   {name:"Outdated software",rows:[["Software","Installed version","Latest version","Endpoints"],...data.outdatedSoftware.map((x:any)=>[x.name,x.version,x.latest_version,x.endpoints])]},
   {name:"Scans daily",rows:[["Date","Scans","Discovered","Successful"],...data.trends.scans.daily.map((x:any)=>[x.day,x.scans,x.discovered,x.successful])]},
   {name:"Scans weekly",rows:[["Week","Scans","Discovered","Successful"],...data.trends.scans.weekly.map((x:any)=>[x.day,x.scans,x.discovered,x.successful])]},
   {name:"Scans monthly",rows:[["Month","Scans","Discovered","Successful"],...data.trends.scans.monthly.map((x:any)=>[x.day,x.scans,x.discovered,x.successful])]},
   {name:"Availability daily",rows:[["Date","Checks","Successful"],...data.trends.serviceAvailability.daily.map((x:any)=>[x.day,x.checks,x.successful])]},
   {name:"Availability weekly",rows:[["Week","Checks","Successful"],...data.trends.serviceAvailability.weekly.map((x:any)=>[x.day,x.checks,x.successful])]},
   {name:"Availability monthly",rows:[["Month","Checks","Successful"],...data.trends.serviceAvailability.monthly.map((x:any)=>[x.day,x.checks,x.successful])]}
  ];
  const format=new URL(request.url).searchParams.get("format")||"xlsx";
  if(format!=="csv"&&format!=="xlsx")return NextResponse.json({error:"format must be csv or xlsx"}, {status:400});
  await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||"admin",action:"report_export",resourceType:"management_report",details:{format,window:data.window||null}});
  const day=new Date().toISOString().slice(0,10);
  if(format==="csv"){
   const rows=sheets[0].rows;
   const body="\uFEFF"+rows.map((r:any[])=>r.map(cell).join(",")).join("\r\n");
   return new NextResponse(body,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":`attachment; filename="network-management-report-${day}.csv"`,"Cache-Control":"no-store"}});
  }
  if(format!=="xlsx")return NextResponse.json({error:"format must be csv or xlsx"}, {status:400});
  const file=createXlsx(sheets);
  return new NextResponse(new Uint8Array(file),{headers:{"Content-Type":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","Content-Disposition":`attachment; filename="network-management-report-${day}.xlsx"`,"Cache-Control":"no-store"}});
 }catch(error){console.error("report export failed",error);return NextResponse.json({error:"report export failed"},{status:500});}
}
