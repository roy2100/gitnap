import type {
  DiffHunk,
  DiffSegment,
} from "../../bindings/gitnap/internal/git/models";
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

type WorkerRequest =
  | { type: "prewarm"; filePaths: string[] }
  | { type: "highlight"; id: number; hunks: DiffHunk[]; filePath: string };

interface WorkerResponse {
  id: number;
  startIndex: number;
  hunks?: HighlightedHunk[];
  done: boolean;
  error?: string;
}

interface PendingHighlight {
  hunks: DiffHunk[];
  assembled: (HighlightedHunk | undefined)[];
  cancelled: boolean;
  onUpdate: (highlighted: (HighlightedHunk | undefined)[], done: boolean) => void;
  onError: (err: Error) => void;
}

const highlightCache = new WeakMap<DiffHunk[], HighlightedHunk[]>();

/** Synchronously look up cached syntax-highlighted hunks for a DiffResult.hunks array. */
export function getCachedHighlight(
  hunks: DiffHunk[] | null | undefined
): HighlightedHunk[] | null {
  if (!hunks) {
    return null;
  }
  return highlightCache.get(hunks) ?? null;
}

let worker: Worker | null = null;
let workerFailed = false;
let nextRequestId = 0;
const pending = new Map<number, PendingHighlight>();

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
      const msg = e.data;
      const entry = pending.get(msg.id);
      if (!entry) {
        return;
      }

      if (msg.error) {
        pending.delete(msg.id);
        if (!entry.cancelled) {
          entry.onError(new Error(msg.error));
        }
        return;
      }

      if (msg.hunks) {
        for (let i = 0; i < msg.hunks.length; i++) {
          entry.assembled[msg.startIndex + i] = msg.hunks[i];
        }
      }

      if (msg.done) {
        pending.delete(msg.id);
        if (!entry.cancelled && msg.hunks) {
          const complete = entry.assembled as HighlightedHunk[];
          highlightCache.set(entry.hunks, complete);
          entry.onUpdate(complete, true);
        }
        return;
      }

      if (!entry.cancelled && msg.hunks) {
        entry.onUpdate(entry.assembled.slice(), false);
      }
    };
    w.onerror = () => {
      // Fail over to the main thread for all outstanding and future calls.
      workerFailed = true;
      for (const entry of pending.values()) {
        if (!entry.cancelled) {
          entry.onError(new Error("highlight worker failed"));
        }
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

function runMainThreadFallback(
  hunks: DiffHunk[],
  filePath: string,
  isCancelled: () => boolean,
  onUpdate: (highlighted: (HighlightedHunk | undefined)[], done: boolean) => void
): void {
  import("./highlightCore")
    .then((core) => core.highlightDiffHunksMainThread(hunks, filePath))
    .then((res) => {
      highlightCache.set(hunks, res);
      if (!isCancelled()) {
        onUpdate(res, true);
      }
    })
    .catch(() => {
      if (!isCancelled()) {
        onUpdate(buildPlainFromSegments(hunks), true);
      }
    });
}

/**
 * Subscribe to progressive syntax highlighting for diff hunks.
 * Hits the synchronous WeakMap cache when available, otherwise streams
 * viewport-first batches from the Web Worker and caches on completion.
 * Returns a cancellation function that stops further callbacks.
 */
export function subscribeHighlightDiffHunks(
  hunks: DiffHunk[],
  filePath: string,
  onUpdate: (highlighted: (HighlightedHunk | undefined)[], done: boolean) => void
): () => void {
  if (hunks.length === 0) {
    onUpdate([], true);
    return () => {};
  }

  const cached = highlightCache.get(hunks);
  if (cached) {
    onUpdate(cached, true);
    return () => {};
  }

  if (exceedsHighlightBudget(hunks)) {
    const plain = buildPlainFromSegments(hunks);
    highlightCache.set(hunks, plain);
    onUpdate(plain, true);
    return () => {};
  }

  const w = getWorker();
  if (!w) {
    let cancelled = false;
    runMainThreadFallback(hunks, filePath, () => cancelled, onUpdate);
    return () => {
      cancelled = true;
    };
  }

  const id = ++nextRequestId;
  const entry: PendingHighlight = {
    hunks,
    assembled: new Array<HighlightedHunk | undefined>(hunks.length),
    cancelled: false,
    onUpdate,
    onError: () => {
      runMainThreadFallback(hunks, filePath, () => entry.cancelled, onUpdate);
    },
  };
  pending.set(id, entry);

  try {
    const msg: WorkerRequest = { type: "highlight", id, hunks, filePath };
    w.postMessage(msg);
  } catch {
    pending.delete(id);
    runMainThreadFallback(hunks, filePath, () => entry.cancelled, onUpdate);
  }

  return () => {
    entry.cancelled = true;
    pending.delete(id);
  };
}

/**
 * Highlight diff hunks off the main thread via a Vite module Web Worker,
 * falling back to main-thread Shiki when the worker is unavailable.
 */
export function highlightDiffHunks(
  hunks: DiffHunk[],
  filePath: string
): Promise<HighlightedHunk[]> {
  return new Promise<HighlightedHunk[]>((resolve) => {
    subscribeHighlightDiffHunks(hunks, filePath, (highlighted, done) => {
      if (done) {
        resolve(highlighted as HighlightedHunk[]);
      }
    });
  });
}

let workerInitializedForPrewarm = false;
const prewarmedKeys = new Set<string>();
const queuedPrewarmPaths = new Set<string>();
let prewarmScheduled = false;

function prewarmKeyForPath(filePath: string): string {
  const base = filePath.split("/").pop()?.toLowerCase() ?? "";
  if (base === "dockerfile" || base.startsWith("dockerfile.")) {
    return "dockerfile";
  }
  if (base === "makefile" || base === "gnumakefile") {
    return "makefile";
  }
  const dot = base.lastIndexOf(".");
  if (dot < 0 || dot === base.length - 1) {
    return "";
  }
  return base.slice(dot + 1);
}

function scheduleIdle(cb: () => void): void {
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(cb, { timeout: 500 });
  } else {
    setTimeout(cb, 80);
  }
}

/**
 * Boot the highlight worker and pre-compile Shiki grammars for likely file
 * extensions during browser idle time.
 */
export function prewarmHighlighter(filePaths: string[] = []): void {
  let hasNew = !workerInitializedForPrewarm;
  for (const p of filePaths) {
    const key = prewarmKeyForPath(p);
    if (key && !prewarmedKeys.has(key)) {
      prewarmedKeys.add(key);
      queuedPrewarmPaths.add(p);
      hasNew = true;
    }
  }
  if (!hasNew || prewarmScheduled) {
    return;
  }

  prewarmScheduled = true;
  scheduleIdle(() => {
    prewarmScheduled = false;
    workerInitializedForPrewarm = true;
    const w = getWorker();
    if (!w) {
      queuedPrewarmPaths.clear();
      return;
    }
    const paths = Array.from(queuedPrewarmPaths);
    queuedPrewarmPaths.clear();
    try {
      const msg: WorkerRequest = { type: "prewarm", filePaths: paths };
      w.postMessage(msg);
    } catch {
      // Ignore prewarm errors.
    }
  });
}
