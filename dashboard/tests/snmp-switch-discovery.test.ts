import test from "node:test";
import assert from "node:assert/strict";
import dgram from "node:dgram";
import { discoverSnmpSwitch, parseSnmpResponse, parseSwitchTables, type SnmpVarBind } from "../lib/snmp-switch-discovery";

const vb = (oid: string, value: string, type = 0x04): SnmpVarBind => ({ oid, value, type });

test("SNMP parser rejects malformed and non-response packets safely", () => {
  assert.equal(parseSnmpResponse(Buffer.from([0x30, 0x00])), null);
  assert.equal(parseSnmpResponse(Buffer.from("not-snmp")), null);
});

test("SNMPv2c response decoder reads request IDs, OIDs and octet values", () => {
  const packet = Buffer.from([
    0x30,0x2a, 0x02,0x01,0x01, 0x04,0x06,0x70,0x75,0x62,0x6c,0x69,0x63,
    0xa2,0x1d, 0x02,0x02,0x03,0xe9, 0x02,0x01,0x00, 0x02,0x01,0x00,
    0x30,0x11, 0x30,0x0f, 0x06,0x08,0x2b,0x06,0x01,0x02,0x01,0x01,0x05,0x00,
    0x04,0x03,0x73,0x77,0x31
  ]);
  const decoded = parseSnmpResponse(packet);
  assert.equal(decoded?.requestId, 1001);
  assert.equal(decoded?.errorStatus, 0);
  assert.deepEqual(decoded?.bindings, [{ oid: "1.3.6.1.2.1.1.5.0", type: 0x04, value: "sw1" }]);
});

test("SNMPv2c discovery exchanges real UDP requests with a bounded test responder", async () => {
  const server = dgram.createSocket("udp4");
  const readTlv = (packet: Buffer, offset: number) => {
    const tag = packet[offset];
    const length = packet[offset + 1];
    const start = offset + 2;
    return { tag, start, end: start + length, next: start + length };
  };
  const encodeLength = (length: number) => Buffer.from([length]);
  const tlv = (tag: number, value: Buffer) => Buffer.concat([Buffer.from([tag]), encodeLength(value.length), value]);
  const integer = (value: number) => tlv(0x02, Buffer.from([value]));
  const sysNameOid = tlv(0x06, Buffer.from([0x2b,0x06,0x01,0x02,0x01,0x01,0x05,0x00]));
  server.on("message", (request, remote) => {
    const outer = readTlv(request, 0);
    const version = readTlv(request, outer.start);
    const community = readTlv(request, version.next);
    const pdu = readTlv(request, community.next);
    const requestId = readTlv(request, pdu.start);
    const requestIdTlv = request.subarray(requestId.start - 2, requestId.end);
    const binding = tlv(0x30, Buffer.concat([sysNameOid, tlv(0x04, Buffer.from("sw-mock"))]));
    const bindings = tlv(0x30, binding);
    const responsePdu = tlv(0xa2, Buffer.concat([requestIdTlv, integer(0), integer(0), bindings]));
    const response = tlv(0x30, Buffer.concat([integer(1), tlv(0x04, Buffer.from("public")), responsePdu]));
    server.send(response, remote.port, remote.address);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.bind(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Mock SNMP listener did not bind.");
  try {
    const result = await discoverSnmpSwitch("127.0.0.1", "public", { port: address.port, timeoutMs: 250 });
    assert.equal(result?.sysName, "sw-mock");
    assert.equal(result?.isSwitch, false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("switch table parser resolves bridge ports to interface names and MAC learning", () => {
  const result = parseSwitchTables({
    ip: "192.0.2.2",
    sysName: "sw-core-01",
    sysDescr: "Cisco Catalyst 9300",
    sysObjectId: "1.3.6.1.4.1.9",
    ifNames: [vb("1.3.6.1.2.1.31.1.1.1.1.5", "GigabitEthernet1/0/5")],
    ifDescrs: [],
    bridgePorts: [vb("1.3.6.1.2.1.17.1.4.1.2.7", "5", 0x02)],
    bridgeFdb: [vb("1.3.6.1.2.1.17.4.3.1.2.0.17.34.51.68.85", "7", 0x02)],
    vlanFdb: [],
    vlanFdbIds: [],
    vlanNames: [],
    lldpLocalPortDescriptions: [], lldpChassis: [], lldpNames: [], lldpPorts: [], lldpDescriptions: [],
    cdpNames: [], cdpPorts: [], cdpPlatforms: []
  });
  assert.equal(result.isSwitch, true);
  assert.equal(result.vendor, "Cisco");
  assert.deepEqual(result.ports, [{
    mac: "00:11:22:33:44:55", bridgePort: 7, ifIndex: 5,
    portName: "GigabitEthernet1/0/5", vlanId: null
  }]);
});

test("Q-BRIDGE FDB ID is translated through dot1qVlanFdbId instead of assumed to be VLAN ID", () => {
  const result = parseSwitchTables({
    ip: "192.0.2.2", sysName: "sw-access-01", sysDescr: "Aruba switch", sysObjectId: "",
    ifNames: [], ifDescrs: [], bridgePorts: [],
    bridgeFdb: [],
    vlanFdb: [vb("1.3.6.1.2.1.17.7.1.2.2.1.2.1001.0.17.34.51.68.85", "8", 0x02)],
    vlanFdbIds: [vb("1.3.6.1.2.1.17.7.1.4.2.1.3.20", "1001", 0x02)],
    vlanNames: [vb("1.3.6.1.2.1.17.7.1.4.3.1.1.20", "Voice")],
    lldpLocalPortDescriptions: [], lldpChassis: [], lldpNames: [], lldpPorts: [], lldpDescriptions: [],
    cdpNames: [], cdpPorts: [], cdpPlatforms: []
  });
  assert.equal(result.ports[0].vlanId, 20);
  assert.deepEqual(result.vlans, [{ vlanId: 20, name: "Voice" }]);
});

test("LLDP and CDP neighbor rows are retained as explicit adjacency evidence", () => {
  const result = parseSwitchTables({
    ip: "192.0.2.2", sysName: "sw-core", sysDescr: "Cisco Catalyst", sysObjectId: "",
    ifNames: [], ifDescrs: [], bridgePorts: [], bridgeFdb: [], vlanFdb: [], vlanFdbIds: [], vlanNames: [],
    lldpLocalPortDescriptions: [vb("1.0.8802.1.1.2.1.3.7.1.3.1.1.3.1", "GigabitEthernet1/0/48")],
    lldpChassis: [vb("1.0.8802.1.1.2.1.4.1.1.5.0.1.1", "00:aa:bb:cc:dd:ee")],
    lldpNames: [vb("1.0.8802.1.1.2.1.4.1.1.9.0.1.1", "sw-dist-01")],
    lldpPorts: [vb("1.0.8802.1.1.2.1.4.1.1.7.0.1.1", "Gi1/0/48")],
    lldpDescriptions: [vb("1.0.8802.1.1.2.1.4.1.1.8.0.1.1", "Uplink to distribution")],
    cdpNames: [vb("1.3.6.1.4.1.9.9.23.1.2.1.1.6.1.1", "sw-dist-02")],
    cdpPorts: [vb("1.3.6.1.4.1.9.9.23.1.2.1.1.7.1.1", "GigabitEthernet1/0/47")],
    cdpPlatforms: [vb("1.3.6.1.4.1.9.9.23.1.2.1.1.8.1.1", "Cisco IOS")]
  });
  assert.equal(result.neighbors.length, 2);
  assert.equal(result.neighbors[0].protocol, "LLDP");
  assert.equal(result.neighbors[0].systemName, "sw-dist-01");
  assert.equal(result.neighbors[0].localPort, "GigabitEthernet1/0/48");
  assert.equal(result.neighbors[1].protocol, "CDP");
  assert.equal(result.neighbors[1].systemName, "sw-dist-02");
});
