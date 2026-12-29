import test from "node:test";
import assert from "node:assert/strict";
import { calculatePacketLoss, hasSustainedProbeProblem } from "../lib/probe-engine";

test("probe packet loss is calculated from bounded attempt counts",()=>{
 assert.equal(calculatePacketLoss(3,3),0);
 assert.equal(calculatePacketLoss(2,3),33);
 assert.equal(calculatePacketLoss(1,3),67);
 assert.equal(calculatePacketLoss(0,3),100);
 assert.equal(calculatePacketLoss(8,3),0);
});
test("probe alert requires three consecutive failed or high-loss cycles",()=>{
 assert.equal(hasSustainedProbeProblem([{success:0,packet_loss_percent:100},{success:0,packet_loss_percent:100},{success:0,packet_loss_percent:100}]),true);
 assert.equal(hasSustainedProbeProblem([{success:1,packet_loss_percent:67},{success:1,packet_loss_percent:67},{success:1,packet_loss_percent:67}]),true);
 assert.equal(hasSustainedProbeProblem([{success:0,packet_loss_percent:100},{success:1,packet_loss_percent:0},{success:0,packet_loss_percent:100}]),false);
});
