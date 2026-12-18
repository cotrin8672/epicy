import { BlockList, isIP, isIPv4, isIPv6 } from "node:net"

/** Only public HTTPS reads are allowed: no other scheme, and no credentials in the URL. */
export function parseAllowedUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`invalid url: ${raw}`)
  }
  if (url.protocol !== "https:")
    throw new Error(`only https urls are allowed (got ${url.protocol})`)
  if (url.username !== "" || url.password !== "")
    throw new Error("urls with credentials are not allowed")
  return url
}

const blocked = new BlockList()
// Unspecified, private, shared (100.64/10), loopback and link-local (incl. cloud metadata 169.254.169.254).
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(net, bits, "ipv4")
}
// Unspecified, loopback, unique-local and link-local.
for (const [net, bits] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2001::", 32],
  ["2002::", 16],
] as const) {
  blocked.addSubnet(net, bits, "ipv6")
}

/** True for loopback, private, link-local, unique-local, unspecified, or anything that is not an IP. */
export function isBlockedAddress(address: string): boolean {
  const mapped = mappedIPv4(address)
  if (mapped !== undefined) return blocked.check(mapped, "ipv4")
  if (isIPv4(address)) return blocked.check(address, "ipv4")
  if (isIPv6(address)) return blocked.check(address, "ipv6")
  return true
}

// shortcut: only the two textual IPv4-mapped forms (::ffff:a.b.c.d and ::ffff:hhhh:hhhh) are
// recognised; add full IPv6 expansion if a resolver ever returns the expanded form.
export function mappedIPv4(address: string): string | undefined {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address)
  if (dotted?.[1]) return dotted[1]
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address)
  if (!hex?.[1] || !hex[2]) return undefined
  const high = Number.parseInt(hex[1], 16)
  const low = Number.parseInt(hex[2], 16)
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".")
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata",
  "instance-data",
])
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"]

/** Hostnames and IP literals that must never be requested, before DNS resolution. */
export function isBlockedHostname(host: string): boolean {
  const lower = host
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.+$/, "")
  return (
    BLOCKED_HOSTNAMES.has(lower) ||
    BLOCKED_SUFFIXES.some((suffix) => lower.endsWith(suffix)) ||
    (isIP(lower) !== 0 && isBlockedAddress(lower))
  )
}

/** Exact host, any subdomain of a listed host, or "*". */
export function hostMatches(host: string, listed: readonly string[] | undefined): boolean {
  if (!listed) return false
  const lower = host.toLowerCase().replace(/\.+$/, "")
  return listed.some((entry) => {
    const allowed = entry.toLowerCase().replace(/\.+$/, "")
    return allowed === "*" || lower === allowed || lower.endsWith(`.${allowed}`)
  })
}
