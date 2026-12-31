import { describe, it, expect } from "vitest";
import {
  buildSearchRegex,
  findLineMatches,
  splitSpansByMatches,
  type RenderedSpan,
} from "./diffSearch";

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
    const spans: RenderedSpan[] = [{ text: "const x = 1;", token: "k", changed: false }];
    expect(splitSpansByMatches(spans)).toBe(spans);
    expect(splitSpansByMatches(spans, [])).toBe(spans);
  });

  it("splits spans across match boundaries while preserving token classes", () => {
    const spans: RenderedSpan[] = [
      { text: "const ", token: "k", changed: false },
      { text: "valueName", token: "p", changed: true },
      { text: " = 1;", changed: false },
    ];
    const matches = [{ start: 6, end: 11, index: 0 }];

    expect(splitSpansByMatches(spans, matches)).toEqual([
      { text: "const ", token: "k", changed: false },
      {
        text: "value",
        token: "p",
        changed: true,
        matchIndex: 0,
        isMatchStart: true,
      },
      {
        text: "Name",
        token: "p",
        changed: true,
      },
      { text: " = 1;", changed: false },
    ]);
  });

  it("marks isMatchStart only on the first fragment when a match spans multiple spans", () => {
    const spans: RenderedSpan[] = [
      { text: "foo", token: "f", changed: false },
      { text: "bar", token: "s", changed: true },
      { text: "baz", token: "n", changed: false },
    ];
    const matches = [{ start: 1, end: 7, index: 3 }];

    expect(splitSpansByMatches(spans, matches)).toEqual([
      {
        text: "f",
        token: "f",
        changed: false,
      },
      {
        text: "oo",
        token: "f",
        changed: false,
        matchIndex: 3,
        isMatchStart: true,
      },
      {
        text: "bar",
        token: "s",
        changed: true,
        matchIndex: 3,
        isMatchStart: false,
      },
      {
        text: "b",
        token: "n",
        changed: false,
        matchIndex: 3,
        isMatchStart: false,
      },
      {
        text: "az",
        token: "n",
        changed: false,
      },
    ]);
  });

  it("handles multiple matches inside a single span", () => {
    const spans: RenderedSpan[] = [{ text: "aa bb aa", token: "s", changed: false }];
    const matches = [
      { start: 0, end: 2, index: 0 },
      { start: 6, end: 8, index: 1 },
    ];

    expect(splitSpansByMatches(spans, matches)).toEqual([
      {
        text: "aa",
        token: "s",
        changed: false,
        matchIndex: 0,
        isMatchStart: true,
      },
      {
        text: " bb ",
        token: "s",
        changed: false,
      },
      {
        text: "aa",
        token: "s",
        changed: false,
        matchIndex: 1,
        isMatchStart: true,
      },
    ]);
  });
});
