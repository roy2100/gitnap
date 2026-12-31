import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, signal } from "underreact";
import type { DiffResult } from "../../bindings/gitnap/internal/git/models";
import { DiffView, type DiffViewMode } from "./DiffView";

vi.mock("../lib/highlighter", () => ({
  getCachedHighlight: () => null,
  subscribeHighlightDiffHunks: () => () => {},
}));

function setInputValue(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const SAMPLE_DIFF: DiffResult = {
  path: "src/app.ts",
  oldPath: "src/app.ts",
  status: "M",
  isBinary: false,
  isTooLarge: false,
  byteSize: 120,
  lineCount: 4,
  additions: 2,
  deletions: 1,
  hunks: [
    {
      header: "@@ -1,3 +1,4 @@",
      oldStart: 1,
      oldCount: 3,
      newStart: 1,
      newCount: 4,
      lines: [
        { type: "context", oldLine: 1, newLine: 1, content: "const alpha = 1;" },
        { type: "del", oldLine: 2, newLine: 0, content: "const beta = alpha;" },
        { type: "add", oldLine: 0, newLine: 2, content: "const beta = alpha + 1;" },
        { type: "add", oldLine: 0, newLine: 3, content: "export { alpha, beta };" },
      ],
    },
  ],
};

describe("DiffView", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  function setupDiffView(initialDiff: DiffResult | null = SAMPLE_DIFF) {
    const diff = signal<DiffResult | null>(initialDiff);
    const loading = signal(false);
    const error = signal("");
    const viewMode = signal<DiffViewMode>("unified");
    const ignoreWhitespace = signal(false);
    const scrollResetKey = signal("repo:changes:src/app.ts");

    const onChangeViewMode = vi.fn((mode: DiffViewMode) => viewMode.set(mode));
    const onToggleIgnoreWhitespace = vi.fn(() =>
      ignoreWhitespace.update((v) => !v)
    );
    const onForceLoad = vi.fn();

    const unmount = mount(
      container,
      <DiffView
        diff={diff}
        loading={loading}
        error={error}
        viewMode={viewMode}
        ignoreWhitespace={ignoreWhitespace}
        onChangeViewMode={onChangeViewMode}
        onToggleIgnoreWhitespace={onToggleIgnoreWhitespace}
        onForceLoad={onForceLoad}
        scrollResetKey={scrollResetKey}
      />
    );

    return {
      diff,
      loading,
      error,
      viewMode,
      ignoreWhitespace,
      onChangeViewMode,
      onToggleIgnoreWhitespace,
      onForceLoad,
      unmount,
    };
  }

  it("renders unified and split diff tables and toggles settings popover", () => {
    const { onChangeViewMode, onToggleIgnoreWhitespace, unmount } =
      setupDiffView();

    expect(container.querySelector(".diff-filepath")?.textContent).toContain(
      "app.ts"
    );
    expect(container.querySelector(".stat-add")?.textContent).toBe("+2");
    expect(container.querySelector(".stat-del")?.textContent).toBe("-1");
    expect(container.querySelector(".diff-table-split")).toBeNull();

    // Switch to Split via header segmented control
    const splitBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".diff-mode-btn")
    ).find((b) => b.textContent?.trim() === "Split")!;
    splitBtn.click();
    expect(onChangeViewMode).toHaveBeenCalledWith("split");
    expect(container.querySelector(".diff-table-split")).not.toBeNull();

    // Open settings popover and toggle whitespace checkbox
    container
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Diff display settings"]'
      )!
      .click();
    const popover = container.querySelector(".diff-settings-popover")!;
    expect(popover).not.toBeNull();

    const wsCheckbox = popover.querySelector<HTMLInputElement>(
      'input[type="checkbox"]'
    )!;
    wsCheckbox.dispatchEvent(new Event("change", { bubbles: true }));
    expect(onToggleIgnoreWhitespace).toHaveBeenCalledTimes(1);

    // Escape closes settings popover
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(container.querySelector(".diff-settings-popover")).toBeNull();

    unmount();
  });

  it("supports Cmd+F search, match count navigation, Escape close, and cleanup on unmount", () => {
    const { unmount } = setupDiffView();

    expect(container.querySelector(".diff-search-box")).toBeNull();

    // Cmd+F opens search
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", metaKey: true, cancelable: true })
    );
    const searchInput = container.querySelector<HTMLInputElement>(
      ".diff-search-input"
    )!;
    expect(searchInput).not.toBeNull();

    // "alpha" appears 4 times across the 4 lines
    setInputValue(searchInput, "alpha");
    const countEl = () => container.querySelector(".diff-search-count")?.textContent;
    expect(countEl()).toBe("1 / 4");

    // Enter advances match
    searchInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
    expect(countEl()).toBe("2 / 4");

    // Shift+Enter goes back
    searchInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        shiftKey: true,
        bubbles: true,
      })
    );
    expect(countEl()).toBe("1 / 4");

    // Cmd+G advances match globally
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "g", metaKey: true, cancelable: true })
    );
    expect(countEl()).toBe("2 / 4");

    // Escape closes search
    searchInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    expect(container.querySelector(".diff-search-box")).toBeNull();

    // Unmount cleans up window keydown listener
    unmount();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", metaKey: true, cancelable: true })
    );
    expect(container.querySelector(".diff-search-box")).toBeNull();
  });

  it("handles too-large, binary, error, and empty states", () => {
    const { diff, error, onForceLoad, unmount } = setupDiffView({
      ...SAMPLE_DIFF,
      isTooLarge: true,
      hunks: [],
    });

    expect(container.textContent).toContain("Large diff hidden");
    const loadBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Load anyway"
    )!;
    loadBtn.click();
    expect(onForceLoad).toHaveBeenCalledTimes(1);

    diff.set({ ...SAMPLE_DIFF, isBinary: true, hunks: [] });
    expect(container.textContent).toContain("Binary file");

    error.set("git diff exited with status 128");
    expect(container.textContent).toContain("Failed to load diff");
    expect(container.textContent).toContain("git diff exited with status 128");

    error.set("");
    diff.set(null);
    expect(container.textContent).toContain("No file selected");

    unmount();
  });

  it("renders strictly one ImageDiffView when switching between two image diffs", () => {
    const imgDiffA: DiffResult = {
      ...SAMPLE_DIFF,
      path: "a.png",
      oldPath: "a.png",
      isBinary: true,
      hunks: [],
      imageDiff: {
        old: { dataURL: "data:image/png;base64,AAA", byteSize: 100, mimeType: "image/png" },
        new: { dataURL: "data:image/png;base64,BBB", byteSize: 200, mimeType: "image/png" },
        tooLarge: false,
        maxBytes: 10 * 1024 * 1024,
      },
    };
    const imgDiffB: DiffResult = {
      ...SAMPLE_DIFF,
      path: "b.ico",
      oldPath: "b.ico",
      isBinary: true,
      hunks: [],
      imageDiff: {
        old: { dataURL: "data:image/x-icon;base64,CCC", byteSize: 300, mimeType: "image/x-icon" },
        new: { dataURL: "data:image/x-icon;base64,DDD", byteSize: 400, mimeType: "image/x-icon" },
        tooLarge: false,
        maxBytes: 10 * 1024 * 1024,
      },
    };

    const { diff, unmount } = setupDiffView(imgDiffA);
    expect(container.querySelectorAll(".image-diff-scroll")).toHaveLength(1);
    expect(container.querySelector("img")?.getAttribute("draggable")).toBe("false");

    diff.set(imgDiffB);
    expect(container.querySelectorAll(".image-diff-scroll")).toHaveLength(1);
    expect(container.textContent).toContain("400 B");
    expect(container.textContent).not.toContain("200 B");

    unmount();
  });

  function mockScrollViewport(width = 800, height = 600) {
    const cwSpy = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(width);
    const chSpy = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(height);
    return () => {
      cwSpy.mockRestore();
      chSpy.mockRestore();
    };
  }

  it("keeps .diff-scroll mounted across diff switches and same-file updates", async () => {
    vi.useFakeTimers();
    const restoreViewport = mockScrollViewport();
    try {
      const { diff, unmount } = setupDiffView(SAMPLE_DIFF);
      await Promise.resolve();

      const scrollElBefore = container.querySelector(".diff-scroll");
      expect(scrollElBefore).not.toBeNull();
      expect(container.textContent).toContain("const beta = alpha + 1;");

      // Simulate an external agent writing new content to the same file
      const updatedSameFile: DiffResult = {
        ...SAMPLE_DIFF,
        additions: 1,
        deletions: 0,
        hunks: [
          {
            header: "@@ -1,2 +1,3 @@",
            oldStart: 1,
            oldCount: 2,
            newStart: 1,
            newCount: 3,
            lines: [
              { type: "context", oldLine: 1, newLine: 1, content: "const alpha = 1;" },
              { type: "add", oldLine: 0, newLine: 2, content: "const gamma = 42;" },
            ],
          },
        ],
      };

      diff.set(updatedSameFile);
      vi.advanceTimersByTime(40);
      await Promise.resolve();

      const scrollElAfter = container.querySelector(".diff-scroll");
      expect(scrollElAfter).toBe(scrollElBefore);
      expect(container.textContent).toContain("const gamma = 42;");
      expect(container.textContent).not.toContain("const beta = alpha + 1;");

      unmount();
    } finally {
      restoreViewport();
      vi.useRealTimers();
    }
  });

  it("recovers from empty/no-hunks state back to a populated diff without rendering blank", async () => {
    const restoreViewport = mockScrollViewport();
    try {
      const { diff, unmount } = setupDiffView(null);
      expect(container.querySelector(".diff-scroll")).toBeNull();
      expect(container.textContent).toContain("No file selected");

      diff.set({ ...SAMPLE_DIFF, hunks: [], message: "No textual changes" });
      expect(container.textContent).toContain("No textual diff");

      diff.set(SAMPLE_DIFF);
      await Promise.resolve();

      expect(container.querySelector(".diff-scroll")).not.toBeNull();
      expect(container.querySelectorAll(".diff-line-row").length).toBeGreaterThan(0);
      expect(container.textContent).toContain("export { alpha, beta };");

      unmount();
    } finally {
      restoreViewport();
    }
  });
});
