package git

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func concatSegments(segs []DiffSegment) string {
	var sb strings.Builder
	for _, s := range segs {
		sb.WriteString(s.Text)
	}
	return sb.String()
}

func changedMask(segs []DiffSegment) []bool {
	var mask []bool
	for _, s := range segs {
		for i := 0; i < len(s.Text); i++ {
			mask = append(mask, s.Changed)
		}
	}
	return mask
}

func assertLineInvariants(t *testing.T, line DiffLine, origSegments []DiffSegment) {
	t.Helper()
	if len(line.Segments) == 0 {
		// Omitting segments is only valid when original had no changed segments.
		for _, seg := range origSegments {
			if seg.Changed {
				t.Fatalf("lost changed word-diff segments on line %q", line.Content)
			}
		}
		return
	}
	if got := concatSegments(line.Segments); got != line.Content {
		t.Fatalf("segment text mismatch: got %q, want %q", got, line.Content)
	}
	if len(origSegments) > 0 {
		wantMask := changedMask(origSegments)
		gotMask := changedMask(line.Segments)
		if len(wantMask) != len(gotMask) {
			t.Fatalf("changed mask length mismatch on %q: got %d, want %d", line.Content, len(gotMask), len(wantMask))
		}
		for i := range wantMask {
			if wantMask[i] != gotMask[i] {
				t.Fatalf("changed mask mismatch at byte %d on %q", i, line.Content)
			}
		}
	}
}

func TestHighlightDiff_GoWithWordDiffAndMultilineComment(t *testing.T) {
	res := DiffResult{
		Path: "pkg/demo.go",
		Hunks: []DiffHunk{
			{
				Header: "@@ -1,5 +1,5 @@",
				Lines: []DiffLine{
					{Type: "context", Content: "/* multi-line"},
					{Type: "context", Content: "   comment */"},
					{
						Type:    "del",
						Content: `func hello() string { return "old" }`,
						Segments: []DiffSegment{
							{Text: `func hello() string { return "`, Changed: false},
							{Text: "old", Changed: true},
							{Text: `" }`, Changed: false},
						},
					},
					{
						Type:    "add",
						Content: `func hello() string { return "new" }`,
						Segments: []DiffSegment{
							{Text: `func hello() string { return "`, Changed: false},
							{Text: "new", Changed: true},
							{Text: `" }`, Changed: false},
						},
					},
					{Type: "context", Content: ""},
				},
			},
		},
	}

	origDel := append([]DiffSegment(nil), res.Hunks[0].Lines[2].Segments...)
	origAdd := append([]DiffSegment(nil), res.Hunks[0].Lines[3].Segments...)

	highlightDiff(context.Background(), &res)

	lines := res.Hunks[0].Lines
	assertLineInvariants(t, lines[0], nil)
	assertLineInvariants(t, lines[1], nil)
	assertLineInvariants(t, lines[2], origDel)
	assertLineInvariants(t, lines[3], origAdd)
	assertLineInvariants(t, lines[4], nil)

	// Both multiline comment lines should carry comment token "c".
	if len(lines[1].Segments) == 0 || lines[1].Segments[0].Token != "c" {
		t.Fatalf("expected second line of multiline comment to have token 'c', got %+v", lines[1].Segments)
	}

	// Verify changed substring "new" carries both Changed=true and string token "s".
	foundChangedNew := false
	foundFuncKeyword := false
	for _, seg := range lines[3].Segments {
		if seg.Text == "new" && seg.Changed && seg.Token == "s" {
			foundChangedNew = true
		}
		if seg.Text == "func" && !seg.Changed && seg.Token == "k" {
			foundFuncKeyword = true
		}
	}
	if !foundChangedNew {
		t.Fatalf("expected changed string segment 'new' with token 's', got %+v", lines[3].Segments)
	}
	if !foundFuncKeyword {
		t.Fatalf("expected keyword segment 'func' with token 'k', got %+v", lines[3].Segments)
	}
}

func TestHighlightDiff_UnicodeEmojiCJKCombiningCRLFAndTrailingBlank(t *testing.T) {
	lines := []DiffLine{
		{
			Type:    "add",
			Content: "const msg = \"你好 🌍 café\u0301\" // 注释\r",
			Segments: []DiffSegment{
				{Text: "const msg = \"", Changed: false},
				{Text: "你好 🌍 café\u0301", Changed: true},
				{Text: "\" // 注释\r", Changed: false},
			},
		},
		{Type: "context", Content: ""},
		{Type: "context", Content: ""},
	}
	orig0 := append([]DiffSegment(nil), lines[0].Segments...)

	res := DiffResult{
		Path:  "src/App.tsx",
		Hunks: []DiffHunk{{Lines: lines}},
	}
	highlightDiff(context.Background(), &res)

	assertLineInvariants(t, res.Hunks[0].Lines[0], orig0)
	assertLineInvariants(t, res.Hunks[0].Lines[1], nil)
	assertLineInvariants(t, res.Hunks[0].Lines[2], nil)

	if len(res.Hunks[0].Lines[0].Segments) < 3 {
		t.Fatalf("expected highlighted segments on unicode CRLF line, got %+v", res.Hunks[0].Lines[0].Segments)
	}
}

func TestHighlightDiff_InvalidUTF8FallsBackSafely(t *testing.T) {
	orig := []DiffSegment{{Text: "bad\xffutf8", Changed: true}}
	res := DiffResult{
		Path: "a.go",
		Hunks: []DiffHunk{
			{
				Lines: []DiffLine{
					{Type: "add", Content: "bad\xffutf8", Segments: orig},
				},
			},
		},
	}
	highlightDiff(context.Background(), &res)
	if len(res.Hunks[0].Lines[0].Segments) != 1 || res.Hunks[0].Lines[0].Segments[0].Text != "bad\xffutf8" {
		t.Fatalf("expected invalid UTF-8 line to keep original segments, got %+v", res.Hunks[0].Lines[0].Segments)
	}
}

func TestHighlightDiff_RenameWithExtensionChange(t *testing.T) {
	res := DiffResult{
		OldPath: "script.py",
		Path:    "script.go",
		Hunks: []DiffHunk{
			{
				Lines: []DiffLine{
					{Type: "del", Content: "def greet(): # py comment"},
					{Type: "add", Content: "func greet() {} // go comment"},
				},
			},
		},
	}
	highlightDiff(context.Background(), &res)

	delSegs := res.Hunks[0].Lines[0].Segments
	addSegs := res.Hunks[0].Lines[1].Segments
	assertLineInvariants(t, res.Hunks[0].Lines[0], nil)
	assertLineInvariants(t, res.Hunks[0].Lines[1], nil)

	if len(delSegs) == 0 || delSegs[0].Text != "def" || delSegs[0].Token != "k" {
		t.Fatalf("expected old python line to highlight 'def' as keyword, got %+v", delSegs)
	}
	if len(addSegs) == 0 || addSegs[0].Text != "func" || addSegs[0].Token != "k" {
		t.Fatalf("expected new go line to highlight 'func' as keyword, got %+v", addSegs)
	}
}

func TestHighlightDiff_BudgetsAndCancellation(t *testing.T) {
	// 1. Line count budget
	manyLines := make([]DiffLine, MaxHighlightLines+1)
	for i := range manyLines {
		manyLines[i] = DiffLine{Type: "add", Content: "const x = 1;"}
	}
	res := DiffResult{Path: "big.ts", Hunks: []DiffHunk{{Lines: manyLines}}}
	highlightDiff(context.Background(), &res)
	if res.Hunks[0].Lines[0].Segments != nil {
		t.Fatalf("expected line budget to skip highlighting")
	}

	// 2. Single line rune budget (CJK: 2001 runes > MaxHighlightLineRunes)
	longCJK := DiffResult{
		Path: "cjk.ts",
		Hunks: []DiffHunk{{Lines: []DiffLine{
			{Type: "add", Content: `const s = "` + strings.Repeat("中", MaxHighlightLineRunes) + `";`},
		}}},
	}
	highlightDiff(context.Background(), &longCJK)
	if longCJK.Hunks[0].Lines[0].Segments != nil {
		t.Fatalf("expected rune budget to skip highlighting")
	}

	// 3. Canceled context skips highlighting immediately
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	canceledRes := DiffResult{
		Path:  "a.go",
		Hunks: []DiffHunk{{Lines: []DiffLine{{Type: "add", Content: "package main"}}}},
	}
	highlightDiff(ctx, &canceledRes)
	if canceledRes.Hunks[0].Lines[0].Segments != nil {
		t.Fatalf("expected canceled context to skip highlighting")
	}

	// 4. Special filenames (Dockerfile, Makefile, go.mod)
	if !supportsHighlight("docker/Dockerfile.prod") {
		t.Fatalf("expected Dockerfile lexer")
	}
	if !supportsHighlight("Makefile") {
		t.Fatalf("expected Makefile lexer")
	}
	if supportsHighlight("go.mod") {
		t.Fatalf("expected go.mod to stay plain")
	}
}

func makeBenchDiff(path string, lineCount int, lineTemplate func(i int) string) DiffResult {
	lines := make([]DiffLine, lineCount)
	for i := 0; i < lineCount; i++ {
		typ := "context"
		if i%5 == 1 {
			typ = "del"
		} else if i%5 == 2 {
			typ = "add"
		}
		lines[i] = DiffLine{Type: typ, Content: lineTemplate(i)}
	}
	return DiffResult{
		Path:      path,
		LineCount: lineCount,
		Hunks:     []DiffHunk{{Header: "@@ -1,1 +1,1 @@", Lines: lines}},
	}
}

func BenchmarkHighlightDiff_Go_300Lines(b *testing.B) {
	base := makeBenchDiff("internal/git/repo.go", 300, func(i int) string {
		return fmt.Sprintf(`func handleItem%d(ctx context.Context, name string) (int, error) { return %d, nil } // comment`, i, i)
	})
	rawJSON, _ := json.Marshal(base)

	var lastJSON []byte
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		res := cloneDiffForBench(base)
		highlightDiff(context.Background(), &res)
		if i == 0 {
			lastJSON, _ = json.Marshal(res)
		}
	}
	b.StopTimer()
	b.ReportMetric(float64(len(rawJSON)), "raw_json_B")
	b.ReportMetric(float64(len(lastJSON)), "hl_json_B")
}

func BenchmarkHighlightDiff_TSX_300Lines(b *testing.B) {
	base := makeBenchDiff("frontend/src/App.tsx", 300, func(i int) string {
		return fmt.Sprintf(`const item%d: ReadonlySignal<string> = computed(() => "value-%d" + props.label); // tsx`, i, i)
	})
	rawJSON, _ := json.Marshal(base)

	var lastJSON []byte
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		res := cloneDiffForBench(base)
		highlightDiff(context.Background(), &res)
		if i == 0 {
			lastJSON, _ = json.Marshal(res)
		}
	}
	b.StopTimer()
	b.ReportMetric(float64(len(rawJSON)), "raw_json_B")
	b.ReportMetric(float64(len(lastJSON)), "hl_json_B")
}

func cloneDiffForBench(in DiffResult) DiffResult {
	out := in
	out.Hunks = make([]DiffHunk, len(in.Hunks))
	for i, h := range in.Hunks {
		hCopy := h
		hCopy.Lines = make([]DiffLine, len(h.Lines))
		copy(hCopy.Lines, h.Lines)
		out.Hunks[i] = hCopy
	}
	return out
}
