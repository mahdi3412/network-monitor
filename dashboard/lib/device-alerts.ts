export type DeviceDiscoveryEvidence={
 deviceType?:string|null;confidence?:number|null;hostname?:string|null;ip:string;mac?:string|null;
 subnet?:string|null;method?:string|null;services?:string[];vendor?:string|null;
};
export function buildDeviceDiscoveryEvent(input:DeviceDiscoveryEvidence){
 const confidence=Number.isFinite(Number(input.confidence))?Number(input.confidence):0;
 const unknown=String(input.deviceType||"unknown").toLowerCase()==="unknown"&&confidence<0.6;
 const facts=[input.hostname||input.ip,input.mac?"MAC: "+input.mac:"",input.vendor?"Vendor: "+input.vendor:"",input.subnet?"Subnet: "+input.subnet:"",input.method?"Method: "+input.method:"",input.services?.length?"Services: "+input.services.join(", "):"","Confidence: "+(confidence*100).toFixed(0)+"%"].filter(Boolean);
 return {
  eventType:unknown?"unknown_device_discovered":"device_discovered",
  severity:unknown?"warning":"info",
  title:unknown?"دستگاه ناشناخته جدید در شبکه مشاهده شد":"دستگاه جدید در شبکه کشف شد",
  description:facts.join(" · ")
 };
}
