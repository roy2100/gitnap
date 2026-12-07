import { describe, it, expect } from "vitest";
import {
  buildSearchRegex,
  findLineMatches,
  splitSpansByMatches,
} from "./diffSearch";
import type { RenderedSpan } from "./highlighter";

describe("buildSearchRegex", () => {
  it("returns null for empty query", () => {
    expect(buildSearchRegex("")).toBeNull();
  });

  it("escapes regex metacharacters and matches case-insensitively", () => {
    const regex = buildSearchRegex("foo[0].bar(baz)?+*^$|\\");
    expect(regex).not.toBeNull();
    expect(regex!.flags).toContain("g");
    expect(regex!.flags).toContain("i");
    expect("FOO[0].BAR(BAZ)?+*^$|\\").toMatch(regex!);
    expect("foox0ybar(baz)").not.toMatch(regex!);
  });
});

describe("findLineMatches", () => {
  it("finds multiple matches with sequential indices and resets lastIndex", () => {
    const regex = buildSearchRegex("foo")!;
    regex.lastIndex = 5;

    const first = findLineMatches("foo bar Foo baz foo", regex, 10);
    expect(first).toEqual([
      { start: 0, end: 3, index: 10 },
      { start: 8, end: 11, index: 11 },
      { start: 16, end: 19, index: 12 },
    ]);

    const second = findLineMatches("no match here", regex, 13);
    expect(second).toEqual([]);
  });

  it("advances past zero-length matches without infinite looping", () => {
    const regex = /(?=a)/g;
    const matches = findLineMatches("aba", regex, 0);
    expect(matches).toEqual([]);
  });
});

describe("splitSpansByMatches", () => {
  it("returns original spans when matches are undefined or empty", () => {
    const spans: RenderedSpan[] = [{ text: "const x = 1;", color: "#111", changed: false }];
    expect(splitSpansByMatches(spans)).toBe(spans);
    expect(splitSpansByMatches(spans, [])).toBe(spans);
  });

  it("splits spans across match boundaries while preserving styles", () => {
    const spans: RenderedSpan[] = [
      { text: "const ", color: "#00f", fontStyle: 1, changed: false },
      { text: "valueName", color: "#222", changed: true },
      { text: " = 1;", color: "#333", changed: false },
    ];
    const matches = [{ start: 6, end: 11, index: 0 }];

    expect(splitSpansByMatches(spans, matches)).toEqual([
      { text: "const ", color: "#00f", fontStyle: 1, changed: false },
      {
        text: "value",
        color: "#222",
        fontStyle: undefined,
        changed: true,
        matchIndex: 0,
        isMatchStart: true,
      },
      {
        text: "Name",
        color: "#222",
        fontStyle: undefined,
        changed: true,
      },
      { text: " = 1;", color: "#333", changed: false },
    ]);
  });

  it("marks isMatchStart only on the first fragment when a match spans multiple spans", () => {
    const spans: RenderedSpan[] = [
      { text: "foo", color: "#111", changed: false },
      { text: "bar", color: "#222", changed: true },
      { text: "baz", color: "#333", changed: false },
    ];
    const matches = [{ start: 1, end: 7, index: 3 }];

    expect(splitSpansByMatches(spans, matches)).toEqual([
      {
        text: "f",
        color: "#111",
        fontStyle: undefined,
        changed: false,
      },
      {
        text: "oo",
        color: "#111",
        fontStyle: undefined,
        changed: false,
        matchIndex: 3,
        isMatchStart: true,
      },
      {
        text: "bar",
        color: "#222",
        fontStyle: undefined,
        changed: true,
        matchIndex: 3,
        isMatchStart: false,
      },
      {
        text: "b",
        color: "#333",
        fontStyle: undefined,
        changed: false,
        matchIndex: 3,
        isMatchStart: false,
      },
      {
        text: "az",
        color: "#333",
        fontStyle: undefined,
        changed: false,
      },
    ]);
  });

  it("handles multiple matches inside a single span", () => {
    const spans: RenderedSpan[] = [{ text: "aa bb aa", color: "#111", changed: false }];
    const matches = [
      { start: 0, end: 2, index: 0 },
      { start: 6, end: 8, index: 1 },
    ];

    expect(splitSpansByMatches(spans, matches)).toEqual([
      {
        text: "aa",
        color: "#111",
        fontStyle: undefined,
        changed: false,
        matchIndex: 0,
        isMatchStart: true,
      },
      {
        text: " bb ",
        color: "#111",
        fontStyle: undefined,
        changed: false,
      },
      {
        text: "aa",
        color: "#111",
        fontStyle: undefined,
        changed: false,
        matchIndex: 1,
        isMatchStart: true,
      },
    ]);
  });
});
