import test from "node:test";
import assert from "node:assert/strict";
import { parseDefaultGatewayIps } from "../lib/server-network";

test("default gateway parser reads Windows IPv4 route table", () => {
  const output = [
    "Network Destination        Netmask          Gateway       Interface  Metric",
    "0.0.0.0                    0.0.0.0          192.168.103.1  192.168.103.242  25",
    "10.0.0.0                   255.0.0.0        10.1.1.1      10.1.1.10       5"
  ].join("\n");
  assert.deepEqual(parseDefaultGatewayIps("win32", output), ["192.168.103.1"]);
});

test("default gateway parser reads Linux default routes and deduplicates gateways", () => {
  const output = [
    "default via 10.20.0.1 dev eth0 proto dhcp src 10.20.0.5 metric 100",
    "default via 10.20.0.1 dev eth1 metric 200",
    "10.20.0.0/24 dev eth0 proto kernel scope link src 10.20.0.5"
  ].join("\n");
  assert.deepEqual(parseDefaultGatewayIps("linux", output), ["10.20.0.1"]);
});

test("default gateway parser rejects invalid and unspecified addresses", () => {
  assert.deepEqual(parseDefaultGatewayIps("linux", "default via 0.0.0.0 dev eth0\ndefault via 300.1.1.1 dev eth0"), []);
});
