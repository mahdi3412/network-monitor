import { NextResponse } from "next/server.js";
import { all, initDb, run } from "../../../../lib/db";
import { isOutdatedVersion } from "../../../../lib/software-version";
import { recordAdminAudit } from "../../../../lib/admin-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const clean=(value:unknown,max=200)=>String(value??"").replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,max);
export async function GET(){
  await initDb();
  const catalog=await all("SELECT id,name,publisher,latest_version,notes,updated_at FROM software_version_catalog ORDER BY lower(name),lower(publisher)");
  return NextResponse.json({catalog},{headers:{"Cache-Control":"no-store"}});
}
export async function POST(request:Request){
  try{
    await initDb();
    const body=await request.json();
    const name=clean(body?.name,300),publisher=clean(body?.publisher,200),latest=clean(body?.latestVersion,120),notes=clean(body?.notes,500);
    if(!name||!latest||!/[0-9]/.test(latest))return NextResponse.json({error:"نام نرم‌افزار و نسخه معتبر الزامی است."},{status:400});
    const nameKey=name.toLocaleLowerCase("en-US"),publisherKey=publisher.toLocaleLowerCase("en-US"),now=new Date().toISOString();
    await run("INSERT INTO software_version_catalog(name,publisher,name_key,publisher_key,latest_version,notes,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(name_key,publisher_key) DO UPDATE SET name=excluded.name,publisher=excluded.publisher,latest_version=excluded.latest_version,notes=excluded.notes,updated_at=excluded.updated_at",
      [name,publisher,nameKey,publisherKey,latest,notes,now]);
    const installed=await all<any>("SELECT id,version FROM software_inventory WHERE lower(trim(name))=? AND lower(trim(COALESCE(publisher,'')))=?",[nameKey,publisherKey]);
    for(const row of installed){
      const comparison=isOutdatedVersion(row.version,latest);
      const outdated=comparison===null?-1:comparison?1:0;
      await run("UPDATE software_inventory SET latest_version=?,is_outdated=? WHERE id=?",[latest,outdated,row.id]);
    }
    const saved=await all<any>("SELECT id FROM software_version_catalog WHERE name_key=? AND publisher_key=? LIMIT 1",[nameKey,publisherKey]);
    await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||"admin",action:"software_version_catalog_upsert",resourceType:"software_version_catalog",resourceId:String(saved[0]?.id||""),details:{name,publisher,latestVersion:latest,updatedInstallations:installed.length}});
    return NextResponse.json({ok:true,updatedInstallations:installed.length});
  }catch(error){
    console.error("software version catalog save failed",error);
    return NextResponse.json({error:"ذخیره کاتالوگ نسخه ناموفق بود."},{status:500});
  }
}
export async function DELETE(request:Request){
  try{
    await initDb();
    const id=Number(new URL(request.url).searchParams.get("id"));
    if(!Number.isSafeInteger(id)||id<=0)return NextResponse.json({error:"شناسه نامعتبر است."},{status:400});
    const rows=await all<any>("SELECT name_key,publisher_key FROM software_version_catalog WHERE id=? LIMIT 1",[id]);
    if(!rows.length)return NextResponse.json({error:"مورد پیدا نشد."},{status:404});
    await run("DELETE FROM software_version_catalog WHERE id=?",[id]);
    await run("UPDATE software_inventory SET latest_version=NULL,is_outdated=0 WHERE lower(trim(name))=? AND lower(trim(COALESCE(publisher,'')))=?",[rows[0].name_key,rows[0].publisher_key]);
    await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||"admin",action:"software_version_catalog_delete",resourceType:"software_version_catalog",resourceId:String(id),details:{nameKey:rows[0].name_key,publisherKey:rows[0].publisher_key}});
    return NextResponse.json({ok:true});
  }catch{return NextResponse.json({error:"حذف کاتالوگ ناموفق بود."},{status:500});}
}
