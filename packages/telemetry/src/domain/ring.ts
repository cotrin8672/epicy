/** Fixed-capacity ring buffer: old detail records are overwritten, memory stays bounded. */
export class RingBuffer<T> {
  private readonly items: (T | undefined)[]
  private next = 0
  private count = 0

  constructor(private readonly capacity: number) {
    this.items = new Array<T | undefined>(Math.max(0, Math.floor(capacity)))
  }

  push(value: T): void {
    if (this.capacity <= 0) return
    this.items[this.next] = value
    this.next = (this.next + 1) % this.capacity
    this.count = Math.min(this.count + 1, this.capacity)
  }

  values(): T[] {
    if (this.count < this.capacity) return this.items.slice(0, this.count) as T[]
    return [...(this.items.slice(this.next) as T[]), ...(this.items.slice(0, this.next) as T[])]
  }

  clear(): void {
    this.items.fill(undefined)
    this.next = 0
    this.count = 0
  }

  get length(): number {
    return this.count
  }
}
