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
