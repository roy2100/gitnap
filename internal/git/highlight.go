package git

/*
#cgo CFLAGS: -I${SRCDIR}/../../native/highlighter/include
#cgo LDFLAGS: ${SRCDIR}/../../native/highlighter/target/release/libgitnap_hl.a -lm
#include "gitnap_hl.h"
*/
import "C"

import (
	"context"
	"strings"
	"sync"
	"unicode/utf8"
	"unsafe"
)

const (
	// MaxHighlightLines skips syntax highlighting when total diff lines exceed this cap.
	MaxHighlightLines = 2500
	// MaxHighlightLineRunes skips syntax highlighting when any single line exceeds this rune count.
	MaxHighlightLineRunes = 2000
	// MaxHighlightInputBytes skips syntax highlighting when total hunk text exceeds this byte cap.
	MaxHighlightInputBytes = 512 * 1024
	// MaxHighlightSegments caps total emitted DiffSegments across a diff to bound JSON & JS memory.
	MaxHighlightSegments = 40000
)

var tokenClassNames = [...]string{
	"",     // 0: plain
	"c",    // 1: comment
	"k",    // 2: keyword
	"ty",   // 3: type
	"f",    // 4: function
	"d",    // 5: decorator/preproc
	"s",    // 6: string
	"n",    // 7: number/constant
	"tag",  // 8: tag
	"attr", // 9: attribute
	"p",    // 10: property/constant
	"op",   // 11: operator
}

type syntaxSpan struct {
	text  string
	token string
}

func supportsHighlight(filePath string) bool {
	if filePath == "" {
		return false
	}
	b := []byte(filePath)
	return C.gitnap_hl_supports((*C.char)(unsafe.Pointer(&b[0])), C.size_t(len(b))) != 0
}

// exceedsHighlightBudget checks diff-wide line, rune, and input-byte caps before lexing.
func exceedsHighlightBudget(hunks []DiffHunk) bool {
	totalLines := 0
	totalBytes := 0
	for i := range hunks {
		lines := hunks[i].Lines
		totalLines += len(lines)
		if totalLines > MaxHighlightLines {
			return true
		}
		for j := range lines {
			content := lines[j].Content
			totalBytes += len(content)
			if totalBytes > MaxHighlightInputBytes {
				return true
			}
			if len(content) > MaxHighlightLineRunes && utf8.RuneCountInString(content) > MaxHighlightLineRunes {
				return true
			}
		}
	}
	return false
}

// highlightDiff enriches text diff hunks in place with syntax token classes
// computed by the native Rust syntect highlighter and intersected with Go's
// inline word-diff segments.
func highlightDiff(ctx context.Context, res *DiffResult) {
	if res == nil || res.IsBinary || res.IsTooLarge || len(res.Hunks) == 0 {
		return
	}
	if ctx != nil && ctx.Err() != nil {
		return
	}
	if exceedsHighlightBudget(res.Hunks) {
		return
	}

	newPath := res.Path
	oldPath := res.Path
	if res.OldPath != "" && res.OldPath != res.Path {
		oldPath = res.OldPath
	}
	hasNew := supportsHighlight(newPath)
	hasOld := hasNew
	if oldPath != newPath {
		hasOld = supportsHighlight(oldPath)
	}
	if !hasOld && !hasNew {
		return
	}

	remainingSegments := MaxHighlightSegments
	for hi := range res.Hunks {
		if ctx != nil && ctx.Err() != nil {
			return
		}
		if remainingSegments <= 0 {
			return
		}
		highlightHunk(ctx, &res.Hunks[hi], oldPath, hasOld, newPath, hasNew, &remainingSegments)
	}
}

func highlightHunk(
	ctx context.Context,
	hunk *DiffHunk,
	oldPath string,
	hasOld bool,
	newPath string,
	hasNew bool,
	remainingSegments *int,
) {
	lines := hunk.Lines
	if len(lines) == 0 {
		return
	}

	var oldIndices []int
	var oldLines []string
	var newIndices []int
	var newLines []string

	for idx := range lines {
		switch lines[idx].Type {
		case "del":
			if hasOld {
				oldIndices = append(oldIndices, idx)
				oldLines = append(oldLines, lines[idx].Content)
			}
		case "add":
			if hasNew {
				newIndices = append(newIndices, idx)
				newLines = append(newLines, lines[idx].Content)
			}
		case "context":
			if hasOld {
				oldIndices = append(oldIndices, idx)
				oldLines = append(oldLines, lines[idx].Content)
			}
			if hasNew {
				newIndices = append(newIndices, idx)
				newLines = append(newLines, lines[idx].Content)
			}
		}
	}

	lineSpans := make([][]syntaxSpan, len(lines))

	var oldTokenized, newTokenized [][]syntaxSpan
	var oldOK, newOK bool

	runOld := hasOld && len(oldLines) > 0
	runNew := hasNew && len(newLines) > 0
	maxSpans := *remainingSegments

	if runOld && runNew && len(oldLines)+len(newLines) >= 40 {
		var wg sync.WaitGroup
		wg.Add(1)
		go func() {
			defer wg.Done()
			oldTokenized, oldOK = tokenizeSideLines(oldPath, oldLines, maxSpans)
		}()
		newTokenized, newOK = tokenizeSideLines(newPath, newLines, maxSpans)
		wg.Wait()
	} else {
		if runOld {
			oldTokenized, oldOK = tokenizeSideLines(oldPath, oldLines, maxSpans)
		}
		if ctx != nil && ctx.Err() != nil {
			return
		}
		if runNew {
			newTokenized, newOK = tokenizeSideLines(newPath, newLines, maxSpans)
		}
	}

	if oldOK {
		for pos, lineIdx := range oldIndices {
			lineSpans[lineIdx] = oldTokenized[pos]
		}
	}
	if newOK {
		for pos, lineIdx := range newIndices {
			// Prefer new-side tokens for context lines.
			lineSpans[lineIdx] = newTokenized[pos]
		}
	}

	for idx := range lines {
		if *remainingSegments <= 0 {
			return
		}
		spans := lineSpans[idx]
		if len(spans) == 0 {
			continue
		}
		content := lines[idx].Content
		if !utf8.ValidString(content) || !spansMatchContent(spans, content) {
			continue
		}

		merged := mergeLineSegments(content, spans, lines[idx].Segments)
		if len(merged) > *remainingSegments {
			*remainingSegments = 0
			return
		}
		*remainingSegments -= len(merged)
		lines[idx].Segments = merged
	}
}

func tokenizeSideLines(filePath string, sideLines []string, maxSpans int) ([][]syntaxSpan, bool) {
	if len(sideLines) == 0 || maxSpans <= 0 {
		return nil, false
	}

	totalLen := len(sideLines) // one '\n' per line
	for _, l := range sideLines {
		if !utf8.ValidString(l) {
			return nil, false
		}
		totalLen += len(l)
	}
	if totalLen == 0 {
		return nil, false
	}

	src := make([]byte, 0, totalLen)
	lineStarts := make([]int, len(sideLines))
	lineEnds := make([]int, len(sideLines))
	for i, l := range sideLines {
		lineStarts[i] = len(src)
		src = append(src, l...)
		lineEnds[i] = len(src)
		src = append(src, '\n')
	}

	pathBytes := []byte(filePath)
	buf := C.gitnap_hl_highlight(
		(*C.char)(unsafe.Pointer(&pathBytes[0])),
		C.size_t(len(pathBytes)),
		(*C.char)(unsafe.Pointer(&src[0])),
		C.size_t(len(src)),
		C.size_t(maxSpans),
	)
	if buf.ptr == nil || buf.len == 0 {
		return nil, false
	}
	defer C.gitnap_hl_free(buf)

	cSpans := unsafe.Slice(buf.ptr, int(buf.len))
	perLine := make([][]syntaxSpan, len(sideLines))

	// Rust emits sorted, non-overlapping colored spans that never cross '\n'.
	// Fill plain gaps per line directly from sideLines[lineIdx] (zero-copy).
	spanIdx := 0
	for lineIdx, content := range sideLines {
		lStart := lineStarts[lineIdx]
		lEnd := lineEnds[lineIdx]

		// Advance past any spans before this line.
		for spanIdx < len(cSpans) && int(cSpans[spanIdx].start) < lStart {
			spanIdx++
		}
		if spanIdx >= len(cSpans) || int(cSpans[spanIdx].start) >= lEnd {
			// No colored tokens on this line.
			continue
		}

		var out []syntaxSpan
		cursor := 0
		for spanIdx < len(cSpans) {
			sp := cSpans[spanIdx]
			sStart := int(sp.start)
			sEnd := sStart + int(sp.len)
			if sStart >= lEnd {
				break
			}
			spanIdx++
			if sEnd > lEnd || sStart < lStart {
				// Defensive bounds guard.
				out = nil
				break
			}
			relStart := sStart - lStart
			relEnd := sEnd - lStart
			if relStart < cursor || relEnd > len(content) {
				out = nil
				break
			}
			if relStart > cursor {
				out = appendSyntaxSpan(out, content[cursor:relStart], "")
			}
			cls := ""
			if int(sp.cls) < len(tokenClassNames) {
				cls = tokenClassNames[sp.cls]
			}
			out = appendSyntaxSpan(out, content[relStart:relEnd], cls)
			cursor = relEnd
		}
		if out != nil {
			if cursor < len(content) {
				out = appendSyntaxSpan(out, content[cursor:], "")
			}
			perLine[lineIdx] = out
		}
	}

	return perLine, true
}

func appendSyntaxSpan(dst []syntaxSpan, text, cls string) []syntaxSpan {
	if text == "" {
		return dst
	}
	if n := len(dst); n > 0 && dst[n-1].token == cls {
		dst[n-1].text += text
		return dst
	}
	return append(dst, syntaxSpan{text: text, token: cls})
}

func spansMatchContent(spans []syntaxSpan, content string) bool {
	offset := 0
	for _, s := range spans {
		if offset+len(s.text) > len(content) {
			return false
		}
		if content[offset:offset+len(s.text)] != s.text {
			return false
		}
		offset += len(s.text)
	}
	return offset == len(content)
}

func appendHighlightedSegment(dst []DiffSegment, text string, changed bool, token string) []DiffSegment {
	if text == "" {
		return dst
	}
	if n := len(dst); n > 0 && dst[n-1].Changed == changed && dst[n-1].Token == token {
		dst[n-1].Text += text
		return dst
	}
	return append(dst, DiffSegment{Text: text, Changed: changed, Token: token})
}

// mergeLineSegments intersects syntax spans with Go's inline word-diff segments
// along the exact UTF-8 byte sequence of content.
func mergeLineSegments(content string, spans []syntaxSpan, existing []DiffSegment) []DiffSegment {
	if len(existing) == 0 {
		hasToken := false
		for _, s := range spans {
			if s.token != "" {
				hasToken = true
				break
			}
		}
		if !hasToken {
			return nil
		}
		out := make([]DiffSegment, 0, len(spans))
		for _, s := range spans {
			out = appendHighlightedSegment(out, s.text, false, s.token)
		}
		return out
	}

	existingLen := 0
	for _, seg := range existing {
		existingLen += len(seg.Text)
	}
	if existingLen != len(content) {
		return existing
	}

	out := make([]DiffSegment, 0, len(spans)+len(existing))
	ti, toff := 0, 0
	si, soff := 0, 0

	for ti < len(spans) && si < len(existing) {
		tok := spans[ti]
		seg := existing[si]
		trem := len(tok.text) - toff
		srem := len(seg.Text) - soff
		take := trem
		if srem < take {
			take = srem
		}
		if take > 0 {
			out = appendHighlightedSegment(out, tok.text[toff:toff+take], seg.Changed, tok.token)
		}
		toff += take
		soff += take
		if toff >= len(tok.text) {
			ti++
			toff = 0
		}
		if soff >= len(seg.Text) {
			si++
			soff = 0
		}
	}

	return out
}

// Ensure strings import is not flagged if trimmed later.
var _ = strings.Builder{}
