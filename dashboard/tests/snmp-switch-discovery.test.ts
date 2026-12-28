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

test("SNMPv2c discovery reads switch FDB, VLAN and LLDP tables over UDP", async () => {
  const server = dgram.createSocket("udp4");
  const readTlv = (packet: Buffer, offset: number) => {
    const tag = packet[offset];
    let length = packet[offset + 1];
    let header = 2;
    if (length & 0x80) {
      const count = length & 0x7f;
      length = 0;
      for (let i = 0; i < count; i++) length = length * 256 + packet[offset + 2 + i];
      header += count;
    }
    const start = offset + header;
    return { tag, start, end: start + length, next: start + length };
  };
  const encodeLength = (length: number) => length < 128 ? Buffer.from([length]) : Buffer.from([0x81, length]);
  const tlv = (tag: number, value: Buffer) => Buffer.concat([Buffer.from([tag]), encodeLength(value.length), value]);
  const integer = (value: number) => tlv(0x02, Buffer.from([value]));
  const encodeOid = (value: string) => {
    const parts = value.split(".").map(Number);
    const bytes = [40 * parts[0] + parts[1], ...parts.slice(2)];
    const encoded: number[] = [];
    for (const part of bytes) {
      const group = [part & 0x7f];
      let rest = Math.floor(part / 128);
      while (rest > 0) { group.unshift((rest & 0x7f) | 0x80); rest = Math.floor(rest / 128); }
      for (let i = 0; i < group.length - 1; i++) group[i] |= 0x80;
      encoded.push(...group);
    }
    return tlv(0x06, Buffer.from(encoded));
  };
  const decodeOid = (packet: Buffer, item: { start: number; end: number }) => {
    const values: number[] = [];
    let current = 0;
    for (let i = item.start; i < item.end; i++) {
      current = current * 128 + (packet[i] & 0x7f);
      if (!(packet[i] & 0x80)) { values.push(current); current = 0; }
    }
    const first = values.shift() || 0;
    return [...(first < 40 ? [0, first] : first < 80 ? [1, first - 40] : [2, first - 80]), ...values].join(".");
  };
  const rows = new Map<string, { oid: string; tag: number; value: string }>([
    ["1.3.6.1.2.1.1.5.0", { oid: "1.3.6.1.2.1.1.5.0", tag: 0x04, value: "sw-mock" }],
    ["1.3.6.1.2.1.1.1.0", { oid: "1.3.6.1.2.1.1.1.0", tag: 0x04, value: "Cisco Catalyst test switch" }],
    ["1.3.6.1.2.1.1.2.0", { oid: "1.3.6.1.2.1.1.2.0", tag: 0x06, value: "1.3.6.1.4.1.9" }],
    ["1.3.6.1.2.1.31.1.1.1.1", { oid: "1.3.6.1.2.1.31.1.1.1.1.5", tag: 0x04, value: "GigabitEthernet1/0/5" }],
    ["1.3.6.1.2.1.17.1.4.1.2", { oid: "1.3.6.1.2.1.17.1.4.1.2.7", tag: 0x02, value: "5" }],
    ["1.3.6.1.2.1.17.7.1.2.2.1.2", { oid: "1.3.6.1.2.1.17.7.1.2.2.1.2.1001.0.17.34.51.68.85", tag: 0x02, value: "8" }],
    ["1.3.6.1.2.1.17.7.1.4.2.1.3", { oid: "1.3.6.1.2.1.17.7.1.4.2.1.3.20", tag: 0x02, value: "1001" }],
    ["1.3.6.1.2.1.17.7.1.4.3.1.1", { oid: "1.3.6.1.2.1.17.7.1.4.3.1.1.20", tag: 0x04, value: "Voice" }],
    ["1.0.8802.1.1.2.1.3.7.1.3.1.1.3", { oid: "1.0.8802.1.1.2.1.3.7.1.3.1.1.3.1", tag: 0x04, value: "GigabitEthernet1/0/48" }],
    ["1.0.8802.1.1.2.1.4.1.1.5", { oid: "1.0.8802.1.1.2.1.4.1.1.5.0.1.1", tag: 0x04, value: "00:aa:bb:cc:dd:ee" }],
    ["1.0.8802.1.1.2.1.4.1.1.9", { oid: "1.0.8802.1.1.2.1.4.1.1.9.0.1.1", tag: 0x04, value: "sw-dist-01" }],
    ["1.0.8802.1.1.2.1.4.1.1.7", { oid: "1.0.8802.1.1.2.1.4.1.1.7.0.1.1", tag: 0x04, value: "Gi1/0/48" }],
    ["1.0.8802.1.1.2.1.4.1.1.8", { oid: "1.0.8802.1.1.2.1.4.1.1.8.0.1.1", tag: 0x04, value: "Uplink to distribution" }]
  ]);
  server.on("message", (request, remote) => {
    const outer = readTlv(request, 0);
    const version = readTlv(request, outer.start);
    const community = readTlv(request, version.next);
    const pdu = readTlv(request, community.next);
    const requestId = readTlv(request, pdu.start);
    const requestIdTlv = request.subarray(requestId.start - 2, requestId.end);
    const list = readTlv(request, readTlv(request, readTlv(request, readTlv(request, pdu.start).next).next).next);
    const binding = readTlv(request, list.start);
    const requestedOid = decodeOid(request, readTlv(request, binding.start));
    const row = rows.get(requestedOid);
    const encodeSnmpInteger = (input: number) => {
      let value = input;
      const bytes = [value & 0xff];
      value >>= 8;
      while (value > 0) { bytes.unshift(value & 0xff); value >>= 8; }
      if (bytes[0] & 0x80) bytes.unshift(0);
      return tlv(0x02, Buffer.from(bytes));
    };
    const value = row ? (row.tag === 0x06 ? encodeOid(row.value) : row.tag === 0x02 ? encodeSnmpInteger(Number(row.value)) : tlv(row.tag, Buffer.from(row.value))) : null;
    const responseBinding = row && value ? tlv(0x30, Buffer.concat([encodeOid(row.oid), value])) : null;
    const bindings = tlv(0x30, responseBinding || Buffer.alloc(0));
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
    const result = await discoverSnmpSwitch("127.0.0.1", "public", { port: address.port, timeoutMs: 300 });
    assert.equal(result?.sysName, "sw-mock");
    assert.equal(result?.vendor, "Cisco");
    assert.equal(result?.isSwitch, true);
    assert.deepEqual(result?.ports, [{
      mac: "00:11:22:33:44:55", bridgePort: 8, ifIndex: null, portName: "", vlanId: 20
    }]);
    assert.deepEqual(result?.vlans, [{ vlanId: 20, name: "Voice" }]);
    assert.equal(result?.neighbors[0]?.systemName, "sw-dist-01");
    assert.equal(result?.neighbors[0]?.localPort, "GigabitEthernet1/0/48");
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
