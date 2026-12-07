import { describe, it, expect } from "vitest";
import { LRUCache } from "./lruCache";

describe("LRUCache", () => {
  it("evicts the least recently used entry when exceeding maxEntries", () => {
    const cache = new LRUCache<number>(2);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);

    expect(cache.size).toBe(2);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe(2);
    expect(cache.get("c")).toBe(3);
  });

  it("refreshes recency on get and overwrite set", () => {
    const cache = new LRUCache<number>(2);
    cache.set("a", 1);
    cache.set("b", 2);

    expect(cache.get("a")).toBe(1);
    cache.set("c", 3);

    expect(cache.get("a")).toBe(1);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("c")).toBe(3);

    cache.set("a", 10);
    cache.set("d", 4);
    expect(cache.get("a")).toBe(10);
    expect(cache.get("c")).toBeUndefined();
  });

  it("clamps maxEntries to at least 1", () => {
    const cache = new LRUCache<string>(0);
    cache.set("a", "first");
    expect(cache.size).toBe(1);
    expect(cache.get("a")).toBe("first");

    cache.set("b", "second");
    expect(cache.size).toBe(1);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe("second");
  });

  it("invalidates only keys matching a non-empty prefix", () => {
    const cache = new LRUCache<number>(10);
    cache.set("repo1:fileA", 1);
    cache.set("repo1:fileB", 2);
    cache.set("repo2:fileA", 3);

    cache.invalidatePrefix("");
    expect(cache.size).toBe(3);

    cache.invalidatePrefix("repo1:");
    expect(cache.size).toBe(1);
    expect(cache.get("repo1:fileA")).toBeUndefined();
    expect(cache.get("repo2:fileA")).toBe(3);

    cache.delete("repo2:fileA");
    expect(cache.size).toBe(0);

    cache.set("x", 9);
    cache.clear();
    expect(cache.size).toBe(0);
  });
});
