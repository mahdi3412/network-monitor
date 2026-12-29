function parseWindowsPacketLoss(output) {
  const text = String(output || "");
  const match = text.match(/\((\d+(?:\.\d+)?)%\s*loss\)/i);
  if (match) return Math.max(0, Math.min(100, Number(match[1])));
  const lost = text.match(/Lost\s*=\s*(\d+)/i);
  const sent = text.match(/Packets:\s*Sent\s*=\s*(\d+)/i);
  if (lost && sent && Number(sent[1]) > 0) return Math.max(0, Math.min(100, Number(lost[1]) / Number(sent[1]) * 100));
  return null;
}

module.exports = { parseWindowsPacketLoss };
