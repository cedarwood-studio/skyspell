// The one address guard for every fetch this machine makes for a model or a page: the share bundler's library fetches
// (share/bundle.ts), the built-in helpers' read_page (agents/research.ts) and a look's picture fetch
// (server/picture-fetch.ts). A connection may go only to a public unicast address; whatever any of them used to refuse,
// all of them refuse. Imports nothing else in src/.
import net from 'node:net'

// Whether an address may be connected to: a public unicast address, nothing else. An IPv4 address carried inside an IPv6
// one (mapped, translated, NAT64's well-known prefix, 6to4) is judged as that IPv4 address.
export function publicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b, c, d] = ip.split('.').map(Number)
    if (a === 0 || a === 10 || a === 127) return false                 // this network, private, loopback
    if (a === 100 && b >= 64 && b <= 127) return false                  // carrier-grade NAT (a cloud metadata address among them)
    if (a === 169 && b === 254) return false                            // link-local, the cloud metadata address among them
    if (a === 172 && b >= 16 && b <= 31) return false                   // private
    if (a === 192 && b === 168) return false                            // private
    if (a === 192 && b === 0) return false                              // IETF protocol assignments, documentation
    if (a === 192 && b === 88 && c === 99) return false                 // 6to4 relay
    if (a === 198 && (b === 18 || b === 19)) return false               // benchmarking
    if (a === 198 && b === 51 && c === 100) return false                // documentation
    if (a === 203 && b === 0 && c === 113) return false                 // documentation
    if (a === 168 && b === 63 && c === 129 && d === 16) return false    // a cloud host's own service address (Azure's)
    if (a >= 224) return false                                          // multicast, reserved, broadcast
    return true
  }
  if (!net.isIPv6(ip)) return false
  const h = expand6(ip)
  if (!h) return false
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
  if (h.slice(0, 5).every(x => x === 0) && h[5] === 0xffff) return publicAddress(v4(h[6], h[7]))                // mapped (::ffff:a.b.c.d)
  if (h.slice(0, 4).every(x => x === 0) && h[4] === 0xffff && h[5] === 0) return publicAddress(v4(h[6], h[7]))  // translated (::ffff:0:a.b.c.d)
  if (h.slice(0, 6).every(x => x === 0)) return false                   // ::, ::1 and the deprecated compatible form (::a.b.c.d)
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every(x => x === 0)) return publicAddress(v4(h[6], h[7]))  // NAT64
  if (h[0] === 0x64 && h[1] === 0xff9b) return false                    // local-use NAT64 (64:ff9b:1::/48) and the rest of 64:ff9b::/32
  if (h[0] === 0x2002) return publicAddress(v4(h[1], h[2]))             // 6to4: the IPv4 address inside
  if ((h[0] & 0xe000) !== 0x2000) return false                          // outside global unicast (2000::/3): discard-only 100::/64,
                                                                        // unique local fc00::/7 (fd00:ec2::254, a metadata address),
                                                                        // link-local, site-local, multicast, unassigned
  if (h[0] === 0x2001 && h[1] < 0x200) return false                     // IETF protocol assignments (2001::/23), Teredo among them
  if (h[0] === 0x2001 && h[1] === 0x0db8) return false                  // documentation
  if (h[0] === 0x3fff && h[1] < 0x1000) return false                    // documentation (3fff::/20)
  return true
}
// an IPv6 address as its eight 16-bit groups (a dotted IPv4 tail becomes the last two), or null
export function expand6(ip: string): number[] | null {
  let s = ip.split('%')[0]
  const m = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s)
  if (m) { const p = m.slice(1).map(Number); if (p.some(x => x > 255)) return null; s = s.slice(0, m.index) + `${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}` }
  const [head, tail] = s.split('::')
  const hs = head ? head.split(':') : [], ts = tail != null && tail ? tail.split(':') : []
  const fill = s.includes('::') ? 8 - hs.length - ts.length : 0
  const all = [...hs, ...Array(Math.max(0, fill)).fill('0'), ...ts]
  if (all.length !== 8 || all.some(g => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null
  return all.map(g => parseInt(g, 16))
}
// host names that are never public, whatever they resolve to
export const PRIVATE_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa)$|^metadata(\.google\.internal)?$/i
