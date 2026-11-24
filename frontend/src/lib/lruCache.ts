/**
 * Minimal insertion-order LRU cache for immutable, synchronously-readable
 * frontend caches. Backed by a `Map` whose iteration order is insertion
 * order: `get` re-inserts to mark recency, `set` evicts the oldest entries
 * while the size exceeds the bound.
 */
export class LRUCache<V> {
  private readonly maxEntries: number;
  private readonly map = new Map<string, V>();

  constructor(maxEntries: number) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  get size(): number {
    return this.map.size;
  }

  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) {
      return undefined;
    }
    // Refresh recency.
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    }
    this.map.set(key, value);
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next();
      if (oldest.done) {
        break;
      }
      this.map.delete(oldest.value);
    }
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  /** Drop every entry whose key starts with `prefix` (e.g. a removed repo). */
  invalidatePrefix(prefix: string): void {
    if (prefix === "") {
      return;
    }
    for (const key of this.map.keys()) {
      if (key.startsWith(prefix)) {
        this.map.delete(key);
      }
    }
  }

  clear(): void {
    this.map.clear();
  }
}
