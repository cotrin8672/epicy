import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import {
  hostMatches,
  isBlockedAddress,
  isBlockedHostname,
  mappedIPv4,
  parseAllowedUrl,
} from "../src/domain/url.ts"

describe("parseAllowedUrl", () => {
  it("accepts https", async () => {
    expect(parseAllowedUrl("https://example.com/a?b=1").href).toBe("https://example.com/a?b=1")
  })
  it.each([
    ["http://example.com/", "only https"],
    ["file:///etc/passwd", "only https"],
    ["data:text/plain,hi", "only https"],
    ["https://user:secret@example.com/", "credentials"],
    ["https://token@example.com/", "credentials"],
    ["not a url", "invalid url"],
  ])("refuses %s", (url, message) => {
    expect(() => parseAllowedUrl(url)).toThrow(message)
  })
})

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "100.64.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "0.0.0.0",
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::FFFF:192.168.1.1",
    "::ffff:7f00:1",
    "not-an-ip",
    "198.18.0.1",
    "224.0.0.1",
    "240.0.0.1",
    "64:ff9b::a00:1",
    "::7f00:1",
    "2001::1",
    "2002:7f00:1::",
  ])("blocks %s", (address) => {
    expect(isBlockedAddress(address)).toBe(true)
  })
  it.each([
    "93.184.216.34",
    "8.8.8.8",
    "172.15.255.255",
    "172.32.0.1",
    "192.167.1.1",
    "2001:4860:4860::8888",
    "::ffff:8.8.8.8",
  ])("allows %s", (address) => {
    expect(isBlockedAddress(address)).toBe(false)
  })
})

const octet = fc.integer({ min: 0, max: 255 })
const hex = (min: number, max: number) => fc.integer({ min, max }).map((n) => n.toString(16))

describe("isBlockedAddress properties", () => {
  it("blocks every address in the private IPv4 ranges, also IPv4-mapped", async () => {
    await fc.assert(
      fc.property(octet, octet, octet, fc.integer({ min: 16, max: 31 }), (a, b, c, x) => {
        for (const ip of [
          `127.${a}.${b}.${c}`,
          `10.${a}.${b}.${c}`,
          `172.${x}.${a}.${b}`,
          `192.168.${a}.${b}`,
          `169.254.${a}.${b}`,
        ]) {
          expect(isBlockedAddress(ip)).toBe(true)
          expect(isBlockedAddress(`::ffff:${ip}`)).toBe(true)
        }
      }),
    )
  })
  it("blocks every unique-local and link-local IPv6 address", async () => {
    await fc.assert(
      fc.property(
        hex(0xfc00, 0xfdff),
        hex(0xfe80, 0xfebf),
        hex(0, 0xffff),
        (ula, linkLocal, tail) => {
          expect(isBlockedAddress(`${ula}:${tail}::1`)).toBe(true)
          expect(isBlockedAddress(`${linkLocal}:${tail}::1`)).toBe(true)
        },
      ),
    )
  })
})

describe("hostMatches", () => {
  it("matches exact hosts, subdomains, wildcard and ignores trailing dots/case", () => {
    expect(hostMatches("example.com", ["example.com"])).toBe(true)
    expect(hostMatches("docs.example.com", ["example.com"])).toBe(true)
    expect(hostMatches("Docs.Example.COM", ["EXAMPLE.com"])).toBe(true)
    expect(hostMatches("example.com.", ["example.com"])).toBe(true)
    expect(hostMatches("evil-example.com", ["example.com"])).toBe(false)
    expect(hostMatches("anything", ["*"])).toBe(true)
    expect(hostMatches("anything", ["*."])).toBe(true)
    expect(hostMatches("x", undefined)).toBe(false)
    expect(hostMatches("x", [])).toBe(false)
  })
})

describe("hostname and mapped address helpers", () => {
  it("blocks bracketed/trailing-dot metadata and local names, and maps IPv4-in-IPv6", () => {
    expect(isBlockedHostname("metadata.google.internal.")).toBe(true)
    expect(isBlockedHostname("[::1]")).toBe(true)
    expect(isBlockedHostname("x[::1]")).toBe(false)
    expect(isBlockedHostname("[example.com]")).toBe(false)
    expect(mappedIPv4("::ffff:127.0.0.1")).toBe("127.0.0.1")
    expect(mappedIPv4("::ffff:7f00:1")).toBe("127.0.0.1")
    expect(mappedIPv4("x::ffff:127.0.0.1")).toBeUndefined()
    expect(mappedIPv4("::ffff:abcd")).toBeUndefined()
  })
})
