import type { DiffHunk } from "../../bindings/gitnap/internal/git/models";
import {
  detectLanguage,
  ensureLanguage,
  exceedsHighlightBudget,
  highlightSingleHunk,
  toPlainHighlighted,
  type HighlightedHunk,
} from "./highlightCore";

type WorkerRequest =
  | { type: "prewarm"; filePaths: string[] }
  | { type: "highlight"; id: number; hunks: DiffHunk[]; filePath: string };

interface HighlightResponse {
  id: number;
  startIndex: number;
  hunks?: HighlightedHunk[];
  done: boolean;
  error?: string;
}

const FIRST_BATCH_LINES = 120;
const NEXT_BATCH_LINES = 250;
const MAX_PREWARM_LANGS = 8;

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (msg: HighlightResponse) => void;
};

let latestHighlightId = 0;
let activeHighlights = 0;

function yieldMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function handlePrewarm(filePaths: string[]): Promise<void> {
  const langs: string[] = [];
  const seen = new Set<string>();
  for (const p of filePaths) {
    const lang = detectLanguage(p);
    if (lang && !seen.has(lang)) {
      seen.add(lang);
      langs.push(lang);
      if (langs.length >= MAX_PREWARM_LANGS) {
        break;
      }
    }
  }

  for (const lang of langs) {
    if (activeHighlights > 0) {
      return;
    }
    try {
      await ensureLanguage(lang);
    } catch {
      // Ignore prewarm failures.
    }
    await yieldMacrotask();
  }
}

async function handleHighlight(
  id: number,
  hunks: DiffHunk[],
  filePath: string
): Promise<void> {
  activeHighlights++;
  try {
    if (exceedsHighlightBudget(hunks)) {
      if (id === latestHighlightId) {
        scope.postMessage({
          id,
          startIndex: 0,
          hunks: toPlainHighlighted(hunks),
          done: true,
        });
      }
      return;
    }

    const lang = detectLanguage(filePath);
    if (!lang) {
      if (id === latestHighlightId) {
        scope.postMessage({
          id,
          startIndex: 0,
          hunks: toPlainHighlighted(hunks),
          done: true,
        });
      }
      return;
    }

    const hl = await ensureLanguage(lang);
    if (id !== latestHighlightId) {
      return;
    }

    if (hunks.length === 0) {
      scope.postMessage({ id, startIndex: 0, hunks: [], done: true });
      return;
    }

    let cursor = 0;
    let isFirst = true;

    while (cursor < hunks.length) {
      if (id !== latestHighlightId) {
        return;
      }

      const budget = isFirst ? FIRST_BATCH_LINES : NEXT_BATCH_LINES;
      isFirst = false;

      let batchLines = 0;
      let nextCursor = cursor;
      while (nextCursor < hunks.length) {
        const lineCount = hunks[nextCursor].lines?.length ?? 0;
        if (nextCursor > cursor && batchLines + lineCount > budget) {
          break;
        }
        batchLines += lineCount;
        nextCursor++;
        if (batchLines >= budget) {
          break;
        }
      }

      const batch: HighlightedHunk[] = [];
      for (let i = cursor; i < nextCursor; i++) {
        batch.push(highlightSingleHunk(hunks[i], hl, lang));
      }

      const done = nextCursor >= hunks.length;
      scope.postMessage({
        id,
        startIndex: cursor,
        hunks: batch,
        done,
      });

      cursor = nextCursor;
      if (!done) {
        await yieldMacrotask();
      }
    }
  } catch (err) {
    if (id === latestHighlightId) {
      scope.postMessage({
        id,
        startIndex: 0,
        done: true,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  } finally {
    activeHighlights--;
  }
}

scope.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  if (msg.type === "prewarm") {
    void handlePrewarm(msg.filePaths);
    return;
  }
  // Update synchronously before awaiting so any in-flight highlight yields and aborts.
  latestHighlightId = msg.id;
  void handleHighlight(msg.id, msg.hunks, msg.filePath);
};
