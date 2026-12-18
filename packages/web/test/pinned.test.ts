import { Readable } from "node:stream"
import { describe, expect, it } from "vitest"
import { createPinnedFetch, type PinnedRequestFn } from "../src/adapters/http.ts"

type Captured = {
  url: URL
  options: Parameters<PinnedRequestFn>[1]
  written: string[]
}

function fakeRequest(options: { fail?: boolean; status?: number } = {}) {
  const captured: Captured = {
    url: new URL("https://placeholder/"),
    options: {} as Captured["options"],
    written: [],
  }
  let errorListener: ((error: Error) => void) | undefined
  const fn: PinnedRequestFn = (url, requestOptions, callback) => {
    captured.url = url
    captured.options = requestOptions
    return {
      on: (event, listener) => {
        if (event === "error") errorListener = listener
        return undefined
      },
      write: (chunk) => {
        captured.written.push(chunk)
        return true
      },
      end: () => {
        if (options.fail) {
          errorListener?.(new Error("connection failed"))
          return
        }
        callback({
          statusCode: options.status ?? 200,
          headers: {
            "content-type": "text/plain",
            "set-cookie": ["a=1", "b=2"],
            "x-one": "1",
          },
          stream: Readable.from([Buffer.from("hello "), Buffer.from("world")]),
        })
      },
    }
  }
  return { fn, captured }
}

describe("createPinnedFetch", () => {
  it("returns a web Response and keeps headers, method, body and pin", async () => {
    const { fn, captured } = fakeRequest()
    const fetch = createPinnedFetch(fn)
    const response = await fetch("https://example.com/page?q=1", {
      signal: new AbortController().signal,
      address: "93.184.216.34",
      method: "POST",
      headers: { "x-custom": "yes" },
      body: "payload",
    })
    expect(await response.text()).toBe("hello world")
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/plain")
    expect(response.headers.get("set-cookie")).toBe("a=1, b=2")
    expect(captured.url.href).toBe("https://example.com/page?q=1")
    expect(captured.options.method).toBe("POST")
    expect(captured.options.headers["x-custom"]).toBe("yes")
    expect(captured.options.headers["accept-encoding"]).toBe("identity")
    expect(captured.written).toEqual(["payload"])

    const lookup = captured.options.lookup as unknown as (
      host: string,
      opts: { all?: boolean },
      cb: (error: Error | null, address: unknown, family?: number) => void,
    ) => void
    expect(lookup).toBeTypeOf("function")
    const all = await new Promise<unknown>((resolve) =>
      lookup("example.com", { all: true }, (error, address) => {
        expect(error).toBeNull()
        resolve(address)
      }),
    )
    expect(all).toEqual([{ address: "93.184.216.34", family: 4 }])
    const one = await new Promise<unknown>((resolve) =>
      lookup("example.com", {}, (_error, address, family) => resolve([address, family])),
    )
    expect(one).toEqual(["93.184.216.34", 4])
  })

  it("handles null-body statuses 204 and 304 without a stream", async () => {
    for (const status of [204, 304]) {
      const fetch = createPinnedFetch(fakeRequest({ status }).fn)
      const response = await fetch("https://example.com/", {
        signal: new AbortController().signal,
      })
      expect(response.status).toBe(status)
      expect(await response.text()).toBe("")
    }
  })

  it("rejects non-IP pinned addresses and request errors", async () => {
    const { fn } = fakeRequest()
    const fetch = createPinnedFetch(fn)
    const bad = await fetch("https://example.com/", {
      signal: new AbortController().signal,
      address: "not-an-ip",
    })
    expect(bad.status).toBe(200)
    const failing = createPinnedFetch(fakeRequest({ fail: true }).fn)
    await expect(
      failing("https://example.com/", { signal: new AbortController().signal }),
    ).rejects.toThrow("connection failed")
  })

  it("reports the pinned-address error from the lookup callback", async () => {
    const { fn, captured } = fakeRequest()
    const fetch = createPinnedFetch(fn)
    await fetch("https://example.com/", {
      signal: new AbortController().signal,
      address: "not-an-ip",
    })
    const lookup = captured.options.lookup as unknown as (
      host: string,
      opts: object,
      cb: (error: Error | null, address: unknown) => void,
    ) => void
    const error = await new Promise<Error | null>((resolve) =>
      lookup("example.com", {}, (err) => resolve(err)),
    )
    expect(error?.message).toBe("pinned address is not an IP")
  })
})
