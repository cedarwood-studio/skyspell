// What an attached screenshot is checked for and what is kept of it (src/pipeline/image.ts): the type from the bytes, the size
// from the header, the metadata cut out. No browser, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { prepare, sniffType, ImageError, MAX_BYTES, MAX_SIDE } from '../src/pipeline/image.ts'

const FIXTURE = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'sidebar.png'))   // this tool's own side panel

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length, 0); h.write(type, 4, 'latin1'); const t = Buffer.concat([h.subarray(4), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(t)); return Buffer.concat([h, data, c]) }
// the fixture with a text chunk (a made-up secret) after its header, and a payload after IEND
function dirtyPng() {
  const at = 8 + 12 + 13
  return Buffer.concat([FIXTURE.subarray(0, at), chunk('tEXt', Buffer.from('Comment\0SECRET-LOCATION-37.0,-122.5')), chunk('eXIf', Buffer.from('SECRET-EXIF')), FIXTURE.subarray(at), Buffer.from('TRAILING-SECRET-PAYLOAD')])
}
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b }
const seg = (m, data) => Buffer.concat([Buffer.from([0xff, m]), u16(data.length + 2), data])
function jpeg(w, h) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')),
    seg(0xe1, Buffer.from('Exif\0\0SECRET-GPS-AND-SERIAL')),
    seg(0xfe, Buffer.from('SECRET-COMMENT')),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xc0, Buffer.concat([Buffer.from([8]), u16(h), u16(w), Buffer.from([1, 1, 0x11, 0])])),
    seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]),   // entropy-coded data with a stuffed byte and a restart
    Buffer.from([0xff, 0xd9]),
    Buffer.from('TRAILING-SECRET-PAYLOAD'),
  ])
}
const le32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const riff = chunks => { const body = Buffer.concat([Buffer.from('WEBP'), ...chunks]); return Buffer.concat([Buffer.from('RIFF'), le32(body.length), body]) }
const wchunk = (type, data) => Buffer.concat([Buffer.from(type, 'latin1'), le32(data.length), data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)])
function webp(w, h) {
  const vp8x = Buffer.alloc(10); vp8x[0] = 0x08 | 0x04; vp8x.writeUIntLE(w - 1, 4, 3); vp8x.writeUIntLE(h - 1, 7, 3)   // flags: EXIF and XMP present
  return riff([wchunk('VP8X', vp8x), wchunk('VP8L', Buffer.from([0x2f, 0, 0, 0, 0, 1, 2, 3])), wchunk('EXIF', Buffer.from('SECRET-EXIF')), wchunk('XMP ', Buffer.from('SECRET-XMP'))])
}

test('the type comes from the bytes, whatever the file is called', () => {
  assert.equal(sniffType(FIXTURE), 'image/png')
  assert.equal(sniffType(jpeg(10, 10)), 'image/jpeg')
  assert.equal(sniffType(webp(10, 10)), 'image/webp')
  for (const bad of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), Buffer.from('GIF89a......'), Buffer.from('%PDF-1.7'), Buffer.from('MZ\x90\0'), Buffer.from('<html>')]) assert.equal(sniffType(bad), null)
  assert.throws(() => prepare(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), e => e instanceof ImageError && e.status === 415 && /PNG, JPEG or WebP/.test(e.message))
  assert.throws(() => prepare(Buffer.alloc(0)), /empty/)
})

test('a PNG keeps what draws it: size read from the header, text and EXIF chunks and trailing data cut out', () => {
  const r = prepare(dirtyPng())
  assert.equal(r.mime, 'image/png'); assert.equal(r.ext, 'png'); assert.equal(r.w, 340); assert.equal(r.h, 760)
  assert.doesNotMatch(r.bytes.toString('latin1'), /SECRET|tEXt|eXIf/)
  assert.deepEqual(r.bytes, FIXTURE, 'what is left is the original picture, byte for byte')
})

test('a JPEG keeps its scan and tables; EXIF, comments and trailing data are cut out', () => {
  const r = prepare(jpeg(640, 480))
  assert.equal(r.mime, 'image/jpeg'); assert.equal(r.w, 640); assert.equal(r.h, 480)
  const s = r.bytes.toString('latin1')
  assert.doesNotMatch(s, /SECRET|Exif/)
  assert.match(s, /JFIF/)
  assert.deepEqual([...r.bytes.subarray(-2)], [0xff, 0xd9])
  assert.ok(r.bytes.includes(Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56])), 'the entropy-coded data is intact')
})

test('a WebP keeps its bitstream; EXIF and XMP chunks are cut out, their flags cleared, the size written again', () => {
  const r = prepare(webp(300, 200))
  assert.equal(r.mime, 'image/webp'); assert.equal(r.w, 300); assert.equal(r.h, 200)
  const s = r.bytes.toString('latin1')
  assert.doesNotMatch(s, /SECRET|EXIF|XMP/)
  assert.equal(r.bytes.readUInt32LE(4) + 8, r.bytes.length)
  assert.equal(r.bytes[20] & 0x0c, 0, 'the EXIF and XMP flags are off')
  assert.ok(s.includes('VP8L'))
})

test('too big, too many pixels, cut off or damaged: refused with a message the user can act on', () => {
  assert.throws(() => prepare(Buffer.concat([FIXTURE, Buffer.alloc(MAX_BYTES)])), e => e.status === 413 && /limit is 3\.5 MB/.test(e.message) && /crop/.test(e.message))
  assert.throws(() => prepare(jpeg(MAX_SIDE + 1, 100)), e => e.status === 413 && /8000 on a side/.test(e.message))
  assert.throws(() => prepare(jpeg(7000, 7000)), e => e.status === 413)
  assert.throws(() => prepare(FIXTURE.subarray(0, 600)), /cut off or damaged/)
  assert.throws(() => prepare(jpeg(10, 10).subarray(0, 100)), /JPEG/)
  assert.throws(() => prepare(webp(10, 10).subarray(0, 30)), /WebP/)
  assert.throws(() => prepare(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)])), ImageError)
})

test('an unknown chunk is cut out even when it calls itself critical; a small frame header cannot hide a huge one', () => {
  const at = 8 + 12 + 13
  const png = Buffer.concat([FIXTURE.subarray(0, at), chunk('XMPP', Buffer.from('SECRET-IN-A-CRITICAL-CHUNK')), FIXTURE.subarray(at)])
  const r = prepare(png)
  assert.doesNotMatch(r.bytes.toString('latin1'), /SECRET|XMPP/)
  assert.deepEqual(r.bytes, FIXTURE)
  // a JPEG whose first frame header says 65535 by 65535 and a later one 10 by 10
  const j = jpeg(10, 10)
  const sof = Buffer.concat([Buffer.from([0xff, 0xc0]), u16(11), Buffer.from([8]), u16(65535), u16(65535), Buffer.from([1, 1, 0x11, 0])])
  assert.throws(() => prepare(Buffer.concat([j.subarray(0, 2), sof, j.subarray(2)])), e => e.status === 413)
})

test('damaged input of every kind ends in a refusal the user can read, never a crash or a hang', () => {
  let seed = 7
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
  const t0 = performance.now()
  for (const s of [FIXTURE, jpeg(64, 48), webp(30, 20)]) {
    for (let n = 0; n <= Math.min(s.length, 300); n++) { try { prepare(s.subarray(0, n)) } catch (e) { assert.ok(e instanceof ImageError, `cut at ${n}: ${e}`) } }
    for (let i = 0; i < 3000; i++) {
      const b = Buffer.from(s)
      for (let k = 1 + rnd(4); k > 0; k--) b[rnd(Math.min(b.length, 300))] = rnd(256)
      try { prepare(b) } catch (e) { assert.ok(e instanceof ImageError, `mutation ${i}: ${e}`) }
    }
  }
  assert.ok(performance.now() - t0 < 5000)
})
