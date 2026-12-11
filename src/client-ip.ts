// Rate-limit keying for a client address (prism#280, ernst finding 12).
//
// An IPv6 client owns a whole /64 (often a /56 or shorter), so keying a limit
// on the full address gives one host billions of buckets, which is no limit.
// The signup limit therefore keys an IPv6 client on its /64 prefix. IPv4, and
// an IPv4-mapped IPv6 address, keep the full IPv4 address.

/** Expand an IPv6 literal into 8 hextets, or null if it does not parse. */
function expandIpv6(ip: string): number[] | null {
  let s = ip.split("%")[0].toLowerCase();
  // Embedded dotted IPv4 tail (::ffff:1.2.3.4) becomes two hextets.
  const dot = s.lastIndexOf(".");
  if (dot !== -1) {
    const colon = s.lastIndexOf(":");
    const v4 = s.slice(colon + 1).split(".");
    if (v4.length !== 4) return null;
    const o = v4.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
    if (o.some((n) => !(n >= 0 && n <= 255))) return null;
    s = `${s.slice(0, colon + 1)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] === "" ? [] : halves[0].split(":");
  const tail = halves.length === 2 ? (halves[1] === "" ? [] : halves[1].split(":")) : [];
  let groups: string[];
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null;
    groups = [...head, ...Array<string>(fill).fill("0"), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out;
}

/**
 * The key a per-client limit buckets on. IPv4: the address. IPv6: "<hextets 1-4>/64".
 * Anything unparseable (including "unknown") is returned as is, so the existing
 * shared "unknown" bucket behaviour is unchanged.
 */
export function limitKeyForIp(ip: string): string {
  if (!ip.includes(":")) return ip;
  const g = expandIpv6(ip);
  if (!g) return ip;
  // ::ffff:a.b.c.d (IPv4-mapped): the client is an IPv4 host.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  }
  return `${g.slice(0, 4).map((x) => x.toString(16)).join(":")}/64`;
}
