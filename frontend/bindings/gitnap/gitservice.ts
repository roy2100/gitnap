// HTTP + MacWebShell bridge client for GitService.

import type * as git$0 from "./internal/git/models.js";
import type * as store$0 from "./internal/store/models.js";
import type * as $models from "./models.js";

interface MacWebShellBridge {
    isNative: boolean;
    backendURL: string;
    backendToken: string;
    pickFolder: (opts?: {
        title?: string;
        buttonText?: string;
        canCreateDirectories?: boolean;
        showsHiddenFiles?: boolean;
    }) => Promise<string | null>;
    pickFile: (opts?: {
        title?: string;
        buttonText?: string;
        showsHiddenFiles?: boolean;
    }) => Promise<string | null>;
    showError: (title: string, message: string) => Promise<void>;
    openExternal: (url: string) => Promise<void>;
}

declare global {
    interface Window {
        __macwebshell?: MacWebShellBridge;
    }
}

async function rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const bridge = typeof window !== "undefined" ? window.__macwebshell : undefined;
    const base = bridge?.backendURL ?? "";
    const headers: Record<string, string> = {
        "Content-Type": "application/json",
    };
    if (bridge?.backendToken) {
        headers["X-MacWebShell-Token"] = bridge.backendToken;
    }

    const resp = await fetch(`${base}/api/rpc/${method}`, {
        method: "POST",
        headers,
        body: JSON.stringify(params),
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
        throw new Error(typeof data?.error === "string" ? data.error : `RPC ${method} failed (${resp.status})`);
    }
    return data.result as T;
}

export function AddRepo(path: string): Promise<git$0.RepoInfo> {
    return rpc("AddRepo", { path });
}

export function CommitChanges(path: string, summary: string, description: string, paths: string[] | null): Promise<git$0.RepoInfo> {
    return rpc("CommitChanges", { path, summary, description, paths: paths ?? [] });
}

export function DeleteBranch(path: string, branch: string, force: boolean): Promise<void> {
    return rpc("DeleteBranch", { path, branch, force });
}

export function FetchRemote(path: string): Promise<git$0.RepoInfo> {
    return rpc("FetchRemote", { path });
}

export function GetCommitDetail(path: string, hash: string): Promise<git$0.CommitDetail> {
    return rpc("GetCommitDetail", { path, hash });
}

export function GetCommitFileDiff(path: string, hash: string, filePath: string, oldPath: string, ignoreWhitespace: boolean, forceLoad: boolean): Promise<git$0.DiffResult> {
    return rpc("GetCommitFileDiff", { path, hash, filePath, oldPath, ignoreWhitespace, forceLoad });
}

export function GetCommits(path: string, skip: number, limit: number, query: string): Promise<git$0.CommitSummary[] | null> {
    return rpc("GetCommits", { path, skip, limit, query });
}

export function GetContributionActivity(repoPaths: string[] | null, year: number, author: string, includeMerges: boolean, allBranches: boolean): Promise<git$0.ContributionReport> {
    return rpc("GetContributionActivity", { repoPaths: repoPaths ?? [], year, author, includeMerges, allBranches });
}

export function GetContributionCommits(repoPath: string, startDate: string, endDate: string, author: string, includeMerges: boolean, allBranches: boolean): Promise<git$0.ActivityCommit[] | null> {
    return rpc("GetContributionCommits", { repoPath, startDate, endDate, author, includeMerges, allBranches });
}

export function GetIncomingCommits(path: string): Promise<git$0.CommitSummary[] | null> {
    return rpc("GetIncomingCommits", { path });
}

export function GetRepoInfo(path: string): Promise<git$0.RepoInfo> {
    return rpc("GetRepoInfo", { path });
}

export function GetRepoSnapshot(path: string): Promise<git$0.RepoSnapshot> {
    return rpc("GetRepoSnapshot", { path });
}

export function GetStartupSnapshot(): Promise<$models.StartupSnapshot> {
    return rpc("GetStartupSnapshot");
}

export function GetWorkingChanges(path: string): Promise<git$0.ChangedFile[] | null> {
    return rpc("GetWorkingChanges", { path });
}

export function GetWorkingFileDiff(path: string, filePath: string, oldPath: string, status: string, ignoreWhitespace: boolean, forceLoad: boolean): Promise<git$0.DiffResult> {
    return rpc("GetWorkingFileDiff", { path, filePath, oldPath, status, ignoreWhitespace, forceLoad });
}

export function ListBranches(path: string): Promise<git$0.BranchList> {
    return rpc("ListBranches", { path });
}

export function ListRepos(): Promise<store$0.Config> {
    return rpc("ListRepos");
}

export async function PickRepositoryFolder(): Promise<string> {
    const bridge = typeof window !== "undefined" ? window.__macwebshell : undefined;
    if (!bridge?.pickFolder) {
        throw new Error("Native folder picker is only available inside the macOS app. Paste the repository path directly.");
    }
    const selected = await bridge.pickFolder({
        title: "Select Local Git Repository",
        buttonText: "Select",
        canCreateDirectories: false,
        showsHiddenFiles: false,
    });
    return selected ?? "";
}

export function PullBranch(path: string): Promise<git$0.RepoInfo> {
    return rpc("PullBranch", { path });
}

export function PushBranch(path: string): Promise<git$0.RepoInfo> {
    return rpc("PushBranch", { path });
}

export function RemoveRepo(path: string): Promise<store$0.Config> {
    return rpc("RemoveRepo", { path });
}

export function SetActiveRepo(path: string): Promise<git$0.RepoInfo> {
    return rpc("SetActiveRepo", { path });
}

export function SetDiffPreferences(viewMode: string, ignoreWhitespace: boolean): Promise<void> {
    return rpc("SetDiffPreferences", { viewMode, ignoreWhitespace });
}

export function SwitchBranch(path: string, branch: string): Promise<git$0.RepoInfo> {
    return rpc("SwitchBranch", { path, branch });
}
