import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, signal } from "underreact";
import type {
  BranchInfo,
  BranchList,
  RepoInfo,
} from "../../bindings/gitnap/internal/git/models";
import type { RepoEntry } from "../../bindings/gitnap/internal/store/models";
import { TopBar, type SyncAction } from "./TopBar";

function setInputValue(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function makeRepoInfo(overrides: Partial<RepoInfo> = {}): RepoInfo {
  return {
    path: "/repos/gitnap",
    name: "gitnap",
    branch: "main",
    isDetached: false,
    hasCommits: true,
    changedCount: 0,
    sync: {
      remote: "origin",
      upstream: "origin/main",
      hasUpstream: true,
      ahead: 0,
      behind: 0,
    },
    ...overrides,
  };
}

describe("TopBar", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  function setupTopBar() {
    const repos = signal<RepoEntry[]>([
      { name: "gitnap", path: "/repos/gitnap", addedAt: "2026-12-26T00:00:00Z" },
      { name: "underreact", path: "/repos/underreact", addedAt: "2026-12-26T00:00:00Z" },
    ]);
    const activeRepoPath = signal("/repos/gitnap");
    const repoInfo = signal<RepoInfo | null>(makeRepoInfo());
    const branchList = signal<BranchList | null>({
      current: "main",
      defaultBranch: "main",
      branches: [
        { name: "main", isCurrent: true, lastActive: "1m ago", lastActiveAt: 1700000100 },
        { name: "feat/ui-tests", isCurrent: false, lastActive: "10m ago", lastActiveAt: 1700000000 },
      ],
    });
    const isRefreshing = signal(false);
    const syncAction = signal<SyncAction>(null);
    const lastRefreshedAt = signal<Date | null>(null);
    const activityOpen = signal(false);

    const callbacks = {
      onToggleActivity: vi.fn(),
      onSelectRepo: vi.fn(),
      onRemoveRepo: vi.fn(),
      onOpenAddRepo: vi.fn(),
      onRefresh: vi.fn(),
      onSwitchBranch: vi.fn(),
      onRequestDeleteBranch: vi.fn(),
      onFetch: vi.fn(),
      onPull: vi.fn(),
      onPush: vi.fn(),
    };

    const unmount = mount(
      container,
      <TopBar
        repos={repos}
        activeRepoPath={activeRepoPath}
        repoInfo={repoInfo}
        branchList={branchList}
        isRefreshing={isRefreshing}
        syncAction={syncAction}
        lastRefreshedAt={lastRefreshedAt}
        activityOpen={activityOpen}
        {...callbacks}
      />
    );

    return {
      repos,
      activeRepoPath,
      repoInfo,
      branchList,
      isRefreshing,
      syncAction,
      activityOpen,
      callbacks,
      unmount,
    };
  }

  it("filters, selects, and removes repositories in the repo popover", () => {
    const { callbacks, unmount } = setupTopBar();

    const repoBtn = container.querySelector<HTMLButtonElement>(".topbar-pill-repo")!;
    expect(repoBtn.textContent).toContain("gitnap");

    repoBtn.click();
    const popover = container.querySelector('.repo-popover[aria-label="Repositories"]');
    expect(popover).not.toBeNull();
    expect(popover!.querySelectorAll(".repo-popover-item")).toHaveLength(2);

    const searchInput = popover!.querySelector<HTMLInputElement>("input")!;
    setInputValue(searchInput, "under");
    expect(popover!.querySelectorAll(".repo-popover-item")).toHaveLength(1);

    // Click remove button without selecting the repo
    popover!.querySelector<HTMLButtonElement>(".repo-remove-btn")!.click();
    expect(callbacks.onRemoveRepo).toHaveBeenCalledWith("/repos/underreact");
    expect(callbacks.onSelectRepo).not.toHaveBeenCalled();

    // Clicking the row selects repo and closes popover
    popover!.querySelector<HTMLElement>(".repo-popover-item")!.click();
    expect(callbacks.onSelectRepo).toHaveBeenCalledWith("/repos/underreact");
    expect(container.querySelector(".repo-popover")).toBeNull();

    unmount();
  });

  it("opens branch popover, switches branch, and requests branch deletion", () => {
    const { callbacks, unmount } = setupTopBar();

    container.querySelector<HTMLButtonElement>(".topbar-pill-branch")!.click();
    const popover = container.querySelector(".branch-popover")!;
    expect(popover).not.toBeNull();
    expect(popover.textContent).toContain("Default Branch");
    expect(popover.textContent).toContain("Other Branches");

    // Request delete on non-current branch
    popover
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Delete branch feat/ui-tests"]'
      )!
      .click();
    expect(callbacks.onRequestDeleteBranch).toHaveBeenCalledWith(
      expect.objectContaining<Partial<BranchInfo>>({ name: "feat/ui-tests" })
    );
    expect(container.querySelector(".branch-popover")).toBeNull();

    // Reopen and switch branch
    container.querySelector<HTMLButtonElement>(".topbar-pill-branch")!.click();
    const items = container.querySelectorAll<HTMLElement>(
      ".branch-popover .repo-popover-item"
    );
    items[1].click();
    expect(callbacks.onSwitchBranch).toHaveBeenCalledWith("feat/ui-tests");

    unmount();
  });

  it("updates sync button mode reactively for Fetch, Pull, Push, and Publish", () => {
    const { repoInfo, callbacks, unmount } = setupTopBar();

    // Default: 0 ahead, 0 behind -> Fetch
    let syncBtn = container.querySelector<HTMLButtonElement>(".topbar-sync-btn")!;
    expect(syncBtn.textContent).toContain("Fetch origin");
    syncBtn.click();
    expect(callbacks.onFetch).toHaveBeenCalledTimes(1);

    // Behind -> Pull + mini Fetch
    repoInfo.set(
      makeRepoInfo({
        sync: {
          remote: "origin",
          upstream: "origin/main",
          hasUpstream: true,
          ahead: 0,
          behind: 3,
        },
      })
    );
    syncBtn = container.querySelector<HTMLButtonElement>(".topbar-sync-btn")!;
    expect(syncBtn.textContent).toContain("Pull origin");
    expect(syncBtn.textContent).toContain("↓ 3");
    syncBtn.click();
    expect(callbacks.onPull).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".topbar-btn-fetch-mini")).not.toBeNull();

    // Ahead -> Push
    repoInfo.set(
      makeRepoInfo({
        sync: {
          remote: "origin",
          upstream: "origin/main",
          hasUpstream: true,
          ahead: 2,
          behind: 0,
        },
      })
    );
    syncBtn = container.querySelector<HTMLButtonElement>(".topbar-sync-btn")!;
    expect(syncBtn.textContent).toContain("Push origin");
    expect(syncBtn.textContent).toContain("↑ 2");
    syncBtn.click();
    expect(callbacks.onPush).toHaveBeenCalledTimes(1);

    // No upstream -> Publish branch
    repoInfo.set(
      makeRepoInfo({
        branch: "feat/new",
        sync: {
          remote: "origin",
          upstream: "",
          hasUpstream: false,
          ahead: 0,
          behind: 0,
        },
      })
    );
    syncBtn = container.querySelector<HTMLButtonElement>(".topbar-sync-btn")!;
    expect(syncBtn.textContent).toContain("Publish branch");

    unmount();
  });
});
