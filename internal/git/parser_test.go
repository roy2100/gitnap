package git

import (
	"strings"
	"testing"
)

func TestParseStatusPorcelainZ(t *testing.T) {
	// Mix of modified, staged+unstaged, added, deleted, renamed (to\0from), untracked, CJK/spaces, and ignored.
	raw := []byte(
		" M modified.go\x00" +
			"MM both.go\x00" +
			"A  added.txt\x00" +
			"AM added_mod.txt\x00" +
			" D deleted.go\x00" +
			"R  new name.go\x00old name.go\x00" +
			"?? dir/中文 文件.md\x00" +
			"!! ignored.log\x00",
	)

	got := ParseStatusPorcelainZ(raw)
	if len(got) != 7 {
		t.Fatalf("expected 7 entries, got %d: %+v", len(got), got)
	}

	cases := []struct {
		idx      int
		path     string
		oldPath  string
		status   string
		staged   bool
		unstaged bool
	}{
		{0, "modified.go", "", "M", false, true},
		{1, "both.go", "", "M", true, true},
		{2, "added.txt", "", "A", true, false},
		{3, "added_mod.txt", "", "A", true, true},
		{4, "deleted.go", "", "D", false, true},
		{5, "new name.go", "old name.go", "R", true, false},
		{6, "dir/中文 文件.md", "", "?", false, false},
	}

	for _, tc := range cases {
		f := got[tc.idx]
		if f.Path != tc.path || f.OldPath != tc.oldPath || f.Status != tc.status || f.Staged != tc.staged || f.Unstaged != tc.unstaged {
			t.Errorf("entry %d mismatch:\n got: %+v\nwant: path=%q oldPath=%q status=%q staged=%v unstaged=%v",
				tc.idx, f, tc.path, tc.oldPath, tc.status, tc.staged, tc.unstaged)
		}
	}
}

func TestParseUnifiedDiffAndInlineSegments(t *testing.T) {
	raw := []byte(`diff --git a/main.go b/main.go
index 1111111..2222222 100644
--- a/main.go
+++ b/main.go
@@ -10,4 +10,4 @@ func greet() {
 	name := "world"
-	fmt.Println("hello " + name)
+	fmt.Printf("hi %s!\n", name)
 	return
`)

	res := ParseUnifiedDiff(raw, "main.go", "", "M", false, false)
	if res.IsBinary || res.IsTooLarge {
		t.Fatalf("unexpected flags: %+v", res)
	}
	if res.Additions != 1 || res.Deletions != 1 {
		t.Fatalf("expected +1 -1, got +%d -%d", res.Additions, res.Deletions)
	}
	if len(res.Hunks) != 1 || len(res.Hunks[0].Lines) != 4 {
		t.Fatalf("unexpected hunks: %+v", res.Hunks)
	}

	delLine := res.Hunks[0].Lines[1]
	addLine := res.Hunks[0].Lines[2]
	if delLine.OldLine != 11 || addLine.NewLine != 11 {
		t.Fatalf("unexpected line numbers: del=%d add=%d", delLine.OldLine, addLine.NewLine)
	}

	// Verify segment concatenation invariant matches Content verbatim.
	for _, line := range []DiffLine{delLine, addLine} {
		if len(line.Segments) == 0 {
			t.Fatalf("expected inline segments on line %q", line.Content)
		}
		var joined strings.Builder
		hasChanged := false
		for _, seg := range line.Segments {
			joined.WriteString(seg.Text)
			if seg.Changed {
				hasChanged = true
			}
		}
		if joined.String() != line.Content {
			t.Fatalf("segment concatenation %q != content %q", joined.String(), line.Content)
		}
		if !hasChanged {
			t.Fatalf("expected at least one changed segment in %+v", line.Segments)
		}
	}
}

func TestParseUnifiedDiffBinaryAndSizeGuard(t *testing.T) {
	binDiff := []byte("diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n")
	res := ParseUnifiedDiff(binDiff, "logo.png", "", "M", false, false)
	if !res.IsBinary || len(res.Hunks) != 0 {
		t.Fatalf("expected binary diff result, got %+v", res)
	}

	// Build oversized diff (> MaxDiffLines).
	var b strings.Builder
	b.WriteString("diff --git a/big.txt b/big.txt\n--- a/big.txt\n+++ b/big.txt\n@@ -1,1 +1,10005 @@\n")
	for i := 0; i < 10005; i++ {
		b.WriteString("+line\n")
	}
	bigRaw := []byte(b.String())

	blocked := ParseUnifiedDiff(bigRaw, "big.txt", "", "M", false, false)
	if !blocked.IsTooLarge || len(blocked.Hunks) != 0 {
		t.Fatalf("expected IsTooLarge=true when forceLoad=false, got %+v", blocked)
	}

	forced := ParseUnifiedDiff(bigRaw, "big.txt", "", "M", false, true)
	if forced.IsTooLarge || len(forced.Hunks) != 1 || forced.Additions != 10005 {
		t.Fatalf("expected parsed diff when forceLoad=true, got isTooLarge=%v hunks=%d additions=%d",
			forced.IsTooLarge, len(forced.Hunks), forced.Additions)
	}
}

func TestParseUnifiedDiffBinaryMarkerOnlyInHeader(t *testing.T) {
	// A text line mentioning "Binary files" inside a hunk must not flag binary.
	raw := []byte("diff --git a/notes.txt b/notes.txt\n" +
		"--- a/notes.txt\n+++ b/notes.txt\n" +
		"@@ -1,1 +1,2 @@\n context\n+Binary files a and b differ in theory\n")
	res := ParseUnifiedDiff(raw, "notes.txt", "", "M", false, false)
	if res.IsBinary {
		t.Fatalf("content mention of binary marker must not flag IsBinary: %+v", res)
	}
	if res.Additions != 1 {
		t.Fatalf("expected +1, got %+v", res)
	}

	// Truncated bounded output containing only the binary header still flags binary.
	truncated := []byte("diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n")
	truncatedRes := ParseUnifiedDiff(truncated, "logo.png", "", "M", false, false)
	if !truncatedRes.IsBinary {
		t.Fatalf("expected IsBinary for truncated binary header, got %+v", truncatedRes)
	}
}

func TestComputeLineSegmentsUTF8Invariant(t *testing.T) {
	oldStr := `const msg = "你好，世界 v1";`
	newStr := `const msg = "你好，Git v2";`
	oldSegs, newSegs := computeLineSegments(oldStr, newStr, false)

	join := func(segs []DiffSegment) string {
		var sb strings.Builder
		for _, s := range segs {
			sb.WriteString(s.Text)
		}
		return sb.String()
	}

	if join(oldSegs) != oldStr || join(newSegs) != newStr {
		t.Fatalf("UTF-8 segment invariant failed: %q / %q", join(oldSegs), join(newSegs))
	}
}

func TestComputeLineSegmentsSkipsUnrelatedLines(t *testing.T) {
	// Unrelated rewritten JSX/TSX lines that only share indentation or incidental punctuation
	// must not produce noisy inline word-diff highlights.
	unrelated := [][2]string{
		{
			`                <col style={{ width: "44px" }} />`,
			`              style={{ height: ` + "`${diffVirtualizer.getTotalSize()}px`" + ` }}`,
		},
		{
			`                    activeMatchIndex={currentMatchIndex}`,
			`                      transform: ` + "`translateY(${virtualRow.start}px)`," + ``,
		},
		{
			`    foo = bar()`,
			`        baz = qux()`,
		},
	}
	for _, pair := range unrelated {
		oldSegs, newSegs := computeLineSegments(pair[0], pair[1], false)
		if len(oldSegs) != 0 || len(newSegs) != 0 {
			t.Errorf("expected no inline segments for unrelated lines:\n  old=%q -> %+v\n  new=%q -> %+v",
				pair[0], oldSegs, pair[1], newSegs)
		}
	}

	// Genuinely similar edited lines must still preserve inline segments.
	similar := [][2]string{
		{
			`	fmt.Println("hello " + name)`,
			`	fmt.Printf("hi %s!\n", name)`,
		},
		{
			`const a = 1;`,
			`const a = 2;`,
		},
	}
	for _, pair := range similar {
		oldSegs, newSegs := computeLineSegments(pair[0], pair[1], false)
		if len(oldSegs) == 0 || len(newSegs) == 0 {
			t.Errorf("expected inline segments for similar lines:\n  old=%q\n  new=%q", pair[0], pair[1])
		}
	}
}

func TestComputeLineSegmentsIgnoreWhitespace(t *testing.T) {
	join := func(segs []DiffSegment) string {
		var sb strings.Builder
		for _, s := range segs {
			sb.WriteString(s.Text)
		}
		return sb.String()
	}

	collectChanged := func(segs []DiffSegment) []string {
		var out []string
		for _, s := range segs {
			if s.Changed {
				out = append(out, s.Text)
			}
		}
		return out
	}

	// Contrast: when ignoreWhitespace=false, changed indentation is marked Changed=true.
	oldIndent := `                </td>`
	newIndent := `            </span>`
	oldStrict, newStrict := computeLineSegments(oldIndent, newIndent, false)
	if len(oldStrict) == 0 || !oldStrict[0].Changed || strings.TrimSpace(oldStrict[0].Text) != "" {
		t.Fatalf("expected leading whitespace marked changed when ignoreWhitespace=false, got %+v", oldStrict)
	}
	if len(newStrict) == 0 {
		t.Fatalf("expected non-empty strict new segments")
	}

	// With ignoreWhitespace=true, indentation and internal whitespace changes are not highlighted.
	cases := []struct {
		name        string
		oldLine     string
		newLine     string
		wantOldChg  []string
		wantNewChg  []string
	}{
		{
			name:       "indentation change plus tag edit",
			oldLine:    `                </td>`,
			newLine:    `            </span>`,
			wantOldChg: []string{"td"},
			wantNewChg: []string{"span"},
		},
		{
			name:       "indentation change plus opening tag edit",
			oldLine:    `                <td className={x}>`,
			newLine:    `            <div className={x}>`,
			wantOldChg: []string{"td"},
			wantNewChg: []string{"div"},
		},
		{
			name:       "internal whitespace insertion plus identifier edit",
			oldLine:    `foo(a+b)`,
			newLine:    `foo(a + c)`,
			wantOldChg: []string{"b"},
			wantNewChg: []string{"c"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			oldSegs, newSegs := computeLineSegments(tc.oldLine, tc.newLine, true)
			if join(oldSegs) != tc.oldLine || join(newSegs) != tc.newLine {
				t.Fatalf("concatenation invariant broken:\n  old=%q != %q\n  new=%q != %q",
					join(oldSegs), tc.oldLine, join(newSegs), tc.newLine)
			}
			for _, seg := range append(append([]DiffSegment{}, oldSegs...), newSegs...) {
				if seg.Changed && strings.TrimSpace(seg.Text) == "" {
					t.Fatalf("whitespace-only segment must not be Changed=true: %+v", seg)
				}
			}
			gotOld := strings.Join(collectChanged(oldSegs), ",")
			gotNew := strings.Join(collectChanged(newSegs), ",")
			if gotOld != strings.Join(tc.wantOldChg, ",") || gotNew != strings.Join(tc.wantNewChg, ",") {
				t.Fatalf("changed tokens mismatch:\n  got  old=%q new=%q\n  want old=%q new=%q\n  segs old=%+v new=%+v",
					gotOld, gotNew, strings.Join(tc.wantOldChg, ","), strings.Join(tc.wantNewChg, ","), oldSegs, newSegs)
			}
		})
	}

	// Whitespace-only difference yields nil segments when ignoreWhitespace=true.
	oldWSOnly, newWSOnly := computeLineSegments("    foo(a + b)", "\tfoo(a+b)  ", true)
	if oldWSOnly != nil || newWSOnly != nil {
		t.Fatalf("expected nil segments for whitespace-only diff, got %+v / %+v", oldWSOnly, newWSOnly)
	}
}

func TestParseUnifiedDiffIgnoreWhitespaceInlineSegments(t *testing.T) {
	raw := []byte(`diff --git a/DiffView.tsx b/DiffView.tsx
index 1111111..2222222 100644
--- a/DiffView.tsx
+++ b/DiffView.tsx
@@ -790,1 +883,1 @@
-                </td>
+            </span>
`)

	res := ParseUnifiedDiff(raw, "DiffView.tsx", "", "M", true, false)
	if len(res.Hunks) != 1 || len(res.Hunks[0].Lines) != 2 {
		t.Fatalf("unexpected hunks: %+v", res.Hunks)
	}
	for _, line := range res.Hunks[0].Lines {
		if len(line.Segments) == 0 {
			t.Fatalf("expected inline segments on %q", line.Content)
		}
		for _, seg := range line.Segments {
			if seg.Changed && strings.TrimSpace(seg.Text) == "" {
				t.Fatalf("unexpected changed whitespace segment in %+v", line.Segments)
			}
		}
	}
}
