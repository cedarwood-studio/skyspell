// Screenshots the user attaches: what is accepted, and what is kept of it. The type is decided from the bytes (never
// from a name or a header), the size is read from the file's own header, and the metadata (EXIF with a location or a
// camera's serial number, XMP, text chunks, a trailing payload) is cut out by copying only the chunks and segments
// that draw the picture. Nothing is decoded and nothing is added: no dependency.
// The size cap is set by the strictest host this tool's vision requests can reach. Anthropic's vision guide (platform
// .claude.com/docs/en/build-with-claude/vision, read 2026-12-19) gives the per-image limit as 10 MB base64-encoded on
// the Claude API and 5 MB base64-encoded on Amazon Bedrock; OpenRouter's image docs state no input size limit and
// say the provider may still reject an image outside its own limits, and the vision tier can be routed to a
// provider with the 5 MB one. The image goes out base64-encoded (4/3 larger), so 5 MB encoded is 3.75 MB of file:
// 3.5 MiB (3,670,016 bytes, 4.9 million encoded) is under it whether a "MB" is 10^6 or 2^20 bytes.
export const MAX_BYTES = 3.5 * 1024 * 1024
export const MAX_SIDE = 8000
export const MAX_PIXELS = 40e6
export const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
export const TYPES_SAID = 'PNG, JPEG or WebP'

export class ImageError extends Error {

  declare status: number
  constructor(message: string, status = 400) { super(message); this.status = status }
}

export const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`

export function sniffType(b: Buffer) {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

// PNG: keep the critical chunks and the few ancillary ones that change how it looks; drop text, EXIF, time and the
// rest, and anything after IEND.
const PNG_DRAW = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND'])
const PNG_KEEP = new Set(['sRGB', 'gAMA', 'cHRM', 'iCCP', 'sBIT', 'cICP', 'acTL', 'fcTL', 'fdAT', 'tRNS', 'bKGD'])
function png(b: Buffer) {
  const out = [b.subarray(0, 8)]
  let p = 8, w = 0, h = 0, first = true, ended = false
  while (p + 12 <= b.length) {
    const len = b.readUInt32BE(p), type = b.toString('latin1', p + 4, p + 8)
    if (len > 0x7fffffff || p + 12 + len > b.length) throw new ImageError('That PNG is cut off or damaged.')
    if (first) {
      if (type !== 'IHDR' || len !== 13) throw new ImageError('That PNG is damaged.')
      w = b.readUInt32BE(p + 8); h = b.readUInt32BE(p + 12); first = false
    }
    // only the known chunks: an unknown "critical" one (uppercase first letter) draws nothing a decoder accepts, and
    // could carry anything
    if (PNG_DRAW.has(type) || PNG_KEEP.has(type)) out.push(b.subarray(p, p + 12 + len))
    p += 12 + len
    if (type === 'IEND') { ended = true; break }
  }
  if (!ended || first) throw new ImageError('That PNG is cut off or damaged.')
  return { bytes: Buffer.concat(out), w, h }
}

// JPEG: keep every segment that draws the picture; drop EXIF/XMP (APP1), comments, and the other application
// segments, except the colour profile (APP2 ICC_PROFILE), JFIF (APP0) and Adobe's colour flag (APP14). Anything after
// the last end-of-image marker is dropped.
function jpeg(b: Buffer) {
  const out = [b.subarray(0, 2)]
  let p = 2, w = 0, h = 0, scans = 0, ended = false
  while (p + 2 <= b.length) {
    if (b[p] !== 0xff) throw new ImageError('That JPEG is damaged.')
    const m = b[p + 1]
    if (m === 0xff) { p++; continue }   // fill byte
    if (m === 0xd9) { out.push(Buffer.from([0xff, 0xd9])); ended = true; break }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { out.push(b.subarray(p, p + 2)); p += 2; continue }
    if (p + 4 > b.length) throw new ImageError('That JPEG is cut off.')
    const len = b.readUInt16BE(p + 2)
    if (len < 2 || p + 2 + len > b.length) throw new ImageError('That JPEG is cut off.')
    const seg = b.subarray(p, p + 2 + len)
    const sof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc
    // (a second frame header is checked too: the largest one counts, so a small one cannot hide a huge one)
    if (sof) { if (len < 8) throw new ImageError('That JPEG is damaged.'); h = Math.max(h, b.readUInt16BE(p + 5)); w = Math.max(w, b.readUInt16BE(p + 7)) }
    const data = b.subarray(p + 4, p + 2 + len)
    const app = m >= 0xe0 && m <= 0xef
    const keep = !app || m === 0xe0 || (m === 0xe2 && data.toString('latin1', 0, 11) === 'ICC_PROFILE') || (m === 0xee && data.toString('latin1', 0, 5) === 'Adobe')
    if (m !== 0xfe && keep) out.push(seg)
    p += 2 + len
    if (m === 0xda) {   // a scan: its entropy-coded data runs to the next marker that is not a stuffed byte or a restart
      scans++
      const s = p
      while (p + 1 < b.length && !(b[p] === 0xff && b[p + 1] !== 0x00 && b[p + 1] !== 0xff && !(b[p + 1] >= 0xd0 && b[p + 1] <= 0xd7))) p++
      out.push(b.subarray(s, p))
    }
  }
  if (!ended || !scans || !w || !h) throw new ImageError('That JPEG is cut off or damaged.')
  return { bytes: Buffer.concat(out), w, h }
}

// WebP: keep the chunks that draw it (the header, colour profile, animation, alpha, bitstreams); drop EXIF, XMP and
// anything unknown, clear their flags in the header, and write the file's size again.
const WEBP_KEEP = new Set(['VP8X', 'ICCP', 'ANIM', 'ANMF', 'ALPH', 'VP8 ', 'VP8L'])
function webp(b: Buffer) {
  const total = b.readUInt32LE(4) + 8
  if (total > b.length || total < 20) throw new ImageError('That WebP is cut off or damaged.')
  const chunks = []
  let p = 12, w = 0, h = 0
  while (p + 8 <= total) {
    const type = b.toString('latin1', p, p + 4), len = b.readUInt32LE(p + 4)
    const end = p + 8 + len + (len & 1)
    if (p + 8 + len > total) throw new ImageError('That WebP is cut off or damaged.')
    let chunk = b.subarray(p, Math.min(end, total))
    if (chunk.length < 8 + len + (len & 1)) chunk = Buffer.concat([chunk, Buffer.alloc(8 + len + (len & 1) - chunk.length)])
    const d = b.subarray(p + 8, p + 8 + len)
    if (type === 'VP8X' && len >= 10) { w = (d[4] | (d[5] << 8) | (d[6] << 16)) + 1; h = (d[7] | (d[8] << 8) | (d[9] << 16)) + 1; chunk = Buffer.from(chunk); chunk[8] &= ~0x0c }
    else if (type === 'VP8L' && len >= 5 && d[0] === 0x2f && !w) { w = (d[1] | ((d[2] & 0x3f) << 8)) + 1; h = ((d[2] >> 6) | (d[3] << 2) | ((d[4] & 0x0f) << 10)) + 1 }
    else if (type === 'VP8 ' && len >= 10 && d[3] === 0x9d && d[4] === 0x01 && d[5] === 0x2a && !w) { w = d.readUInt16LE(6) & 0x3fff; h = d.readUInt16LE(8) & 0x3fff }
    if (WEBP_KEEP.has(type)) chunks.push(chunk)
    p = end
  }
  if (!w || !h || !chunks.some(c => ['VP8 ', 'VP8L', 'ANMF'].includes(c.toString('latin1', 0, 4)))) throw new ImageError('That WebP is cut off or damaged.')
  const body = Buffer.concat(chunks)
  const head = Buffer.alloc(12)
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(4 + body.length, 4); head.write('WEBP', 8, 'latin1')
  return { bytes: Buffer.concat([head, body]), w, h }
}

// One upload: its type from its bytes, its size from its header, and the bytes to keep. Throws an ImageError whose
// message is said to the user as it is.
export function prepare(b: unknown) {
  if (!Buffer.isBuffer(b) || !b.length) throw new ImageError('That upload was empty.')
  if (b.length > MAX_BYTES) throw new ImageError(`That image is ${mb(b.length)}; the limit is ${mb(MAX_BYTES)}. Take a smaller screenshot, or crop it to the part that matters.`, 413)
  const mime = sniffType(b)
  if (!mime) throw new ImageError(`Only ${TYPES_SAID} images can be used (this file is something else, whatever its name says).`, 415)
  const r = mime === 'image/png' ? png(b) : mime === 'image/jpeg' ? jpeg(b) : webp(b)
  if (r.w < 1 || r.h < 1 || r.w > MAX_SIDE || r.h > MAX_SIDE || r.w * r.h > MAX_PIXELS) throw new ImageError(`That image is ${r.w} by ${r.h} pixels; it can be up to ${MAX_SIDE} on a side and ${MAX_PIXELS / 1e6} million pixels in all. Take a smaller screenshot.`, 413)
  return { mime, ext: TYPES[mime], bytes: r.bytes, w: r.w, h: r.h }
}
