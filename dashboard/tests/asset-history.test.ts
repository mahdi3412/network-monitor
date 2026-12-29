import test from "node:test";
import assert from "node:assert/strict";
import { diffHardwareInventory, diffSoftwareInventory } from "../lib/endpoint-inventory";

test("hardware inventory history records add, change and removal but ignores baseline",()=>{
 const old=[{component_key:"cpu0",component_type:"cpu",name:"CPU A",manufacturer:"Vendor",model:"M1",serial_number:"S1",version:"1",capacity_bytes:null,details_json:"{}"},{component_key:"ram0",component_type:"memory",name:"RAM",manufacturer:"Vendor",model:"8GB",serial_number:null,version:null,capacity_bytes:8,details_json:"{}"}];
 const next=[{key:"cpu0",type:"cpu",name:"CPU B",manufacturer:"Vendor",model:"M1",serial:"S1",version:"1",capacity:null,details:"{}"},{key:"disk0",type:"disk",name:"Disk",manufacturer:"V",model:"D1",serial:"D1",version:null,capacity:100,details:"{}"}];
 const changes=diffHardwareInventory(old,next);
 assert.deepEqual(changes.map(x=>x.changeType).sort(),["added","changed","removed"]);
 assert.equal(diffHardwareInventory([],next).length,0);
});
test("software inventory history distinguishes installs, uninstalls and version changes",()=>{
 const old=[{name:"App",version:"1.0",publisher:"Vendor",architecture:"x64",installLocation:"C:\\App",source:"registry"},{name:"Gone",version:"2",publisher:"Vendor",architecture:"x64"}];
 const next=[{name:"App",version:"1.1",publisher:"Vendor",architecture:"x64",installLocation:"C:\\App",source:"registry"},{name:"New",version:"1",publisher:"Vendor",architecture:"x64"}];
 const changes=diffSoftwareInventory(old,next);
 assert.deepEqual(changes.map(x=>x.changeType).sort(),["installed","uninstalled","version_changed"]);
 assert.equal(diffSoftwareInventory([],next).length,0);
});
