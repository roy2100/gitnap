export interface RenderedSpan {
  text: string;
  changed: boolean;
  token?: string;
}

export interface LineMatch {
  start: number;
  end: number;
  index: number;
}

export interface SearchSpan extends RenderedSpan {
  matchIndex?: number;
  isMatchStart?: boolean;
}

export function buildSearchRegex(query: string): RegExp | null {
  if (!query) return null;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(escaped, "gi");
}

export function findLineMatches(
  text: string,
  regex: RegExp,
  startIndex: number
): LineMatch[] {
  const matches: LineMatch[] = [];
  regex.lastIndex = 0;
  let nextIndex = startIndex;

  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    if (m[0].length === 0) {
      regex.lastIndex++;
      continue;
    }
    matches.push({
      start: m.index,
      end: m.index + m[0].length,
      index: nextIndex++,
    });
  }

  return matches;
}

/**
 * Splits highlighted/inline-diff spans along match boundaries so syntax token
 * classes and inline changed-word markers remain intact while highlighting search hits.
 */
export function splitSpansByMatches(
  spans: RenderedSpan[],
  matches?: LineMatch[]
): SearchSpan[] {
  if (!matches || matches.length === 0) {
    return spans;
  }

  const out: SearchSpan[] = [];
  let offset = 0;
  let mi = 0;
  let startedMatchIdx = -1;

  for (const span of spans) {
    const spanEnd = offset + span.text.length;
    let cursor = offset;

    while (cursor < spanEnd && mi < matches.length) {
      const match = matches[mi];

      if (match.end <= cursor) {
        mi++;
        continue;
      }

      if (match.start >= spanEnd) {
        break;
      }

      if (cursor < match.start) {
        out.push({
          ...span,
          text: span.text.slice(cursor - offset, match.start - offset),
        });
        cursor = match.start;
      }

      const sliceEnd = Math.min(spanEnd, match.end);
      if (sliceEnd > cursor) {
        const isMatchStart = startedMatchIdx !== match.index;
        startedMatchIdx = match.index;
        out.push({
          ...span,
          text: span.text.slice(cursor - offset, sliceEnd - offset),
          matchIndex: match.index,
          isMatchStart,
        });
        cursor = sliceEnd;
      }

      if (cursor >= match.end) {
        mi++;
      }
    }

    if (cursor < spanEnd) {
      out.push({
        ...span,
        text: span.text.slice(cursor - offset),
      });
    }

    offset = spanEnd;
  }

  return out;
}
