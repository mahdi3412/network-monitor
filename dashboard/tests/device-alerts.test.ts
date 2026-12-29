import test from "node:test";
import assert from "node:assert/strict";
import { buildDeviceDiscoveryEvent } from "../lib/device-alerts";

test("low-confidence unknown devices create warning events with discovery evidence",()=>{
 const event=buildDeviceDiscoveryEvent({deviceType:"unknown",confidence:0.25,hostname:"unknown-host",ip:"192.0.2.20",mac:"00:11:22:33:44:55",subnet:"192.0.2.0/24",method:"arp+tcp",services:["http"]});
 assert.equal(event.eventType,"unknown_device_discovered");
 assert.equal(event.severity,"warning");
 assert.match(event.title,/ناشناخته/);
 assert.match(event.description,/Confidence: 25%/);
 assert.match(event.description,/00:11:22:33:44:55/);
});

test("confident known device discovery remains informational",()=>{
 const event=buildDeviceDiscoveryEvent({deviceType:"network_printer",confidence:0.88,hostname:"PRN-01",ip:"192.0.2.21",services:["ipp"]});
 assert.equal(event.eventType,"device_discovered");
 assert.equal(event.severity,"info");
 assert.match(event.description,/Confidence: 88%/);
});
