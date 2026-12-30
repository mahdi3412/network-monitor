import test from "node:test";
import assert from "node:assert/strict";
import {inflateRawSync} from "node:zlib";
import {createXlsx} from "../lib/xlsx";
import {all,initDb,run} from "../lib/db";
import {recordAdminAudit} from "../lib/admin-audit";
import {GET as getReport} from "../app/api/reports/summary/route";
import {GET as exportReport} from "../app/api/reports/export/route";

test("XLSX report is a valid multi-sheet ZIP workbook with escaped Unicode cells",()=>{
 const file=createXlsx([{name:"Summary",rows:[["Metric","Value"],["دستگاه‌ها",12],["formula","=1+1"]]},{name:"Software",rows:[["Name"],["Browser"]]}]);
 assert.equal(file.readUInt32LE(0),0x04034b50);
 const entries=new Map<string,string>();
 let cursor=0;
 while(cursor+4<file.length){
  const signature=file.readUInt32LE(cursor);
  if(signature===0x02014b50){
   const compressedSize=file.readUInt32LE(cursor+20),nameLength=file.readUInt16LE(cursor+28),extraLength=file.readUInt16LE(cursor+30),commentLength=file.readUInt16LE(cursor+32),localOffset=file.readUInt32LE(cursor+42);
   const name=file.toString("utf8",cursor+46,cursor+46+nameLength);
   const localNameLength=file.readUInt16LE(localOffset+26),localExtraLength=file.readUInt16LE(localOffset+28);
   const dataStart=localOffset+30+localNameLength+localExtraLength;
   entries.set(name,inflateRawSync(file.subarray(dataStart,dataStart+compressedSize)).toString("utf8"));
   cursor+=46+nameLength+extraLength+commentLength;
  }else if(signature===0x06054b50)break;else cursor++;
 }
 assert.match(entries.get("xl/workbook.xml")||"",/Summary/);
 assert.match(entries.get("xl/workbook.xml")||"",/Software/);
 assert.match(entries.get("xl/worksheets/sheet1.xml")||"",/دستگاه‌ها/);
 assert.match(entries.get("xl/worksheets/sheet1.xml")||"",/&gt;1\+1|=1\+1/);
});

test("management report API returns server-side summary and trend groups",async()=>{
 const response=await getReport(new Request("http://localhost:3000/api/reports/summary?days=7"));
 assert.equal(response.status,200);
 const data=await response.json() as any;
 assert.equal(data.periodDays,7);
 assert.equal(typeof data.summary.totalDevices,"number");
 assert.ok(Array.isArray(data.deviceTypes));
 assert.ok(Array.isArray(data.popularSoftware));
 assert.ok(Array.isArray(data.trends.scans.daily));
 assert.ok(Array.isArray(data.trends.scans.weekly));
 assert.ok(Array.isArray(data.trends.scans.monthly));
});

test("administrative audit log persists actor action and source address",async()=>{
 await initDb();
 const marker="__enterprise_audit_test_"+Date.now();
 await recordAdminAudit({actor:"test-operator",action:marker,resourceType:"test",resourceId:"42",details:{verified:true},sourceIp:"192.0.2.10"});
 const rows=await all<any>("SELECT actor,action,resource_type,resource_id,details_json,source_ip FROM admin_audit_log WHERE action=?",[marker]);
 assert.equal(rows.length,1);
 assert.equal(rows[0].actor,"test-operator");
 assert.equal(rows[0].resource_id,"42");
 assert.equal(rows[0].source_ip,"192.0.2.10");
 await run("DELETE FROM admin_audit_log WHERE action=?",[marker]);
});


test("management report export returns a multi-sheet XLSX attachment",async()=>{
 const response=await exportReport(new Request("http://localhost:3000/api/reports/export?format=xlsx&days=7"));
 assert.equal(response.status,200);
 assert.match(response.headers.get("content-type")||"",/spreadsheetml/);
 const bytes=Buffer.from(await response.arrayBuffer());
 assert.equal(bytes.readUInt32LE(0),0x04034b50);
 const audit=await all<any>("SELECT action,resource_type,details_json FROM admin_audit_log WHERE action='report_export' AND resource_type='management_report' ORDER BY id DESC LIMIT 1");
 assert.equal(audit[0]?.action,"report_export");
 assert.match(String(audit[0]?.details_json||""),/xlsx/);
});
