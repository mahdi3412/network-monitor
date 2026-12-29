import test from "node:test";
import assert from "node:assert/strict";
import networkQuality from "../../client/electron/network-quality.js";

const { parseWindowsPacketLoss } = networkQuality;

test("Windows ping packet loss parser handles successful, partial and failed probes",()=>{
  assert.equal(parseWindowsPacketLoss("Packets: Sent = 4, Received = 4, Lost = 0 (0% loss),"),0);
  assert.equal(parseWindowsPacketLoss("Packets: Sent = 4, Received = 3, Lost = 1 (25% loss),"),25);
  assert.equal(parseWindowsPacketLoss("Packets: Sent = 4, Received = 0, Lost = 4 (100% loss),"),100);
  assert.equal(parseWindowsPacketLoss("Packets: Sent = 4, Received = 3, Lost = 1"),25);
  assert.equal(parseWindowsPacketLoss("unrecognized localized ping output"),null);
  assert.equal(parseWindowsPacketLoss(""),null);
});
