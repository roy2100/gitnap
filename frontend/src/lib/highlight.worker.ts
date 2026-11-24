import type { DiffHunk } from "../../bindings/mygit/internal/git/models";
import {
  highlightDiffHunksMainThread,
  type HighlightedHunk,
} from "./highlightCore";

interface HighlightRequest {
  id: number;
  hunks: DiffHunk[];
  filePath: string;
}

interface HighlightResponse {
  id: number;
  highlighted?: HighlightedHunk[];
  error?: string;
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<HighlightRequest>) => void) | null;
  postMessage: (msg: HighlightResponse) => void;
};

scope.onmessage = async (e: MessageEvent<HighlightRequest>) => {
  const { id, hunks, filePath } = e.data;
  try {
    const highlighted = await highlightDiffHunksMainThread(hunks, filePath);
    scope.postMessage({ id, highlighted });
  } catch (err) {
    scope.postMessage({
      id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
