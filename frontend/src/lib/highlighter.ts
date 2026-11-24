import type {
  DiffHunk,
  DiffSegment,
} from "../../bindings/mygit/internal/git/models";
import type { HighlightedHunk, RenderedSpan } from "./highlightCore";

export type { HighlightedHunk, RenderedSpan } from "./highlightCore";

// Shiki budget, kept in sync with highlightCore. Checked here (without
// importing Shiki) so oversized diffs never pay for a worker round-trip or
// load the Shiki chunk at all.
const MAX_HIGHLIGHT_LINES = 2500;
const MAX_HIGHLIGHT_LINE_LENGTH = 2000;

function exceedsHighlightBudget(hunks: DiffHunk[]): boolean {
  let total = 0;
  for (const hunk of hunks) {
    const lines = hunk.lines ?? [];
    total += lines.length;
    if (total > MAX_HIGHLIGHT_LINES) {
      return true;
    }
    for (const line of lines) {
      if (line.content.length > MAX_HIGHLIGHT_LINE_LENGTH) {
        return true;
      }
    }
  }
  return false;
}

interface WorkerRequest {
  id: number;
  hunks: DiffHunk[];
  filePath: string;
}

interface WorkerResponse {
  id: number;
  highlighted?: HighlightedHunk[];
  error?: string;
}

let worker: Worker | null = null;
let workerFailed = false;
let nextRequestId = 0;
const pending = new Map<
  number,
  { resolve: (h: HighlightedHunk[]) => void; reject: (e: Error) => void }
>();

function getWorker(): Worker | null {
  if (worker || workerFailed) {
    return worker;
  }
  try {
    if (typeof Worker === "undefined") {
      workerFailed = true;
      return null;
    }
    const w = new Worker(new URL("./highlight.worker.ts", import.meta.url), {
      type: "module",
    });
    w.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const entry = pending.get(e.data.id);
      if (!entry) {
        return;
      }
      pending.delete(e.data.id);
      if (e.data.highlighted) {
        entry.resolve(e.data.highlighted);
      } else {
        entry.reject(new Error(e.data.error || "highlight worker failed"));
      }
    };
    w.onerror = () => {
      // Fail over to the main thread for all outstanding and future calls.
      workerFailed = true;
      for (const entry of pending.values()) {
        entry.reject(new Error("highlight worker failed"));
      }
      pending.clear();
      try {
        w.terminate();
      } catch {
        // Ignore termination errors.
      }
      worker = null;
    };
    worker = w;
    return w;
  } catch {
    workerFailed = true;
    return null;
  }
}

function runInWorker(hunks: DiffHunk[], filePath: string): Promise<HighlightedHunk[]> {
  const w = getWorker();
  if (!w) {
    return Promise.reject(new Error("highlight worker unavailable"));
  }
  const id = ++nextRequestId;
  return new Promise<HighlightedHunk[]>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      const msg: WorkerRequest = { id, hunks, filePath };
      w.postMessage(msg);
    } catch (err) {
      pending.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function buildPlainFromSegments(hunks: DiffHunk[]): HighlightedHunk[] {
  return hunks.map((hunk) => ({
    lines: (hunk.lines ?? []).map((line) => {
      const segments: DiffSegment[] | null | undefined = line.segments;
      if (segments && segments.length > 0) {
        const spans: RenderedSpan[] = segments.map((s) => ({
          text: s.text,
          changed: s.changed,
        }));
        return spans;
      }
      return [{ text: line.content, changed: false }];
    }),
  }));
}

/**
 * Highlight diff hunks off the main thread via a Vite module Web Worker,
 * falling back to main-thread Shiki when the worker is unavailable.
 * Large diffs (see budget above) skip Shiki entirely and render
 * plain text with Go's inline word-diff segments so the UI stays at 60fps.
 * Callers must still guard with their own cancellation flag: late worker
 * responses resolve normally and the caller drops stale results.
 */
export async function highlightDiffHunks(
  hunks: DiffHunk[],
  filePath: string
): Promise<HighlightedHunk[]> {
  if (hunks.length === 0) {
    return [];
  }
  // Cheap synchronous budget check first: avoids structured-cloning a huge
  // diff to the worker and avoids ever loading Shiki for it.
  if (exceedsHighlightBudget(hunks)) {
    return buildPlainFromSegments(hunks);
  }
  try {
    return await runInWorker(hunks, filePath);
  } catch {
    try {
      const core = await import("./highlightCore");
      return await core.highlightDiffHunksMainThread(hunks, filePath);
    } catch {
      return buildPlainFromSegments(hunks);
    }
  }
}
