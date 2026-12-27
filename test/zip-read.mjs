// Reads a zip of stored (uncompressed) entries, as public/zip.js writes them: { name: text }. For the tests only.
export function readZip(buf) {
  const out = {}
  let i = 0
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const size = buf.readUInt32LE(i + 18), n = buf.readUInt16LE(i + 26), extra = buf.readUInt16LE(i + 28)
    const name = buf.toString('utf8', i + 30, i + 30 + n)
    out[name] = buf.toString('utf8', i + 30 + n + extra, i + 30 + n + extra + size)
    i += 30 + n + extra + size
  }
  return out
}
