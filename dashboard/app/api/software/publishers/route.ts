import { NextResponse } from "next/server";
import { all, initDb, run } from "../../../../lib/db";
import { normalizePublisherKey, normalizePublisherName } from "../../../../lib/software-publishers";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
const clean=(value:unknown,max=240)=>String(value??"").replace(/[\\x00-\\x1f\\x7f]/g," ").trim().slice(0,max);

export async function GET(){
 await initDb();
 const publishers=await all("SELECT id,publisher_name,source,notes,enabled,created_at,updated_at FROM software_publisher_catalog ORDER BY lower(publisher_name)");
 return NextResponse.json({publishers},{headers:{"Cache-Control":"no-store"}});
}
export async function POST(request:Request){
 try{
  await initDb();
  const body=await request.json();
  const publisherName=normalizePublisherName(body?.publisherName);
  if(!publisherName)return NextResponse.json({error:"نام ناشر معتبر نیست."},{status:400});
  const publisherKey=normalizePublisherKey(publisherName);
  const now=new Date().toISOString();
  await run("INSERT INTO software_publisher_catalog(publisher_name,publisher_key,source,notes,enabled,created_at,updated_at) VALUES(?,?,?,?,1,?,?) ON CONFLICT(publisher_key) DO UPDATE SET publisher_name=excluded.publisher_name,source=excluded.source,notes=excluded.notes,enabled=1,updated_at=excluded.updated_at",
   [publisherName,publisherKey,clean(body?.source,120)||null,clean(body?.notes,500)||null,now,now]);
  return NextResponse.json({ok:true});
 }catch{return NextResponse.json({error:"ذخیره ناشر ناموفق بود."},{status:500});}
}
export async function DELETE(request:Request){
 try{
  await initDb();
  const id=Number(new URL(request.url).searchParams.get("id"));
  if(!Number.isSafeInteger(id)||id<=0)return NextResponse.json({error:"شناسه نامعتبر است."},{status:400});
  await run("UPDATE software_publisher_catalog SET enabled=0,updated_at=? WHERE id=?",[new Date().toISOString(),id]);
  return NextResponse.json({ok:true});
 }catch{return NextResponse.json({error:"غیرفعال‌سازی ناشر ناموفق بود."},{status:500});}
}
