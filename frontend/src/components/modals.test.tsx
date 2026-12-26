import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, signal } from "underreact";
import type { BranchInfo } from "../../bindings/gitnap/internal/git/models";
import { AddRepoModal } from "./AddRepoModal";
import { DeleteBranchModal } from "./DeleteBranchModal";

vi.mock("../../bindings/gitnap", () => ({
  GitService: {
    PickRepositoryFolder: vi.fn(),
  },
}));

import { GitService } from "../../bindings/gitnap";

function setInputValue(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("AddRepoModal", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    container.remove();
  });

  it("toggles visibility reactively and submits a repository path", async () => {
    const open = signal(false);
    const onClose = vi.fn(() => open.set(false));
    const onAdded = vi.fn(async () => {});

    const unmount = mount(
      container,
      <AddRepoModal open={open} onClose={onClose} onAdded={onAdded} />
    );

    expect(container.querySelector(".modal-backdrop")).toBeNull();

    open.set(true);
    const input = container.querySelector<HTMLInputElement>("#repo-path-input");
    const submitBtn = container.querySelector<HTMLButtonElement>(
      'button[type="submit"]'
    );
    expect(input).not.toBeNull();
    expect(submitBtn?.disabled).toBe(true);

    setInputValue(input!, "  /tmp/my-repo  ");
    expect(submitBtn?.disabled).toBe(false);

    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      expect(onAdded).toHaveBeenCalledWith("/tmp/my-repo");
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(container.querySelector(".modal-backdrop")).toBeNull();

    unmount();
  });

  it("populates input from native folder picker and surfaces submit errors", async () => {
    const open = signal(true);
    const onClose = vi.fn();
    const onAdded = vi.fn(async () => {
      throw new Error("not a git repository");
    });
    vi.mocked(GitService.PickRepositoryFolder).mockResolvedValue("/Users/dev/app");

    const unmount = mount(
      container,
      <AddRepoModal open={open} onClose={onClose} onAdded={onAdded} />
    );

    const chooseBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Choose..."
    )!;
    chooseBtn.click();

    const input = container.querySelector<HTMLInputElement>("#repo-path-input")!;
    await vi.waitFor(() => {
      expect(input.value).toBe("/Users/dev/app");
    });

    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      expect(container.querySelector(".modal-error")?.textContent).toBe(
        "not a git repository"
      );
    });
    expect(onClose).not.toHaveBeenCalled();

    // Editing input clears error
    setInputValue(input, "/Users/dev/other");
    expect(container.querySelector(".modal-error")).toBeNull();

    unmount();
  });

  it("closes on Escape and removes keydown listener on unmount", () => {
    const open = signal(true);
    const onClose = vi.fn();

    const unmount = mount(
      container,
      <AddRepoModal open={open} onClose={onClose} onAdded={vi.fn()} />
    );

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("DeleteBranchModal", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
  });

  it("escalates to Force Delete when branch is not fully merged", async () => {
    const branch = signal<BranchInfo | null>({
      name: "feature/wip",
      isCurrent: false,
      lastActive: "2 hours ago",
      lastActiveAt: 1700000000,
    });
    const isDefault = signal(true);
    const onClose = vi.fn(() => branch.set(null));
    const onConfirmDelete = vi
      .fn()
      .mockRejectedValueOnce(new Error("error: The branch 'feature/wip' is not fully merged."))
      .mockResolvedValueOnce(undefined);

    const unmount = mount(
      container,
      <DeleteBranchModal
        branch={branch}
        isDefault={isDefault}
        onClose={onClose}
        onConfirmDelete={onConfirmDelete}
      />
    );

    expect(container.textContent).toContain("feature/wip");
    expect(container.textContent).toContain("Last active 2 hours ago.");
    expect(container.textContent).toContain("default branch");

    const deleteBtn = container.querySelector<HTMLButtonElement>(".btn-danger")!;
    expect(deleteBtn.textContent).toBe("Delete");
    deleteBtn.click();

    await vi.waitFor(() => {
      const forceBtn = container.querySelector<HTMLButtonElement>(".btn-danger");
      expect(forceBtn?.textContent).toBe("Force Delete");
      expect(container.textContent).toContain("unmerged commits");
    });

    expect(onConfirmDelete).toHaveBeenCalledWith("feature/wip", false);
    expect(onClose).not.toHaveBeenCalled();

    container.querySelector<HTMLButtonElement>(".btn-danger")!.click();

    await vi.waitFor(() => {
      expect(onConfirmDelete).toHaveBeenCalledWith("feature/wip", true);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    unmount();
  });
});
