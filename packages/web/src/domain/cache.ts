export type CacheOptions<V> = {
  maxEntries: number
  maxBytes: number
  ttlMs: number
  sizeOf: (value: V) => number
  now?: () => number
}

type Entry<V> = { value: V; expiresAt: number; bytes: number }

/** Small in-memory TTL cache bounded by entry count and bytes (oldest inserted goes first). */
export class BoundedTtlCache<V> {
  private readonly entries = new Map<string, Entry<V>>()
  private totalBytes = 0
  private readonly options: CacheOptions<V>

  constructor(options: CacheOptions<V>) {
    this.options = options
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key)
      this.totalBytes -= entry.bytes
      return undefined
    }
    return entry.value
  }

  set(key: string, value: V): void {
    const existing = this.entries.get(key)
    if (existing) {
      this.entries.delete(key)
      this.totalBytes -= existing.bytes
    }
    const bytes = this.options.sizeOf(value)
    if (bytes > this.options.maxBytes || this.options.maxEntries <= 0) return
    const expiresAt =
      this.options.ttlMs === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : this.now() + this.options.ttlMs
    this.entries.set(key, { value, expiresAt, bytes })
    this.totalBytes += bytes
    while (this.entries.size > this.options.maxEntries || this.totalBytes > this.options.maxBytes) {
      const oldest = this.entries.keys().next()
      if (oldest.done) break
      const entry = this.entries.get(oldest.value)!
      this.entries.delete(oldest.value)
      this.totalBytes -= entry.bytes
    }
  }

  has(key: string): boolean {
    return this.get(key) !== undefined
  }

  clear(): void {
    this.entries.clear()
    this.totalBytes = 0
  }

  get size(): number {
    for (const key of [...this.entries.keys()]) this.get(key)
    return this.entries.size
  }

  get bytes(): number {
    return this.totalBytes
  }
}

export type SearchRef = {
  kind: "search"
  query: string
  result: { title: string; url: string; snippet: string; publishedAt?: string | undefined }
}
export type ViewRef = { kind: "view"; url: string }
export type LinkRef = { kind: "link"; url: string }
export type WebRef = SearchRef | ViewRef | LinkRef

/** A short random tag, new for every store, so ids of an earlier store can never match. */
export function newRefTag(): string {
  return Math.random().toString(36).slice(2, 5).padEnd(3, "0")
}

/**
 * Reference ids `<tag>:search0`, `<tag>:view0`, `<tag>:view0.link0`. The tag changes with every
 * store (a new session run, /web clear), so an id still in an old conversation turn reports
 * "unknown reference" instead of silently pointing at another page.
 */
export class RefStore {
  private readonly refs = new Map<string, WebRef>()
  private readonly maxRefs: number
  private readonly linkCounts = new Map<string, number>()
  private searchCount = 0
  private viewCount = 0
  readonly tag: string

  constructor(options: { maxRefs?: number; tag?: string } = {}) {
    this.maxRefs = options.maxRefs ?? 1000
    this.tag = options.tag ?? newRefTag()
  }

  private trim(): void {
    while (this.refs.size > this.maxRefs) {
      const oldest = this.refs.keys().next()
      if (oldest.done) break
      this.refs.delete(oldest.value)
    }
  }

  private add(ref: string, value: WebRef): string {
    this.refs.set(ref, value)
    this.trim()
    return ref
  }

  addSearch(query: string, result: SearchRef["result"]): string {
    return this.add(`${this.tag}:search${this.searchCount++}`, { kind: "search", query, result })
  }

  addView(url: string): string {
    return this.add(`${this.tag}:view${this.viewCount++}`, { kind: "view", url })
  }

  addLink(viewRef: string, url: string): string {
    const next = this.linkCounts.get(viewRef) ?? 0
    this.linkCounts.set(viewRef, next + 1)
    return this.add(`${viewRef}.link${next}`, { kind: "link", url })
  }

  get(ref: string): WebRef | undefined {
    return this.refs.get(ref)
  }

  get size(): number {
    return this.refs.size
  }
}
