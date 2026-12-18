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

/** Session reference ids: search0, view0, view0.link0. */
export class RefStore {
  private readonly refs = new Map<string, WebRef>()
  private readonly maxRefs: number
  private searchCount = 0
  private viewCount = 0

  constructor(options: { maxRefs?: number } = {}) {
    this.maxRefs = options.maxRefs ?? 1000
  }

  private trim(): void {
    while (this.refs.size > this.maxRefs) {
      const oldest = this.refs.keys().next()
      if (oldest.done) break
      this.refs.delete(oldest.value)
    }
  }

  addSearch(query: string, result: SearchRef["result"]): string {
    const ref = `search${this.searchCount++}`
    this.refs.set(ref, { kind: "search", query, result })
    this.trim()
    return ref
  }

  addView(url: string): string {
    const ref = `view${this.viewCount++}`
    this.refs.set(ref, { kind: "view", url })
    this.trim()
    return ref
  }

  addLink(viewRef: string, url: string): string {
    const match = /^view(\d+)$/.exec(viewRef)
    const ref = `${viewRef}.link${match ? this.linkCount(viewRef) : 0}`
    this.refs.set(ref, { kind: "link", url })
    this.trim()
    return ref
  }

  private readonly linkCounts = new Map<string, number>()
  private linkCount(viewRef: string): number {
    const next = this.linkCounts.get(viewRef) ?? 0
    this.linkCounts.set(viewRef, next + 1)
    return next
  }

  get(ref: string): WebRef | undefined {
    return this.refs.get(ref)
  }

  clear(): void {
    this.refs.clear()
    this.linkCounts.clear()
    this.searchCount = 0
    this.viewCount = 0
  }

  get size(): number {
    return this.refs.size
  }
}
