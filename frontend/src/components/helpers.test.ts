import { describe, it, expect } from "vitest";
import { splitPath } from "./StatusBadge";
import { changeFileKey } from "./Sidebar";
import { commitFileKey } from "./CommitDetailPane";

describe("splitPath", () => {
  it("splits nested paths into dir (with trailing slash) and base", () => {
    expect(splitPath("frontend/src/App.tsx")).toEqual({
      dir: "frontend/src/",
      base: "App.tsx",
    });
  });

  it("returns empty dir for root-level files", () => {
    expect(splitPath("README.md")).toEqual({
      dir: "",
      base: "README.md",
    });
  });
});

describe("changeFileKey", () => {
  it("includes status, optional oldPath, and path", () => {
    expect(
      changeFileKey({
        path: "new.ts",
        oldPath: "old.ts",
        status: "R",
        staged: true,
        unstaged: false,
        rawStatus: "R ",
      })
    ).toBe("R:old.ts:new.ts");

    expect(
      changeFileKey({
        path: "a.ts",
        status: "M",
        staged: false,
        unstaged: true,
        rawStatus: " M",
      })
    ).toBe("M::a.ts");
  });
});

describe("commitFileKey", () => {
  it("includes status, optional oldPath, and path", () => {
    expect(
      commitFileKey({
        path: "dst.go",
        oldPath: "src.go",
        status: "R",
        additions: 1,
        deletions: 1,
        isBinary: false,
      })
    ).toBe("R:src.go:dst.go");
  });
});
