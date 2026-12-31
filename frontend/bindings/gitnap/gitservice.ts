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

async function rpc<T>(
    method: string,
    params: Record<string, unknown> = {},
    signal?: AbortSignal
): Promise<T> {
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
        signal,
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

export function AmendCommit(path: string, summary: string, description: string, paths: string[] | null): Promise<git$0.RepoInfo> {
    return rpc("AmendCommit", { path, summary, description, paths: paths ?? [] });
}

export function CheckoutRemoteBranch(path: string, remoteBranch: string): Promise<git$0.RepoInfo> {
    return rpc("CheckoutRemoteBranch", { path, remoteBranch });
}

export function CommitChanges(path: string, summary: string, description: string, paths: string[] | null): Promise<git$0.RepoInfo> {
    return rpc("CommitChanges", { path, summary, description, paths: paths ?? [] });
}

export function CreateBranch(path: string, branch: string, startPoint: string): Promise<git$0.RepoInfo> {
    return rpc("CreateBranch", { path, branch, startPoint });
}

export function CreateTag(path: string, name: string, targetHash: string, message: string): Promise<void> {
    return rpc("CreateTag", { path, name, targetHash, message });
}

export function DeleteBranch(path: string, branch: string, force: boolean): Promise<void> {
    return rpc("DeleteBranch", { path, branch, force });
}

export function DeleteTag(path: string, name: string): Promise<void> {
    return rpc("DeleteTag", { path, name });
}

export function DiscardChanges(path: string, targets: git$0.DiscardTarget[]): Promise<git$0.RepoInfo> {
    return rpc("DiscardChanges", { path, targets });
}

export function IgnoreFile(path: string, filePath: string): Promise<git$0.RepoInfo> {
    return rpc("IgnoreFile", { path, filePath });
}

export function OpenFileInEditor(path: string, filePath: string): Promise<void> {
    return rpc("OpenFileInEditor", { path, filePath });
}

export function RevealFileInFinder(path: string, filePath: string): Promise<void> {
    return rpc("RevealFileInFinder", { path, filePath });
}

export function UndoLastCommit(path: string): Promise<git$0.UndoCommitResult> {
    return rpc("UndoLastCommit", { path });
}

export function FetchRemote(path: string): Promise<git$0.RepoInfo> {
    return rpc("FetchRemote", { path });
}

export function GetCommitDetail(path: string, hash: string): Promise<git$0.CommitDetail> {
    return rpc("GetCommitDetail", { path, hash });
}

export function GetCommitFileDiff(path: string, hash: string, filePath: string, oldPath: string, ignoreWhitespace: boolean, forceLoad: boolean, signal?: AbortSignal): Promise<git$0.DiffResult> {
    return rpc("GetCommitFileDiff", { path, hash, filePath, oldPath, ignoreWhitespace, forceLoad }, signal);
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

export function GetWorkingFileDiff(path: string, filePath: string, oldPath: string, status: string, ignoreWhitespace: boolean, forceLoad: boolean, signal?: AbortSignal): Promise<git$0.DiffResult> {
    return rpc("GetWorkingFileDiff", { path, filePath, oldPath, status, ignoreWhitespace, forceLoad }, signal);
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

export function PushTag(path: string, name: string): Promise<void> {
    return rpc("PushTag", { path, name });
}

export function RevertCommit(path: string, hash: string): Promise<git$0.RepoInfo> {
    return rpc("RevertCommit", { path, hash });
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

export interface RepoChangeEvent {
    repo: string;
    generation: number;
    kind: "worktree" | "git";
}

export function SubscribeRepoEvents(
    repoPath: string,
    onEvent: (ev: RepoChangeEvent) => void,
    onConnectionChange?: (connected: boolean) => void
): () => void {
    let closed = false;
    let controller: AbortController | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const scheduleReconnect = () => {
        if (closed) return;
        const delay = attempt === 0 ? 1000 : attempt === 1 ? 2000 : 5000;
        attempt = Math.min(attempt + 1, 3);
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            void connect();
        }, delay);
    };

    const connect = async () => {
        if (closed) return;
        const bridge = typeof window !== "undefined" ? window.__macwebshell : undefined;
        const base = bridge?.backendURL ?? "";
        const headers: Record<string, string> = {
            Accept: "text/event-stream",
        };
        if (bridge?.backendToken) {
            headers["X-MacWebShell-Token"] = bridge.backendToken;
        }

        controller = new AbortController();
        try {
            const resp = await fetch(
                `${base}/api/events?repo=${encodeURIComponent(repoPath)}`,
                {
                    method: "GET",
                    headers,
                    signal: controller.signal,
                }
            );
            if (!resp.ok || !resp.body) {
                onConnectionChange?.(false);
                scheduleReconnect();
                return;
            }

            attempt = 0;
            onConnectionChange?.(true);

            const reader = resp.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";

            while (!closed) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });

                let sepIdx = buffer.indexOf("\n\n");
                while (sepIdx >= 0) {
                    const frame = buffer.slice(0, sepIdx);
                    buffer = buffer.slice(sepIdx + 2);
                    for (const line of frame.split("\n")) {
                        if (line.startsWith("data:")) {
                            const raw = line.slice(5).trim();
                            if (!raw) continue;
                            try {
                                const parsed = JSON.parse(raw) as RepoChangeEvent;
                                if (parsed && typeof parsed.repo === "string") {
                                    onEvent(parsed);
                                }
                            } catch {
                                // Ignore malformed SSE frames.
                            }
                        }
                    }
                    sepIdx = buffer.indexOf("\n\n");
                }
            }
        } catch {
            // Aborted or network disconnect; handled below.
        } finally {
            controller = null;
            if (!closed) {
                onConnectionChange?.(false);
                scheduleReconnect();
            }
        }
    };

    void connect();

    return () => {
        closed = true;
        if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        controller?.abort();
        controller = null;
    };
}
