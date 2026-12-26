import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, signal } from "underreact";
import type {
  ChangedFile,
  CommitSummary,
} from "../../bindings/gitnap/internal/git/models";
import { Sidebar, changeFileKey, type SidebarTab } from "./Sidebar";

function setInputValue(
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string
) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const SAMPLE_CHANGES: ChangedFile[] = [
  {
    path: "src/App.tsx",
    status: "M",
    staged: true,
    unstaged: false,
    rawStatus: "M ",
  },
  {
    path: "src/components/DiffView.tsx",
    status: "M",
    staged: false,
    unstaged: true,
    rawStatus: " M",
  },
  {
    path: "README.md",
    status: "?",
    staged: false,
    unstaged: true,
    rawStatus: "??",
  },
];

const SAMPLE_COMMITS: CommitSummary[] = [
  {
    hash: "aaaa1111",
    shortHash: "aaaa111",
    subject: "feat: initial commit",
    author: "Roy",
    email: "roy@example.com",
    dateISO: "2026-12-26T14:00:00Z",
    relativeDate: "2m ago",
    unpushed: true,
  },
  {
    hash: "bbbb2222",
    shortHash: "bbbb222",
    subject: "chore: setup repo",
    author: "Roy",
    email: "roy@example.com",
    dateISO: "2026-12-26T13:00:00Z",
    relativeDate: "1h ago",
    unpushed: false,
  },
];

describe("Sidebar", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  function setupSidebar(initialTab: SidebarTab = "changes") {
    const width = signal(280);
    const activeTab = signal<SidebarTab>(initialTab);
    const changes = signal<ChangedFile[]>(SAMPLE_CHANGES);
    const changesFilter = signal("");
    const selectedChangeKey = signal(changeFileKey(SAMPLE_CHANGES[0]));
    const uncheckedKeys = signal<Set<string>>(new Set());
    const commitSummary = signal("");
    const commitDescription = signal("");
    const isCommitting = signal(false);
    const currentBranch = signal("main");
    const isDetached = signal(false);
    const commits = signal<CommitSummary[]>(SAMPLE_COMMITS);
    const incomingCommits = signal<CommitSummary[]>([
      {
        hash: "cccc3333",
        shortHash: "cccc333",
        subject: "fix: remote hotfix",
        author: "Alice",
        email: "alice@example.com",
        dateISO: "2026-12-26T14:05:00Z",
        relativeDate: "5m ago",
        unpushed: false,
      },
    ]);
    const upstreamName = signal("origin/main");
    const aheadCount = signal(1);
    const commitFilter = signal("");
    const selectedCommitHash = signal(SAMPLE_COMMITS[0].hash);
    const hasMoreCommits = signal(false);
    const loadingMoreCommits = signal(false);
    const hasCommits = signal(true);

    const onSelectChange = vi.fn((f: ChangedFile) => {
      selectedChangeKey.set(changeFileKey(f));
    });
    const onToggleFileCheck = vi.fn((key: string) => {
      uncheckedKeys.update((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    });
    const onToggleAllCheck = vi.fn(() => {
      const list = changes.peek();
      uncheckedKeys.update((prev) =>
        list.every((f) => !prev.has(changeFileKey(f)))
          ? new Set(list.map(changeFileKey))
          : new Set()
      );
    });
    const onCommit = vi.fn();
    const onSelectCommit = vi.fn((h: string) => selectedCommitHash.set(h));
    const onFocusCommitFiles = vi.fn();

    const unmount = mount(
      container,
      <Sidebar
        width={width}
        activeTab={activeTab}
        onTabChange={(t) => activeTab.set(t)}
        changes={changes}
        changesFilter={changesFilter}
        onChangesFilterChange={(q) => changesFilter.set(q)}
        selectedChangeKey={selectedChangeKey}
        onSelectChange={onSelectChange}
        uncheckedKeys={uncheckedKeys}
        onToggleFileCheck={onToggleFileCheck}
        onToggleAllCheck={onToggleAllCheck}
        commitSummary={commitSummary}
        onCommitSummaryChange={(v) => commitSummary.set(v)}
        commitDescription={commitDescription}
        onCommitDescriptionChange={(v) => commitDescription.set(v)}
        onCommit={onCommit}
        isCommitting={isCommitting}
        currentBranch={currentBranch}
        isDetached={isDetached}
        commits={commits}
        incomingCommits={incomingCommits}
        upstreamName={upstreamName}
        aheadCount={aheadCount}
        commitFilter={commitFilter}
        onCommitFilterChange={(q) => commitFilter.set(q)}
        selectedCommitHash={selectedCommitHash}
        onSelectCommit={onSelectCommit}
        hasMoreCommits={hasMoreCommits}
        loadingMoreCommits={loadingMoreCommits}
        onLoadMoreCommits={vi.fn()}
        hasCommits={hasCommits}
        onHistoryListEl={vi.fn()}
        onFocusCommitFiles={onFocusCommitFiles}
      />
    );

    return {
      activeTab,
      changesFilter,
      uncheckedKeys,
      commitSummary,
      onSelectChange,
      onToggleFileCheck,
      onToggleAllCheck,
      onCommit,
      onSelectCommit,
      onFocusCommitFiles,
      unmount,
    };
  }

  it("filters changes, tracks master checkbox indeterminate state, and submits on Cmd+Enter", () => {
    const { onCommit, unmount } = setupSidebar("changes");

    expect(container.querySelectorAll(".file-row")).toHaveLength(3);

    const masterCheckbox = container.querySelector<HTMLInputElement>(
      ".changes-select-bar input[type='checkbox']"
    )!;
    expect(masterCheckbox.checked).toBe(true);
    expect(masterCheckbox.indeterminate).toBe(false);

    // Uncheck first file -> master checkbox becomes indeterminate
    const rowCheckboxes = container.querySelectorAll<HTMLInputElement>(
      ".file-row input[type='checkbox']"
    );
    rowCheckboxes[0].dispatchEvent(new Event("change", { bubbles: true }));
    expect(masterCheckbox.checked).toBe(false);
    expect(masterCheckbox.indeterminate).toBe(true);
    expect(container.querySelector(".changes-select-count")?.textContent).toBe(
      "2 / 3 files"
    );

    // Filter files
    const filterInput = container.querySelector<HTMLInputElement>(
      'input[placeholder="Filter changed files..."]'
    )!;
    setInputValue(filterInput, "DiffView");
    expect(container.querySelectorAll(".file-row")).toHaveLength(1);

    // Clear filter
    container.querySelector<HTMLButtonElement>(".filter-clear")!.click();
    expect(container.querySelectorAll(".file-row")).toHaveLength(3);

    // Commit button disabled until summary is typed
    const submitBtn = container.querySelector<HTMLButtonElement>(
      ".commit-submit-btn"
    )!;
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.textContent).toBe("Commit to main");

    const summaryInput = container.querySelector<HTMLInputElement>(
      ".commit-summary-input"
    )!;
    setInputValue(summaryInput, "feat: add UI tests");
    expect(submitBtn.disabled).toBe(false);

    // Cmd+Enter triggers commit
    summaryInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true })
    );
    expect(onCommit).toHaveBeenCalledTimes(1);

    unmount();
  });

  it("supports keyboard navigation in Changes and History tabs", () => {
    const { onSelectChange, onFocusCommitFiles, unmount } = setupSidebar("changes");

    const listbox = container.querySelector<HTMLDivElement>(".sidebar-list")!;
    listbox.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
    expect(onSelectChange).toHaveBeenLastCalledWith(SAMPLE_CHANGES[1]);

    listbox.dispatchEvent(
      new KeyboardEvent("keydown", { key: "End", bubbles: true })
    );
    expect(onSelectChange).toHaveBeenLastCalledWith(SAMPLE_CHANGES[2]);

    // Switch to History tab
    const tabs = container.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs[1].click();

    // Incoming commits section visible and collapsible
    expect(container.querySelectorAll(".incoming-row")).toHaveLength(1);
    container.querySelector<HTMLButtonElement>(".incoming-header")!.click();
    expect(container.querySelectorAll(".incoming-row")).toHaveLength(0);

    // ArrowRight on history list focuses commit files pane
    const historyList = container.querySelector<HTMLDivElement>(".sidebar-list")!;
    historyList.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
    );
    expect(onFocusCommitFiles).toHaveBeenCalledTimes(1);

    unmount();
  });
});
