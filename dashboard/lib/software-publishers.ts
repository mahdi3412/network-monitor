export type PublisherTrust = "unknown"|"verified"|"unverified";
export function normalizePublisherKey(value:unknown):string {
 return String(value??"").replace(/[\\x00-\\x1f\\x7f]/g," ").trim().replace(/\\s+/g," ").toLocaleLowerCase("en-US");
}
export function classifyPublisher(value:unknown,verifiedKeys:ReadonlySet<string>):PublisherTrust {
 const key=normalizePublisherKey(value);
 if(!key)return "unknown";
 return verifiedKeys.has(key)?"verified":"unverified";
}
export function normalizePublisherName(value:unknown):string|null {
 const name=String(value??"").replace(/[\\x00-\\x1f\\x7f]/g," ").trim().replace(/\\s+/g," ");
 return name&&name.length<=120?name:null;
}
export function softwareSortSql(sort:string,direction:string):string {
 const columns:Record<string,string>={
  name:"lower(s.name)",
  version:"lower(COALESCE(s.version,''))",
  publisher:"lower(COALESCE(s.publisher,''))",
  endpoint:"lower(COALESCE(c.hostname,''))",
  install_date:"COALESCE(s.install_date,'')",
  collected_at:"s.collected_at"
 };
 const column=columns[sort]||columns.name;
 const dir=direction==="desc"?"DESC":"ASC";
 return column+" "+dir+", lower(s.name) ASC, lower(COALESCE(c.hostname,'')) ASC";
}
