package git

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	MaxDiffBytes           = 2 * 1024 * 1024 // 2 MiB
	MaxDiffLines           = 10000
	maxInlineBlockLines    = 40
	maxInlineRunes         = 500
	maxInlineTokens        = 200
	minInlineSimilarityPct = 45 // minimum Dice similarity % on non-whitespace runes
	minInlineCommonNonWS   = 3  // minimum matched non-whitespace runes
)

// ParsedStatusV2 represents the branch headers and file entries emitted by
// `git status --porcelain=v2 --branch -z -uall`.
type ParsedStatusV2 struct {
	BranchOID  string
	BranchHead string
	Upstream   string
	Ahead      int
	Behind     int
	Changes    []ChangedFile
}

func normalizeV2StatusByte(b byte) byte {
	if b == '.' {
		return ' '
	}
	return b
}

// ParseStatusPorcelainV2Z parses `git status --porcelain=v2 --branch -z -uall` output.
func ParseStatusPorcelainV2Z(data []byte) ParsedStatusV2 {
	res := ParsedStatusV2{
		Changes: []ChangedFile{},
	}
	if len(data) == 0 {
		return res
	}

	tokens := bytes.Split(data, []byte{0})
	for i := 0; i < len(tokens); i++ {
		if len(tokens[i]) == 0 {
			continue
		}
		tok := string(tokens[i])

		switch {
		case strings.HasPrefix(tok, "# "):
			switch {
			case strings.HasPrefix(tok, "# branch.oid "):
				res.BranchOID = strings.TrimPrefix(tok, "# branch.oid ")
			case strings.HasPrefix(tok, "# branch.head "):
				res.BranchHead = strings.TrimPrefix(tok, "# branch.head ")
			case strings.HasPrefix(tok, "# branch.upstream "):
				res.Upstream = strings.TrimPrefix(tok, "# branch.upstream ")
			case strings.HasPrefix(tok, "# branch.ab "):
				ab := strings.Fields(strings.TrimPrefix(tok, "# branch.ab "))
				if len(ab) >= 2 {
					res.Ahead, _ = strconv.Atoi(strings.TrimPrefix(ab[0], "+"))
					res.Behind, _ = strconv.Atoi(strings.TrimPrefix(ab[1], "-"))
				}
			}

		case strings.HasPrefix(tok, "1 "):
			fields := strings.SplitN(tok, " ", 9)
			if len(fields) < 9 || len(fields[1]) < 2 {
				continue
			}
			x := normalizeV2StatusByte(fields[1][0])
			y := normalizeV2StatusByte(fields[1][1])
			res.Changes = append(res.Changes, ChangedFile{
				Path:      fields[8],
				Status:    deriveUnifiedStatus(x, y),
				Staged:    x != ' ' && x != '?' && x != '!',
				Unstaged:  y != ' ' && y != '?' && y != '!',
				RawStatus: string([]byte{x, y}),
			})

		case strings.HasPrefix(tok, "2 "):
			fields := strings.SplitN(tok, " ", 10)
			if len(fields) < 10 || len(fields[1]) < 2 {
				continue
			}
			x := normalizeV2StatusByte(fields[1][0])
			y := normalizeV2StatusByte(fields[1][1])
			oldPath := ""
			if i+1 < len(tokens) {
				oldPath = string(tokens[i+1])
				i++
			}
			res.Changes = append(res.Changes, ChangedFile{
				Path:      fields[9],
				OldPath:   oldPath,
				Status:    deriveUnifiedStatus(x, y),
				Staged:    x != ' ' && x != '?' && x != '!',
				Unstaged:  y != ' ' && y != '?' && y != '!',
				RawStatus: string([]byte{x, y}),
			})

		case strings.HasPrefix(tok, "u "):
			fields := strings.SplitN(tok, " ", 11)
			if len(fields) < 11 || len(fields[1]) < 2 {
				continue
			}
			x := normalizeV2StatusByte(fields[1][0])
			y := normalizeV2StatusByte(fields[1][1])
			res.Changes = append(res.Changes, ChangedFile{
				Path:      fields[10],
				Status:    deriveUnifiedStatus(x, y),
				Staged:    x != ' ' && x != '?' && x != '!',
				Unstaged:  y != ' ' && y != '?' && y != '!',
				RawStatus: string([]byte{x, y}),
			})

		case strings.HasPrefix(tok, "? "):
			res.Changes = append(res.Changes, ChangedFile{
				Path:      tok[2:],
				Status:    "?",
				Staged:    false,
				Unstaged:  false,
				RawStatus: "??",
			})

		case strings.HasPrefix(tok, "! "):
			continue
		}
	}

	return res
}

// ParseStatusPorcelainZ parses `git status --porcelain=v1 -z -uall` output.
func ParseStatusPorcelainZ(data []byte) []ChangedFile {
	if len(data) == 0 {
		return []ChangedFile{}
	}

	tokens := bytes.Split(data, []byte{0})
	files := make([]ChangedFile, 0, len(tokens))

	for i := 0; i < len(tokens); i++ {
		tok := tokens[i]
		if len(tok) < 4 || tok[2] != ' ' {
			continue
		}

		x := tok[0]
		y := tok[1]
		rawStatus := string(tok[:2])
		path := string(tok[3:])
		oldPath := ""

		// In porcelain=v1 -z, renames and copies emit `XY to\0from\0`.
		if x == 'R' || x == 'C' || y == 'R' || y == 'C' {
			if i+1 < len(tokens) {
				oldPath = string(tokens[i+1])
				i++
			}
		}

		if rawStatus == "!!" {
			continue
		}

		staged := x != ' ' && x != '?' && x != '!'
		unstaged := y != ' ' && y != '?' && y != '!'

		files = append(files, ChangedFile{
			Path:      path,
			OldPath:   oldPath,
			Status:    deriveUnifiedStatus(x, y),
			Staged:    staged,
			Unstaged:  unstaged,
			RawStatus: rawStatus,
		})
	}

	return files
}

func deriveUnifiedStatus(x, y byte) string {
	if x == '?' && y == '?' {
		return "?"
	}
	if x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D') {
		return "U"
	}
	if x == 'R' || y == 'R' {
		return "R"
	}
	if x == 'C' || y == 'C' {
		return "C"
	}
	if x == 'A' || y == 'A' {
		return "A"
	}
	if (x == 'D' && y == ' ') || (x == ' ' && y == 'D') {
		return "D"
	}
	return "M"
}

// ParseUnifiedDiff parses `git diff` / `git show` unified diff output into a structured DiffResult.
func ParseUnifiedDiff(raw []byte, path, oldPath, status string, ignoreWhitespace, forceLoad bool) DiffResult {
	res := DiffResult{
		Path:     path,
		OldPath:  oldPath,
		Status:   status,
		ByteSize: len(raw),
		Hunks:    []DiffHunk{},
	}

	if len(raw) == 0 {
		res.Message = "No textual changes (empty diff, file mode change, or whitespace only)."
		return res
	}

	lineCount := bytes.Count(raw, []byte{'\n'})
	res.LineCount = lineCount

	// Fast paths before allocating string(raw) + Split on multi-MB output.
	// runGitBounded already truncates at these limits; this covers callers
	// that still buffer the full output (e.g. forceLoad=false via runGit).
	headerEnd := bytes.Index(raw, []byte("@@ "))
	header := raw
	if headerEnd >= 0 {
		header = raw[:headerEnd]
	} else if len(header) > 65536 {
		header = header[:65536]
	}
	if bytes.Contains(header, []byte("Binary files ")) || bytes.Contains(header, []byte("GIT binary patch")) {
		res.IsBinary = true
		res.Message = "Binary file cannot be displayed as text."
		res.Hunks = []DiffHunk{}
		return res
	}
	if !forceLoad && (len(raw) > MaxDiffBytes || lineCount > MaxDiffLines) {
		res.IsTooLarge = true
		res.Message = fmt.Sprintf("Diff is too large to display automatically (%s, %d lines).", formatBytes(len(raw)), lineCount)
		res.Hunks = []DiffHunk{}
		return res
	}

	rawStr := string(raw)
	lines := strings.Split(rawStr, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}

	var curHunk *DiffHunk
	oldLine := 0
	newLine := 0
	inHeader := true
	isBinary := false
	isModeOnly := false
	hasSubmodule := false

	for _, line := range lines {
		// Detect binary markers before hunk starts.
		if inHeader {
			if strings.HasPrefix(line, "Binary files ") || line == "GIT binary patch" {
				isBinary = true
				break
			}
			if strings.HasPrefix(line, "old mode ") || strings.HasPrefix(line, "new mode ") {
				isModeOnly = true
			}
			if strings.HasPrefix(line, "Subproject commit ") {
				hasSubmodule = true
			}
		}

		if strings.HasPrefix(line, "@@ ") {
			if !forceLoad && (len(raw) > MaxDiffBytes || lineCount > MaxDiffLines) {
				res.IsTooLarge = true
				res.Message = fmt.Sprintf("Diff is too large to display automatically (%s, %d lines).", formatBytes(len(raw)), lineCount)
				res.Hunks = []DiffHunk{}
				return res
			}
			inHeader = false
			if curHunk != nil {
				applyInlineDiffs(curHunk, ignoreWhitespace)
				res.Hunks = append(res.Hunks, *curHunk)
			}
			hunk, ok := parseHunkHeader(line)
			if !ok {
				continue
			}
			curHunk = &hunk
			oldLine = hunk.OldStart
			newLine = hunk.NewStart
			continue
		}

		if strings.HasPrefix(line, "diff --git ") {
			inHeader = true
			if curHunk != nil {
				applyInlineDiffs(curHunk, ignoreWhitespace)
				res.Hunks = append(res.Hunks, *curHunk)
				curHunk = nil
			}
			continue
		}

		if curHunk == nil {
			continue
		}

		if line == `\ No newline at end of file` {
			continue
		}
		if len(line) == 0 {
			// Empty context line when trailing space was stripped.
			curHunk.Lines = append(curHunk.Lines, DiffLine{
				Type:    "context",
				OldLine: oldLine,
				NewLine: newLine,
				Content: "",
			})
			oldLine++
			newLine++
			continue
		}

		prefix := line[0]
		content := strings.TrimSuffix(line[1:], "\r")
		switch prefix {
		case '+':
			curHunk.Lines = append(curHunk.Lines, DiffLine{
				Type:    "add",
				NewLine: newLine,
				Content: content,
			})
			newLine++
			res.Additions++
		case '-':
			curHunk.Lines = append(curHunk.Lines, DiffLine{
				Type:    "del",
				OldLine: oldLine,
				Content: content,
			})
			oldLine++
			res.Deletions++
		case ' ':
			curHunk.Lines = append(curHunk.Lines, DiffLine{
				Type:    "context",
				OldLine: oldLine,
				NewLine: newLine,
				Content: content,
			})
			oldLine++
			newLine++
		}
	}

	if isBinary {
		res.IsBinary = true
		res.Message = "Binary file cannot be displayed as text."
		res.Hunks = []DiffHunk{}
		return res
	}

	if !forceLoad && (len(raw) > MaxDiffBytes || lineCount > MaxDiffLines) {
		res.IsTooLarge = true
		res.Message = fmt.Sprintf("Diff is too large to display automatically (%s, %d lines).", formatBytes(len(raw)), lineCount)
		res.Hunks = []DiffHunk{}
		return res
	}

	if curHunk != nil {
		applyInlineDiffs(curHunk, ignoreWhitespace)
		res.Hunks = append(res.Hunks, *curHunk)
	}

	if len(res.Hunks) == 0 {
		switch {
		case hasSubmodule:
			res.Message = "Submodule pointer changed."
		case status == "R" && isModeOnly:
			res.Message = "File renamed and file mode changed."
		case status == "R":
			res.Message = "File renamed with identical content."
		case isModeOnly:
			res.Message = "File mode changed with no textual changes."
		default:
			res.Message = "No textual changes (whitespace only or empty diff)."
		}
	}

	return res
}

func parseHunkHeader(line string) (DiffHunk, bool) {
	// Format: @@ -oldStart[,oldCount] +newStart[,newCount] @@[ optional context]
	rest := strings.TrimPrefix(line, "@@ ")
	endIdx := strings.Index(rest, " @@")
	if endIdx < 0 {
		return DiffHunk{}, false
	}
	ranges := strings.Split(rest[:endIdx], " ")
	if len(ranges) < 2 {
		return DiffHunk{}, false
	}

	oldStart, oldCount, ok1 := parseRange(strings.TrimPrefix(ranges[0], "-"))
	newStart, newCount, ok2 := parseRange(strings.TrimPrefix(ranges[1], "+"))
	if !ok1 || !ok2 {
		return DiffHunk{}, false
	}

	return DiffHunk{
		Header:   line,
		OldStart: oldStart,
		OldCount: oldCount,
		NewStart: newStart,
		NewCount: newCount,
		Lines:    []DiffLine{},
	}, true
}

func parseRange(s string) (start, count int, ok bool) {
	parts := strings.SplitN(s, ",", 2)
	start, err := strconv.Atoi(parts[0])
	if err != nil {
		return 0, 0, false
	}
	if len(parts) == 1 {
		return start, 1, true
	}
	count, err = strconv.Atoi(parts[1])
	if err != nil {
		return 0, 0, false
	}
	return start, count, true
}

// BuildUntrackedFileDiff reads an untracked file from disk and builds a synthetic added-file diff.
func BuildUntrackedFileDiff(repoPath, relPath string, forceLoad bool) (DiffResult, error) {
	res := DiffResult{
		Path:   relPath,
		Status: "?",
		Hunks:  []DiffHunk{},
	}

	fullPath := filepath.Join(repoPath, filepath.FromSlash(relPath))
	info, err := os.Lstat(fullPath)
	if err != nil {
		return res, fmt.Errorf("stat untracked file %s: %w", relPath, err)
	}

	var raw []byte
	if info.Mode()&os.ModeSymlink != 0 {
		target, err := os.Readlink(fullPath)
		if err != nil {
			return res, fmt.Errorf("readlink %s: %w", relPath, err)
		}
		raw = []byte(target)
	} else {
		if !forceLoad && info.Size() > MaxDiffBytes {
			res.IsTooLarge = true
			res.ByteSize = int(info.Size())
			res.Message = fmt.Sprintf("File is too large to display automatically (%s).", formatBytes(int(info.Size())))
			return res, nil
		}
		raw, err = os.ReadFile(fullPath)
		if err != nil {
			return res, fmt.Errorf("read untracked file %s: %w", relPath, err)
		}
	}

	res.ByteSize = len(raw)
	if isBinaryContent(raw) {
		res.IsBinary = true
		res.Message = "Binary file cannot be displayed as text."
		return res, nil
	}

	text := strings.ReplaceAll(string(raw), "\r\n", "\n")
	lines := strings.Split(text, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	res.LineCount = len(lines)

	if !forceLoad && (len(raw) > MaxDiffBytes || len(lines) > MaxDiffLines) {
		res.IsTooLarge = true
		res.Message = fmt.Sprintf("File is too large to display automatically (%s, %d lines).", formatBytes(len(raw)), len(lines))
		return res, nil
	}

	if len(lines) == 0 {
		res.Message = "Empty untracked file."
		return res, nil
	}

	hunk := DiffHunk{
		Header:   fmt.Sprintf("@@ -0,0 +1,%d @@", len(lines)),
		OldStart: 0,
		OldCount: 0,
		NewStart: 1,
		NewCount: len(lines),
		Lines:    make([]DiffLine, 0, len(lines)),
	}
	for i, content := range lines {
		hunk.Lines = append(hunk.Lines, DiffLine{
			Type:    "add",
			NewLine: i + 1,
			Content: content,
		})
	}
	res.Additions = len(lines)
	res.Hunks = []DiffHunk{hunk}
	return res, nil
}

func isBinaryContent(data []byte) bool {
	sample := data
	if len(sample) > 8192 {
		sample = sample[:8192]
	}
	if bytes.IndexByte(sample, 0) >= 0 {
		return true
	}
	// If sample is non-empty and invalid UTF-8 (ignoring trailing cut rune), treat as binary.
	if len(sample) > 0 && !utf8.Valid(sample) {
		// Trim up to 3 trailing bytes in case the 8192 slice split a multi-byte UTF-8 rune.
		trimmed := sample
		for cut := 1; cut <= 3 && len(trimmed) > 0; cut++ {
			trimmed = sample[:len(sample)-cut]
			if utf8.Valid(trimmed) {
				return false
			}
		}
		return true
	}
	return false
}

func formatBytes(n int) string {
	switch {
	case n >= 1024*1024:
		return fmt.Sprintf("%.1f MB", float64(n)/(1024*1024))
	case n >= 1024:
		return fmt.Sprintf("%.1f KB", float64(n)/1024)
	default:
		return fmt.Sprintf("%d B", n)
	}
}

func applyInlineDiffs(hunk *DiffHunk, ignoreWhitespace bool) {
	lines := hunk.Lines
	i := 0
	for i < len(lines) {
		if lines[i].Type != "del" {
			i++
			continue
		}
		delStart := i
		for i < len(lines) && lines[i].Type == "del" {
			i++
		}
		delEnd := i
		addStart := i
		for i < len(lines) && lines[i].Type == "add" {
			i++
		}
		addEnd := i

		delCount := delEnd - delStart
		addCount := addEnd - addStart
		if delCount == 0 || addCount == 0 {
			continue
		}
		if delCount > maxInlineBlockLines || addCount > maxInlineBlockLines {
			continue
		}

		pairs := delCount
		if addCount < pairs {
			pairs = addCount
		}
		for p := 0; p < pairs; p++ {
			oldSegs, newSegs := computeLineSegments(lines[delStart+p].Content, lines[addStart+p].Content, ignoreWhitespace)
			lines[delStart+p].Segments = oldSegs
			lines[addStart+p].Segments = newSegs
		}
	}
}

func isWhitespaceToken(tok string) bool {
	if tok == "" {
		return false
	}
	r, _ := utf8.DecodeRuneInString(tok)
	return unicode.IsSpace(r)
}

func computeLineSegments(oldLine, newLine string, ignoreWhitespace bool) ([]DiffSegment, []DiffSegment) {
	if oldLine == newLine || oldLine == "" || newLine == "" {
		return nil, nil
	}
	if utf8.RuneCountInString(oldLine) > maxInlineRunes || utf8.RuneCountInString(newLine) > maxInlineRunes {
		return nil, nil
	}

	oldTokens := tokenizeForInlineDiff(oldLine)
	newTokens := tokenizeForInlineDiff(newLine)
	if len(oldTokens) > maxInlineTokens || len(newTokens) > maxInlineTokens {
		return nil, nil
	}

	var oldSegs, newSegs []DiffSegment
	commonNonWS := 0

	if ignoreWhitespace {
		oldNonWSIdx := make([]int, 0, len(oldTokens))
		for idx, tok := range oldTokens {
			if !isWhitespaceToken(tok) {
				oldNonWSIdx = append(oldNonWSIdx, idx)
			}
		}
		newNonWSIdx := make([]int, 0, len(newTokens))
		for idx, tok := range newTokens {
			if !isWhitespaceToken(tok) {
				newNonWSIdx = append(newNonWSIdx, idx)
			}
		}

		m := len(oldNonWSIdx)
		n := len(newNonWSIdx)
		if m == 0 || n == 0 {
			return nil, nil
		}

		dp := make([][]int, m+1)
		for i := range dp {
			dp[i] = make([]int, n+1)
		}
		for i := m - 1; i >= 0; i-- {
			for j := n - 1; j >= 0; j-- {
				if oldTokens[oldNonWSIdx[i]] == newTokens[newNonWSIdx[j]] {
					dp[i][j] = dp[i+1][j+1] + 1
				} else if dp[i+1][j] >= dp[i][j+1] {
					dp[i][j] = dp[i+1][j]
				} else {
					dp[i][j] = dp[i][j+1]
				}
			}
		}

		if dp[0][0] == 0 {
			return nil, nil
		}

		oldMatched := make([]bool, len(oldTokens))
		newMatched := make([]bool, len(newTokens))
		i, j := 0, 0
		for i < m && j < n {
			if oldTokens[oldNonWSIdx[i]] == newTokens[newNonWSIdx[j]] {
				oi := oldNonWSIdx[i]
				nj := newNonWSIdx[j]
				oldMatched[oi] = true
				newMatched[nj] = true
				commonNonWS += countNonSpaceRunes(oldTokens[oi])
				i++
				j++
			} else if dp[i+1][j] >= dp[i][j+1] {
				i++
			} else {
				j++
			}
		}

		if !passesInlineSimilarity(oldLine, newLine, commonNonWS) {
			return nil, nil
		}

		hasChanged := false
		for k, tok := range oldTokens {
			changed := !isWhitespaceToken(tok) && !oldMatched[k]
			if changed {
				hasChanged = true
			}
			oldSegs = appendSegment(oldSegs, tok, changed)
		}
		for k, tok := range newTokens {
			changed := !isWhitespaceToken(tok) && !newMatched[k]
			if changed {
				hasChanged = true
			}
			newSegs = appendSegment(newSegs, tok, changed)
		}
		if !hasChanged {
			return nil, nil
		}
		return oldSegs, newSegs
	}

	m := len(oldTokens)
	n := len(newTokens)
	// LCS dynamic programming table.
	dp := make([][]int, m+1)
	for i := range dp {
		dp[i] = make([]int, n+1)
	}
	for i := m - 1; i >= 0; i-- {
		for j := n - 1; j >= 0; j-- {
			if oldTokens[i] == newTokens[j] {
				dp[i][j] = dp[i+1][j+1] + 1
			} else if dp[i+1][j] >= dp[i][j+1] {
				dp[i][j] = dp[i+1][j]
			} else {
				dp[i][j] = dp[i][j+1]
			}
		}
	}

	// If lines have almost nothing in common, highlighting the whole line as changed adds noise.
	if dp[0][0] == 0 {
		return nil, nil
	}

	i, j := 0, 0
	for i < m && j < n {
		if oldTokens[i] == newTokens[j] {
			commonNonWS += countNonSpaceRunes(oldTokens[i])
			oldSegs = appendSegment(oldSegs, oldTokens[i], false)
			newSegs = appendSegment(newSegs, newTokens[j], false)
			i++
			j++
		} else if dp[i+1][j] >= dp[i][j+1] {
			oldSegs = appendSegment(oldSegs, oldTokens[i], true)
			i++
		} else {
			newSegs = appendSegment(newSegs, newTokens[j], true)
			j++
		}
	}
	for i < m {
		oldSegs = appendSegment(oldSegs, oldTokens[i], true)
		i++
	}
	for j < n {
		newSegs = appendSegment(newSegs, newTokens[j], true)
		j++
	}

	if !passesInlineSimilarity(oldLine, newLine, commonNonWS) {
		return nil, nil
	}

	return oldSegs, newSegs
}

func passesInlineSimilarity(oldLine, newLine string, commonNonWS int) bool {
	oldNonWS := countNonSpaceRunes(oldLine)
	newNonWS := countNonSpaceRunes(newLine)
	if oldNonWS == 0 || newNonWS == 0 || commonNonWS == 0 {
		return false
	}
	if commonNonWS < minInlineCommonNonWS && !(oldNonWS == newNonWS && commonNonWS == oldNonWS) {
		return false
	}
	if commonNonWS*200 < (oldNonWS+newNonWS)*minInlineSimilarityPct {
		return false
	}
	return true
}

func countNonSpaceRunes(s string) int {
	n := 0
	for _, r := range s {
		if !unicode.IsSpace(r) {
			n++
		}
	}
	return n
}

func appendSegment(segs []DiffSegment, text string, changed bool) []DiffSegment {
	if text == "" {
		return segs
	}
	if len(segs) > 0 && segs[len(segs)-1].Changed == changed {
		segs[len(segs)-1].Text += text
		return segs
	}
	return append(segs, DiffSegment{Text: text, Changed: changed})
}

func tokenizeForInlineDiff(s string) []string {
	var tokens []string
	start := 0
	prevKind := -1

	for idx, r := range s {
		kind := runeKind(r)
		if idx == 0 {
			prevKind = kind
			continue
		}
		if kind != prevKind || kind == 2 {
			tokens = append(tokens, s[start:idx])
			start = idx
			prevKind = kind
		}
	}
	if start < len(s) {
		tokens = append(tokens, s[start:])
	}
	return tokens
}

func runeKind(r rune) int {
	if unicode.IsSpace(r) {
		return 0
	}
	if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' {
		return 1
	}
	return 2 // punctuation / symbols split individually
}
