import { BlockList, isIP } from "node:net"

const blocked = new BlockList()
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

export function mappedIPv4(address: string): string | undefined {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address)
  if (dotted?.[1]) return dotted[1]
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address)
  if (!hex?.[1] || !hex[2]) return undefined
  const high = Number.parseInt(hex[1], 16)
  const low = Number.parseInt(hex[2], 16)
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".")
}

/** True for loopback, private, link-local, unique-local, unspecified or non-IP input. */
export function isPrivateAddress(address: string): boolean {
  const mapped = mappedIPv4(address)
  if (mapped !== undefined) return blocked.check(mapped, "ipv4")
  if (isIP(address) === 4) return blocked.check(address, "ipv4")
  if (isIP(address) === 6) return blocked.check(address, "ipv6")
  return true
}

const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"]
const METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata",
  "instance-data",
  "100.100.100.200",
  "fd00:ec2::254",
])

function normalizeHost(host: string): string {
  return host
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1")
    .replace(/\.+$/, "")
}

export function isCloudMetadataHost(host: string): boolean {
  return METADATA_HOSTS.has(normalizeHost(host))
}

/** Local-network names and addresses that must never be fetched, in either mode. */
export function isLocalNetworkHost(host: string): boolean {
  const lower = normalizeHost(host)
  return (
    lower === "localhost" ||
    LOCAL_SUFFIXES.some((suffix) => lower.endsWith(suffix)) ||
    (isIP(lower) !== 0 && isPrivateAddress(lower))
  )
}

export type ParsedWebUrl = { host: string; url: string }

/** Only https URLs without credentials are valid fetch targets. */
export function parseWebUrl(raw: string): ParsedWebUrl | undefined {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return undefined
  return { host: normalizeHost(url.hostname), url: url.href }
}

/** Exact host, any subdomain of a listed host, or "*". */
export function hostMatches(host: string, listed: readonly string[] | undefined): boolean {
  if (!listed) return false
  const lower = host.toLowerCase()
  return listed.some((entry) => {
    const allowed = normalizeHost(entry)
    return allowed === "*" || lower === allowed || lower.endsWith(`.${allowed}`)
  })
}
